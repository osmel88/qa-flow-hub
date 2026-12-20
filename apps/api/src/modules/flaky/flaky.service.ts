import { Injectable, OnModuleInit } from '@nestjs/common';
import { AuditAction } from '@prisma/client';
import {
  FLAKY_STATUSES,
  FlakyDetailQuery,
  FlakyHistoryEntry,
  FlakyMarkRef,
  FlakyMarkState,
  FlakyRules,
  FlakySource,
  FlakyStatus,
  FlakyTestDetailView,
  FlakyTestView,
  ListFlakyTestsQuery,
  MarkFlakyInput,
  Paginated,
  analyzeFlakiness,
  buildPaginationMeta,
  effectiveFlakyStatus,
} from '@qa-flow-hub/shared';
import { PrismaService } from '../../database/prisma.service';
import { NotFoundError } from '../../errors';
import { AuditService } from '../audit/audit.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { filtersOf, scopeKeyOf } from '../projections/projection-freshness';
import { ProjectionsService } from '../projections/projections.service';
import { QualitySettingsService } from '../quality-settings/quality-settings.service';
import { FlakyRepository, SampleRow } from './flaky.repository';

type CaseRow = NonNullable<Awaited<ReturnType<FlakyRepository['findCase']>>>;
type MarkRow = Awaited<ReturnType<FlakyRepository['marks']>>[number];

/**
 * Flaky test detection (S7-F6). Each live read takes the window of recent
 * results and classifies it with the shared, documented rules, then applies
 * the current manual mark. With projections on (S8-F1) the views of the whole
 * project are stored per source and served until a write changes them; the
 * rules count executions, not days, so no time window expires them.
 */
@Injectable()
export class FlakyService implements OnModuleInit {
  constructor(
    private readonly flaky: FlakyRepository,
    private readonly access: ProjectAccessService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly projections: ProjectionsService,
    private readonly quality: QualitySettingsService,
  ) {}

  /** The project's classifier rules (S8-F3); the defaults are the S7-F6 constants. */
  async rulesOf(projectId: string): Promise<FlakyRules> {
    return (await this.quality.inForce(projectId)).config.flaky;
  }

  onModuleInit(): void {
    this.projections.register('flaky', async (projectId, scopeKey) => ({
      value: await this.liveViews(
        projectId,
        (filtersOf(scopeKey)['source'] ?? 'all') as FlakySource,
      ),
      validUntil: null,
    }));
  }

  async list(query: ListFlakyTestsQuery): Promise<Paginated<FlakyTestView>> {
    const projectId = await this.access.authorizeProjectScope(query.projectId);
    if (projectId === null) {
      return { data: [], meta: buildPaginationMeta(query, 0) };
    }
    const filters = {
      ...(query.suiteId === undefined ? {} : { suiteId: query.suiteId }),
      ...(query.q === undefined ? {} : { q: query.q }),
    };
    let rows =
      this.projections.enabled && query.suiteId === undefined && query.q === undefined
        ? await this.projectViews(projectId, query.source)
        : await this.liveViews(projectId, query.source, filters);
    if (query.status !== undefined) {
      rows = rows.filter((row) => row.status === query.status);
    }
    if (query.marked !== undefined) {
      rows = rows.filter(
        (row) => (row.mark !== null && row.mark.state !== 'cleared') === (query.marked === 'true'),
      );
    }
    rows = [...rows].sort(comparator(query.sort, query.order));
    const start = (query.page - 1) * query.pageSize;
    return {
      data: rows.slice(start, start + query.pageSize),
      meta: buildPaginationMeta(query, rows.length),
    };
  }

  /** Cases of a project per effective status, with the same rules as {@link list}. */
  async statusCounts(projectId: string): Promise<Record<FlakyStatus, number>> {
    const counts = Object.fromEntries(FLAKY_STATUSES.map((status) => [status, 0])) as Record<
      FlakyStatus,
      number
    >;
    for (const view of await this.views(projectId)) {
      counts[view.status] += 1;
    }
    return counts;
  }

  /**
   * The flaky view of every case of the project that has results, or only of
   * `caseIds`. No access check: callers have already checked the project.
   */
  async views(projectId: string, caseIds?: readonly string[]): Promise<FlakyTestView[]> {
    if (!this.projections.enabled) return this.liveViews(projectId, 'all', {}, caseIds);
    const all = await this.projectViews(projectId, 'all');
    if (caseIds === undefined) return all;
    const only = new Set(caseIds);
    return all.filter((view) => only.has(view.testCase.id));
  }

  /** Every view of the project for one source, from the projection when servable. */
  private async projectViews(projectId: string, source: FlakySource): Promise<FlakyTestView[]> {
    return (
      await this.projections.read<FlakyTestView[]>(projectId, 'flaky', scopeKeyOf({ source }))
    ).value;
  }

  /** The live computation (S7-F6), unchanged: cases with results, optionally narrowed. */
  private async liveViews(
    projectId: string,
    source: FlakySource,
    filters: { suiteId?: string; q?: string } = {},
    caseIds?: readonly string[],
  ): Promise<FlakyTestView[]> {
    const only = caseIds === undefined ? null : new Set(caseIds);
    const rules = await this.rulesOf(projectId);
    const samples = await this.flaky.samples(projectId, source, rules.window);
    const byCase = new Map<string, SampleRow[]>();
    for (const sample of samples) {
      if (only !== null && !only.has(sample.testCaseId)) continue;
      byCase.set(sample.testCaseId, [...(byCase.get(sample.testCaseId) ?? []), sample]);
    }
    const ids = [...byCase.keys()];
    if (ids.length === 0) return [];
    const [cases, marks] = await Promise.all([
      this.flaky.cases(projectId, ids, filters),
      this.flaky.currentMarks(projectId, ids),
    ]);
    return cases.map((testCase) =>
      toView(testCase, byCase.get(testCase.id) ?? [], marks.get(testCase.id) ?? null, rules),
    );
  }

  async get(testCaseId: string, query: FlakyDetailQuery): Promise<FlakyTestDetailView> {
    const testCase = await this.requireCase(testCaseId);
    const rules = await this.rulesOf(testCase.projectId);
    const [samples, marks] = await Promise.all([
      this.flaky.samples(testCase.projectId, query.source, rules.window, testCase.id),
      this.flaky.marks(testCase.id),
    ]);
    const view = toView(testCase, samples, marks[0] ?? null, rules);
    return {
      ...view,
      rules,
      history: history(samples),
      marks: marks.map(toMark),
    };
  }

  async mark(
    testCaseId: string,
    input: MarkFlakyInput,
    userId: string,
  ): Promise<FlakyTestDetailView> {
    const testCase = await this.requireCase(testCaseId);
    await this.prisma.runInTransaction(async (tx) => {
      const mark = await this.flaky.addMark(
        {
          projectId: testCase.projectId,
          testCaseId: testCase.id,
          state: input.state,
          reason: input.reason,
          markedById: userId,
        },
        tx,
      );
      await this.audit.record(
        {
          action: AuditAction.update,
          entityType: 'TestCase',
          entityId: testCase.id,
          summary: `${testCase.key} flaky mark: ${input.state}`,
          changes: { flakyMark: { id: mark.id, state: input.state, reason: input.reason } },
        },
        tx,
      );
    });
    return this.get(testCase.id, { source: 'all' });
  }

  private async requireCase(id: string): Promise<CaseRow> {
    const testCase = await this.flaky.findCase(id);
    if (testCase === null) {
      throw new NotFoundError('Test case');
    }
    await this.access.assertRouteAccess(testCase.projectId, 'Test case');
    return testCase;
  }
}

function toMark(row: MarkRow): FlakyMarkRef {
  return {
    state: row.state as FlakyMarkState,
    reason: row.reason,
    markedBy: row.markedBy,
    markedAt: row.createdAt.toISOString(),
  };
}

function toView(
  testCase: CaseRow,
  samples: SampleRow[],
  mark: MarkRow | null,
  rules: FlakyRules,
): FlakyTestView {
  const analysis = analyzeFlakiness(samples, rules);
  const current = mark === null ? null : toMark(mark);
  const effective = effectiveFlakyStatus(analysis, current);
  const automated = samples.filter((sample) => sample.automated).length;
  return {
    ...analysis,
    ...effective,
    detectedStatus: analysis.status,
    mark: current,
    automatedExecutions: automated,
    manualExecutions: samples.length - automated,
    testCase: {
      id: testCase.id,
      key: testCase.key,
      title: testCase.title,
      suiteId: testCase.suiteId,
      suiteName: testCase.suite.name,
    },
  };
}

/** Newest first; `flip` marks a result that differs from the previous one. */
function history(samples: SampleRow[]): FlakyHistoryEntry[] {
  const ordered = [...samples].reverse();
  const previous = new Map<string, SampleRow>();
  const entries = ordered.map((sample) => {
    const before = previous.get(sample.iterationKey);
    previous.set(sample.iterationKey, sample);
    return {
      resultId: sample.resultId,
      status: sample.status,
      executedAt: sample.executedAt.toISOString(),
      caseVersion: sample.caseVersion,
      iterationKey: sample.iterationKey,
      iterationLabel: sample.iterationLabel,
      source: sample.automated ? ('automation' as const) : ('manual' as const),
      run: { id: sample.runId, name: sample.runName },
      runCaseId: sample.runCaseId,
      flip:
        before !== undefined &&
        before.caseVersion === sample.caseVersion &&
        before.status !== sample.status,
    };
  });
  return entries.reverse();
}

const RANK = new Map(FLAKY_STATUSES.map((status, index) => [status, index]));

function comparator(sort: ListFlakyTestsQuery['sort'], order: 'asc' | 'desc') {
  const sign = order === 'asc' ? 1 : -1;
  const value = (row: FlakyTestView): number | string => {
    switch (sort) {
      case 'status':
        // Most problematic first when descending.
        return -(RANK.get(row.status) ?? 0);
      case 'flipRate':
        return row.flipRate ?? -1;
      case 'failRate':
        return row.failRate ?? -1;
      case 'executions':
        return row.executions;
      case 'lastExecutedAt':
        return row.lastExecutedAt ?? '';
      case 'key':
        return row.testCase.key;
    }
  };
  return (a: FlakyTestView, b: FlakyTestView): number => {
    const left = value(a);
    const right = value(b);
    if (left !== right) {
      return (left < right ? -1 : 1) * sign;
    }
    return (b.flipRate ?? -1) - (a.flipRate ?? -1) || a.testCase.key.localeCompare(b.testCase.key);
  };
}
