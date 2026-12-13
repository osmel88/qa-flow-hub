import { Injectable, OnModuleInit } from '@nestjs/common';
import { AuditAction, Prisma } from '@prisma/client';
import {
  DEFAULT_RISK_CONFIG,
  ListRiskQuery,
  Paginated,
  RISK_ENTITY_TYPES,
  RISK_LEVELS,
  ReadinessFacts,
  ReadinessLink,
  RiskEntityRef,
  RiskChangeSource,
  RiskConfig,
  RiskFactor,
  RiskEntityType,
  RiskHistoryView,
  RiskLevel,
  RiskReviewSignal,
  RiskSettingsView,
  RiskSummaryView,
  RiskTrendPoint,
  RiskTrendView,
  RiskView,
  ScopeRiskCase,
  ScopeRiskView,
  UpdateRiskAssessmentInput,
  UpdateRiskConfigInput,
  buildPaginationMeta,
  riskConfigSchema,
  computeRisk,
  isHighRisk,
} from '@qa-flow-hub/shared';
import { PrismaService, PrismaTransaction } from '../../database/prisma.service';
import { NotFoundError } from '../../errors';
import { AuditService } from '../audit/audit.service';
import { FlakyService } from '../flaky/flaky.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { earliestOf, windowBoundary } from '../projections/projection-freshness';
import { ProjectionsService } from '../projections/projections.service';
import { TestCyclesService } from '../test-plans/test-cycles.service';
import { TestPlansService } from '../test-plans/test-plans.service';
import { AssessmentRow, RiskEntityRow, RiskRepository } from './risk.repository';

const OPEN_DEFECT_STATUSES = new Set(['open', 'triaged', 'in_progress', 'reopened']);
const DAY_MS = 86_400_000;

const ENTITY_LABEL: Record<RiskEntityType, string> = {
  requirement: 'Requirement',
  work_item: 'Work item',
  test_case: 'Test case',
};
const AUDIT_ENTITY: Record<RiskEntityType, string> = {
  requirement: 'Requirement',
  work_item: 'WorkItem',
  test_case: 'TestCase',
};

interface CaseFacts {
  recentDefects: number;
  openSeverities: string[];
  /** Latest executed result status; null when the case never ran. */
  latestStatus: string | null;
  flakyStatus: string;
}

/** {@link ProjectRisk} as JSON can hold it: maps become entry lists. */
interface StoredRisk {
  views: RiskView[];
  cases: Array<[string, CaseFacts]>;
  casesOfRequirement: Array<[string, string[]]>;
  requirementsOfWorkItem: Array<[string, string[]]>;
}

function toStoredRisk(risk: ProjectRisk): StoredRisk {
  const sets = (map: Map<string, Set<string>>): Array<[string, string[]]> =>
    [...map].map(([key, set]) => [key, [...set]]);
  return {
    views: risk.views,
    cases: [...risk.cases],
    casesOfRequirement: sets(risk.casesOfRequirement),
    requirementsOfWorkItem: sets(risk.requirementsOfWorkItem),
  };
}

function fromStoredRisk(stored: StoredRisk): ProjectRisk {
  const sets = (entries: Array<[string, string[]]>) =>
    new Map(entries.map(([key, ids]) => [key, new Set(ids)]));
  return {
    views: stored.views,
    byKey: new Map(stored.views.map((view) => [viewKey(view.entity.type, view.entity.id), view])),
    cases: new Map(stored.cases),
    casesOfRequirement: sets(stored.casesOfRequirement),
    requirementsOfWorkItem: sets(stored.requirementsOfWorkItem),
  };
}

/** Risk views of one project, evaluated together because they share the case facts. */
export interface ProjectRisk {
  views: RiskView[];
  byKey: Map<string, RiskView>;
  cases: Map<string, CaseFacts>;
  casesOfRequirement: Map<string, Set<string>>;
  requirementsOfWorkItem: Map<string, Set<string>>;
}

/**
 * Fields whose change is a significant (content) change. Status, priority,
 * assignee, rank, sprint, release, parent, labels and tags are administrative.
 */
export const REQUIREMENT_CONTENT_FIELDS = ['title', 'description', 'acceptanceCriteria', 'type'];
export const WORK_ITEM_CONTENT_FIELDS = ['title', 'description', 'type', 'estimate'];

interface Change {
  at: Date;
  source: RiskChangeSource;
}
const later = (current: Change | undefined, next: Change): Change =>
  current === undefined || next.at > current.at ? next : current;

const viewKey = (type: RiskEntityType, id: string) => `${type}:${id}`;
const ref = (view: RiskView): RiskEntityRef => view.entity;
const readinessLink = (view: RiskView): ReadinessLink => ({
  kind: view.entity.type,
  id: view.entity.id,
  label: `${view.entity.key}: ${view.entity.title}`,
});

/**
 * Risk-based testing (S7-F9). The score is derived on every read with the
 * shared `computeRisk()`; the only stored data are the manual inputs of
 * `risk_assessments`, whose changes go to the audit log.
 */
@Injectable()
export class RiskService implements OnModuleInit {
  constructor(
    private readonly risk: RiskRepository,
    private readonly access: ProjectAccessService,
    private readonly flaky: FlakyService,
    private readonly plans: TestPlansService,
    private readonly cycles: TestCyclesService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly projections: ProjectionsService,
  ) {}

  onModuleInit(): void {
    this.projections.register('risk', async (projectId, _scopeKey, now) => {
      const { risk, validUntil } = await this.evaluateLive(projectId, now);
      return { value: toStoredRisk(risk), validUntil };
    });
  }

  async list(query: ListRiskQuery): Promise<Paginated<RiskView>> {
    const projectId = await this.access.authorizeProjectScope(query.projectId);
    if (projectId === null) {
      return { data: [], meta: buildPaginationMeta(query, 0) };
    }
    const { views } = await this.evaluate(projectId);
    const q = query.q?.toLowerCase();
    const rows = views.filter(
      (view) =>
        (query.entityType === undefined || view.entity.type === query.entityType) &&
        (query.level === undefined || view.level === query.level) &&
        (query.minLevel === undefined ||
          RISK_LEVELS.indexOf(view.level) >= RISK_LEVELS.indexOf(query.minLevel)) &&
        (query.priority === undefined || view.priority === query.priority) &&
        (q === undefined ||
          q === '' ||
          view.entity.key.toLowerCase().includes(q) ||
          view.entity.title.toLowerCase().includes(q)),
    );
    const direction = query.order === 'asc' ? 1 : -1;
    rows.sort((a, b) => {
      if (query.sort === 'score') {
        const byScore = (a.score - b.score) * direction;
        if (byScore !== 0) return byScore;
        const byLevel = (RISK_LEVELS.indexOf(a.level) - RISK_LEVELS.indexOf(b.level)) * direction;
        if (byLevel !== 0) return byLevel;
        return a.entity.key.localeCompare(b.entity.key);
      }
      return a.entity.key.localeCompare(b.entity.key) * direction;
    });
    const start = (query.page - 1) * query.pageSize;
    return {
      data: rows.slice(start, start + query.pageSize),
      meta: buildPaginationMeta(query, rows.length),
    };
  }

  async summary(projectIdInput: string): Promise<RiskSummaryView> {
    const projectId = await this.access.authorizeProjectScope(projectIdInput);
    const empty = () =>
      Object.fromEntries(RISK_LEVELS.map((level) => [level, 0])) as Record<RiskLevel, number>;
    const byLevel = Object.fromEntries(RISK_ENTITY_TYPES.map((t) => [t, empty()])) as Record<
      RiskEntityType,
      Record<RiskLevel, number>
    >;
    if (projectId === null) {
      throw new NotFoundError('Project');
    }
    const { views, cases } = await this.evaluate(projectId);
    for (const view of views) byLevel[view.entity.type][view.level] += 1;
    const high = views.filter((view) => isHighRisk(view.level));
    return {
      projectId,
      byLevel,
      uncoveredHighRisk: high
        .filter((view) => view.entity.type !== 'test_case' && view.linkedCases === 0)
        .map(ref),
      unexecutedHighRisk: high
        .filter(
          (view) =>
            view.entity.type === 'test_case' &&
            (cases.get(view.entity.id)?.latestStatus ?? null) === null,
        )
        .map(ref),
      computedAt: new Date().toISOString(),
    };
  }

  async get(type: RiskEntityType, id: string): Promise<RiskView> {
    const entity = await this.requireEntity(type, id);
    const { byKey } = await this.evaluate(entity.projectId);
    const view = byKey.get(viewKey(type, id));
    if (view === undefined) {
      throw new NotFoundError(ENTITY_LABEL[type]);
    }
    return view;
  }

  async update(
    type: RiskEntityType,
    id: string,
    input: UpdateRiskAssessmentInput,
    userId: string,
  ): Promise<RiskView> {
    const entity = await this.requireEntity(type, id);
    const [before] = await this.risk.assessments(entity.projectId, type, id);
    const data = {
      ...(input.impact === undefined ? {} : { impact: input.impact }),
      ...(input.probability === undefined ? {} : { probability: input.probability }),
      ...(input.manualLevel === undefined ? {} : { manualLevel: input.manualLevel }),
      ...(input.rationale === undefined
        ? {}
        : { rationale: input.rationale === '' ? null : input.rationale }),
      updatedById: userId,
    };
    await this.prisma.runInTransaction(async (tx) => {
      const after = await this.risk.upsert(
        { projectId: entity.projectId, entityType: type, entityId: id },
        data,
        tx,
      );
      await this.audit.record(
        {
          action: before === undefined ? AuditAction.create : AuditAction.update,
          entityType: AUDIT_ENTITY[type],
          entityId: id,
          summary: `${entity.key} risk assessment ${before === undefined ? 'set' : 'updated'}`,
          changes: {
            riskAssessment: {
              before: before === undefined ? null : manualInputs(before),
              after: manualInputs(after),
            },
          },
        },
        tx,
      );
    });
    return this.get(type, id);
  }

  async planRisk(id: string): Promise<ScopeRiskView> {
    const progress = await this.plans.progress(id);
    const releaseId = await this.risk.scopeRelease('test_plan', id);
    return this.scopeRisk({ type: 'test_plan', ...progress.plan }, progress.cases, releaseId);
  }

  async cycleRisk(id: string): Promise<ScopeRiskView> {
    const progress = await this.cycles.progress(id);
    const releaseId = await this.risk.scopeRelease('test_cycle', id);
    return this.scopeRisk({ type: 'test_cycle', ...progress.cycle }, progress.cases, releaseId);
  }

  /**
   * Risk levels and review signals of a release's items for readiness. Coverage
   * (uncovered / not executed) is not derived here: readiness reads it from the
   * coverage gaps (S7-F11 debt), the single source of truth.
   */
  async releaseFacts(
    projectId: string,
    releaseId: string,
    requirementIds: string[],
    cases: Array<{ testCaseId: string; status: string }>,
  ): Promise<{
    metrics: { high: number; critical: number };
    review: NonNullable<ReadinessFacts['review']> & { approved: number };
  }> {
    const { byKey } = await this.evaluate(projectId);
    const workItemIds = await this.risk.releaseWorkItemIds(projectId, releaseId);
    const views = [
      ...requirementIds.map((id) => byKey.get(viewKey('requirement', id))),
      ...workItemIds.map((id) => byKey.get(viewKey('work_item', id))),
      ...cases.map((row) => byKey.get(viewKey('test_case', row.testCaseId))),
    ].filter((view): view is RiskView => view !== undefined);
    const caseViews = cases.flatMap((row) => {
      const view = byKey.get(viewKey('test_case', row.testCaseId));
      return view?.review === undefined ? [] : [view];
    });
    const notApproved = caseViews.filter((view) => view.review?.approved === false);
    return {
      review: {
        approved: caseViews.length - notApproved.length,
        notApproved: notApproved.map(readinessLink),
        highRiskNotApproved: notApproved
          .filter((view) => view.review?.operational === true)
          .map(readinessLink),
      },
      metrics: {
        high: views.filter((view) => view.level === 'high').length,
        critical: views.filter((view) => view.level === 'critical').length,
      },
    };
  }

  /** Every risk view of a project; the project must already be authorized. */
  async evaluate(projectId: string, now: Date = new Date()): Promise<ProjectRisk> {
    return (await this.evaluateWithValidity(projectId, now)).risk;
  }

  /**
   * {@link evaluate} plus the first instant a time window (defect history,
   * recent change) can change it. With projections on (S8-F1) the stored
   * evaluation answers while servable; off, this is the live computation.
   */
  async evaluateWithValidity(
    projectId: string,
    now: Date = new Date(),
  ): Promise<{ risk: ProjectRisk; validUntil: Date | null }> {
    if (!this.projections.enabled) return this.evaluateLive(projectId, now);
    const read = await this.projections.read<StoredRisk>(projectId, 'risk', 'project', now);
    return { risk: fromStoredRisk(read.value), validUntil: read.validUntil };
  }

  /**
   * The live evaluation (S7-F9). It also records the risk history of items
   * whose score or level changed; with projections on that happens whenever
   * the projection is rebuilt, which is whenever the result can change.
   */
  private async evaluateLive(
    projectId: string,
    now: Date,
  ): Promise<{ risk: ProjectRisk; validUntil: Date | null }> {
    const [requirements, workItems, testCases] = (await Promise.all(
      RISK_ENTITY_TYPES.map((type) => this.risk.entities(type, { projectId })),
    )) as [RiskEntityRow[], RiskEntityRow[], RiskEntityRow[]];
    const caseIds = testCases.map((c) => c.id);
    const liveCases = new Set(caseIds);
    const config = await this.configOf(projectId);
    const [reqLinks, wiLinks, directLinks, defects, results, flakyViews, assessments, changes] =
      await Promise.all([
        this.risk.requirementCaseLinks(requirements.map((r) => r.id)),
        this.risk.requirementWorkItemLinks(projectId),
        this.risk.workItemCaseLinks(projectId),
        this.risk.defects(projectId),
        this.risk.executedResults(projectId),
        this.flaky.views(projectId, caseIds),
        this.risk.assessments(projectId),
        this.contentChanges(
          projectId,
          requirements.map((r) => r.id),
          workItems.map((w) => w.id),
          new Date(now.getTime() - config.windows.recentChangeDays * DAY_MS),
        ),
      ]);

    const historyFrom = now.getTime() - config.windows.defectHistoryDays * DAY_MS;
    const cases = new Map<string, CaseFacts>(
      caseIds.map((id) => [
        id,
        { recentDefects: 0, openSeverities: [], latestStatus: null, flakyStatus: 'stable' },
      ]),
    );
    for (const defect of defects) {
      const facts = defect.testCaseId === null ? undefined : cases.get(defect.testCaseId);
      if (facts === undefined) continue;
      if (defect.createdAt.getTime() >= historyFrom) facts.recentDefects += 1;
      if (OPEN_DEFECT_STATUSES.has(defect.status)) facts.openSeverities.push(defect.severity);
    }
    for (const result of results) {
      const facts = cases.get(result.testRunCase.testCaseId);
      if (facts !== undefined && facts.latestStatus === null) facts.latestStatus = result.status;
    }
    for (const view of flakyViews) {
      const facts = cases.get(view.testCase.id);
      if (facts !== undefined) facts.flakyStatus = view.status;
    }

    const casesOfRequirement = new Map<string, Set<string>>();
    for (const link of reqLinks) {
      if (!liveCases.has(link.targetId)) continue;
      const set = casesOfRequirement.get(link.sourceId) ?? new Set<string>();
      set.add(link.targetId);
      casesOfRequirement.set(link.sourceId, set);
    }
    // A work item is covered by its own linked cases plus those of the requirements it implements.
    const casesOfWorkItem = new Map<string, Set<string>>();
    const requirementsOfWorkItem = new Map<string, Set<string>>();
    for (const link of wiLinks) {
      const set = casesOfWorkItem.get(link.workItemId) ?? new Set<string>();
      for (const id of casesOfRequirement.get(link.requirementId) ?? []) set.add(id);
      casesOfWorkItem.set(link.workItemId, set);
      const reqs = requirementsOfWorkItem.get(link.workItemId) ?? new Set<string>();
      reqs.add(link.requirementId);
      requirementsOfWorkItem.set(link.workItemId, reqs);
    }
    for (const link of directLinks) {
      if (!liveCases.has(link.testCaseId)) continue;
      const set = casesOfWorkItem.get(link.workItemId) ?? new Set<string>();
      set.add(link.testCaseId);
      casesOfWorkItem.set(link.workItemId, set);
    }
    const assessmentOf = new Map(
      assessments.map((row) => [viewKey(row.entityType as RiskEntityType, row.entityId), row]),
    );

    const views: RiskView[] = [];
    const build = (type: RiskEntityType, row: RiskEntityRow, linked: Iterable<string>) => {
      const facts = [...linked].flatMap((id) => {
        const entry = cases.get(id);
        return entry === undefined ? [] : [entry];
      });
      const assessment = assessmentOf.get(viewKey(type, row.id)) ?? null;
      const evaluation = computeRisk(
        {
          entityType: type,
          priority: row.priority,
          impact: assessment?.impact ?? null,
          probability: assessment?.probability ?? null,
          manualLevel: (assessment?.manualLevel as RiskLevel | null | undefined) ?? null,
          recentDefects: facts.reduce((sum, f) => sum + f.recentDefects, 0),
          openDefectSeverities: facts.flatMap((f) => f.openSeverities),
          linkedCases: facts.length,
          latestStatuses: facts.flatMap((f) => (f.latestStatus === null ? [] : [f.latestStatus])),
          flakyStatuses: facts.map((f) => f.flakyStatus),
          changedAt: changes.get(viewKey(type, row.id))?.at ?? null,
          changeSource: changes.get(viewKey(type, row.id))?.source ?? null,
        },
        now,
        config,
      );
      views.push({
        ...evaluation,
        entity: { type, id: row.id, key: row.key, title: row.title },
        assessment: {
          impact: assessment?.impact ?? null,
          probability: assessment?.probability ?? null,
          manualLevel: (assessment?.manualLevel as RiskLevel | null | undefined) ?? null,
          rationale: assessment?.rationale ?? null,
          updatedAt: assessment?.updatedAt.toISOString() ?? null,
          updatedBy: assessment?.updatedBy ?? null,
        },
        linkedCases: facts.length,
        ...(type === 'test_case' && row.reviewStatus !== undefined && row.version !== undefined
          ? {
              review: reviewSignal(
                row.reviewStatus,
                row.version,
                row.approvedVersion ?? null,
                evaluation.level,
              ),
            }
          : {}),
      });
    };
    for (const row of requirements) build('requirement', row, casesOfRequirement.get(row.id) ?? []);
    for (const row of workItems) build('work_item', row, casesOfWorkItem.get(row.id) ?? []);
    for (const row of testCases) build('test_case', row, [row.id]);

    const validUntil = earliestOf(
      windowBoundary(
        defects.map((defect) => defect.createdAt),
        config.windows.defectHistoryDays * DAY_MS,
        now,
      ),
      windowBoundary(
        [...changes.values()].map((change) => change.at),
        config.windows.recentChangeDays * DAY_MS,
        now,
      ),
    );
    return {
      risk: {
        views,
        byKey: new Map(views.map((view) => [viewKey(view.entity.type, view.entity.id), view])),
        cases,
        casesOfRequirement,
        requirementsOfWorkItem,
      },
      validUntil,
    };
  }

  /** The project's risk configuration, or the defaults when none (or an invalid one) is stored. */
  async configOf(projectId: string): Promise<RiskConfig> {
    const row = await this.risk.settings(projectId);
    if (row === null) return DEFAULT_RISK_CONFIG;
    const parsed = riskConfigSchema.safeParse(row.config);
    return parsed.success ? parsed.data : DEFAULT_RISK_CONFIG;
  }

  async settings(projectIdInput: string): Promise<RiskSettingsView> {
    const projectId = await this.requireProject(projectIdInput);
    const row = await this.risk.settings(projectId);
    const parsed = row === null ? null : riskConfigSchema.safeParse(row.config);
    return {
      projectId,
      config: parsed?.success === true ? parsed.data : DEFAULT_RISK_CONFIG,
      customized: parsed?.success === true,
      defaults: DEFAULT_RISK_CONFIG,
      updatedAt: row?.updatedAt.toISOString() ?? null,
      updatedBy: row?.updatedBy ?? null,
    };
  }

  async updateSettings(
    projectIdInput: string,
    config: UpdateRiskConfigInput,
    userId: string,
  ): Promise<RiskSettingsView> {
    const projectId = await this.requireProject(projectIdInput);
    const before = await this.configOf(projectId);
    await this.prisma.runInTransaction(async (tx) => {
      await this.risk.upsertSettings(projectId, config, userId, tx);
      await this.audit.record(
        {
          action: AuditAction.update,
          entityType: 'RiskSetting',
          entityId: projectId,
          summary: 'Risk configuration updated',
          changes: {
            riskConfig: { before, after: config },
          } as unknown as Prisma.InputJsonValue,
        },
        tx,
      );
    });
    return this.settings(projectId);
  }

  /** Recorded changes of one item's risk; reads snapshots only (no recompute). */
  async history(type: RiskEntityType, id: string, days: number): Promise<RiskHistoryView> {
    const entity = await this.requireEntity(type, id);
    const since = new Date(Date.now() - days * DAY_MS);
    const rows = await this.risk.history(entity.projectId, type, id, since);
    return {
      entity: { type, id: entity.id, key: entity.key, title: entity.title },
      points: rows.map((row) => ({
        recordedAt: row.recordedAt.toISOString(),
        score: row.score,
        computedLevel: row.computedLevel as RiskLevel,
        level: row.level as RiskLevel,
        factors: Array.isArray(row.factors) ? (row.factors as unknown as RiskFactor[]) : null,
      })),
    };
  }

  /**
   * Items per level at the end of each day, replaying the change-point
   * snapshots (no recompute). Days before the first snapshot are omitted.
   */
  async trend(projectIdInput: string, days: number, now = new Date()): Promise<RiskTrendView> {
    const projectId = await this.requireProject(projectIdInput);
    const rows = await this.risk.snapshots(projectId);
    const state = new Map<string, RiskLevel>();
    const points: RiskTrendPoint[] = [];
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    let index = 0;
    for (let d = days - 1; d >= 0; d -= 1) {
      const dayEnd = today - d * DAY_MS + DAY_MS;
      while (index < rows.length && rows[index]!.recordedAt.getTime() < dayEnd) {
        const row = rows[index]!;
        state.set(`${row.entityType}:${row.entityId}`, row.level as RiskLevel);
        index += 1;
      }
      if (state.size === 0) continue;
      const point: RiskTrendPoint = {
        date: new Date(dayEnd - DAY_MS).toISOString().slice(0, 10),
        low: 0,
        medium: 0,
        high: 0,
        critical: 0,
      };
      for (const level of state.values()) point[level] += 1;
      points.push(point);
    }
    return { projectId, days, points };
  }

  /**
   * Risk history (S8-F2): written by the history worker, never by a read. One
   * row per item whose score or level changed since its last row, with the
   * factors and the configuration in force; returns how many rows it wrote.
   */
  async recordHistory(
    projectId: string,
    views: RiskView[],
    config: RiskConfig,
    now: Date,
    tx?: PrismaTransaction,
  ): Promise<number> {
    const latest = new Map(
      (await this.risk.latestSnapshots(projectId, tx)).map((row) => [
        `${row.entityType}:${row.entityId}`,
        row,
      ]),
    );
    const changed = views.filter((view) => {
      const last = latest.get(viewKey(view.entity.type, view.entity.id));
      return (
        last === undefined ||
        last.score !== view.score ||
        last.level !== view.level ||
        last.computedLevel !== view.computedLevel
      );
    });
    await this.risk.addSnapshots(
      projectId,
      changed.map((view) => ({
        entityType: view.entity.type,
        entityId: view.entity.id,
        score: view.score,
        level: view.level,
        computedLevel: view.computedLevel,
        factors: view.factors as unknown as Prisma.InputJsonValue,
      })),
      config as unknown as Prisma.InputJsonValue,
      now,
      tx,
    );
    return changed.length;
  }

  /**
   * Latest significant change per item inside the window: a later requirement
   * version that changed content fields, a later test case version, a work
   * item edit of content fields, or development linked to the work item.
   * Creation (version 1) and administrative edits do not count.
   */
  private async contentChanges(
    projectId: string,
    requirementIds: string[],
    workItemIds: string[],
    since: Date,
  ): Promise<Map<string, Change>> {
    const [reqVersions, caseVersions, edits, development] = await Promise.all([
      this.risk.requirementVersionsSince(requirementIds, since),
      this.risk.testCaseVersionsSince(projectId, since),
      this.risk.workItemEditsSince(workItemIds, since),
      this.risk.workItemDevelopmentSince(projectId, since),
    ]);
    const out = new Map<string, Change>();
    const put = (key: string, change: Change) => out.set(key, later(out.get(key), change));
    let previous: (typeof reqVersions)[number] | undefined;
    for (const version of reqVersions) {
      if (
        previous !== undefined &&
        previous.requirementId === version.requirementId &&
        version.changedAt >= since &&
        contentDiffers(previous.snapshot, version.snapshot, REQUIREMENT_CONTENT_FIELDS)
      ) {
        put(viewKey('requirement', version.requirementId), {
          at: version.changedAt,
          source: 'requirement_version',
        });
      }
      previous = version;
    }
    for (const version of caseVersions) {
      put(viewKey('test_case', version.testCaseId), {
        at: version.createdAt,
        source: 'test_case_version',
      });
    }
    for (const edit of edits) {
      if (edit.entityId === null) continue;
      const fields = Object.keys((edit.changes ?? {}) as Record<string, unknown>);
      if (fields.some((field) => WORK_ITEM_CONTENT_FIELDS.includes(field))) {
        put(viewKey('work_item', edit.entityId), { at: edit.createdAt, source: 'work_item_edit' });
      }
    }
    for (const link of development) {
      const at = link.artifact.occurredAt ?? link.createdAt;
      if (at >= since) put(viewKey('work_item', link.workItemId), { at, source: 'development' });
    }
    return out;
  }

  private async requireProject(projectIdInput: string): Promise<string> {
    const projectId = await this.access.authorizeProjectScope(projectIdInput);
    if (projectId === null) {
      throw new NotFoundError('Project');
    }
    return projectId;
  }

  private async scopeRisk(
    scope: ScopeRiskView['scope'] & { projectId?: string },
    progressCases: Array<{ testCaseId: string; key: string; title: string; status: string }>,
    releaseId: string | null,
  ): Promise<ScopeRiskView> {
    const projectId = await this.projectOfCases(progressCases.map((c) => c.testCaseId));
    const risk = projectId === null ? null : await this.evaluate(projectId);
    const scopeCases = new Set(progressCases.map((c) => c.testCaseId));
    // Requirements of the scope: those its cases verify, plus those implemented
    // by work items of the plan/cycle release. Never the whole project.
    const scopeRequirements = new Set<string>();
    if (risk !== null) {
      for (const [requirementId, linked] of risk.casesOfRequirement) {
        if ([...linked].some((id) => scopeCases.has(id))) scopeRequirements.add(requirementId);
      }
      if (releaseId !== null && projectId !== null) {
        for (const workItemId of await this.risk.releaseWorkItemIds(projectId, releaseId)) {
          for (const id of risk.requirementsOfWorkItem.get(workItemId) ?? []) {
            scopeRequirements.add(id);
          }
        }
      }
    }
    const cases: ScopeRiskCase[] = progressCases.map((row) => {
      const view = risk?.byKey.get(viewKey('test_case', row.testCaseId));
      return {
        testCaseId: row.testCaseId,
        key: row.key,
        title: row.title,
        status: row.status,
        score: view?.score ?? 0,
        level: view?.level ?? 'low',
        priority: view?.priority ?? 'P4',
      };
    });
    cases.sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
    const high = cases.filter((c) => isHighRisk(c.level));
    const executed = high.filter((c) => c.status !== 'untested').length;
    return {
      scope: { type: scope.type, id: scope.id, name: scope.name },
      cases,
      coverage: {
        highRisk: high.length,
        executed,
        percent: high.length === 0 ? null : Math.round((executed / high.length) * 1000) / 10,
      },
      unexecutedHighRisk: high.filter((c) => c.status === 'untested'),
      // High/critical scope requirements with no linked case inside this scope.
      uncoveredHighRiskRequirements:
        risk === null
          ? []
          : risk.views
              .filter(
                (view) =>
                  view.entity.type === 'requirement' &&
                  scopeRequirements.has(view.entity.id) &&
                  isHighRisk(view.level) &&
                  ![...(risk.casesOfRequirement.get(view.entity.id) ?? [])].some((id) =>
                    scopeCases.has(id),
                  ),
              )
              .map(ref),
      computedAt: new Date().toISOString(),
    };
  }

  private async projectOfCases(caseIds: string[]): Promise<string | null> {
    const id = caseIds[0];
    if (id === undefined) return null;
    const [first] = await this.risk.entities('test_case', { id });
    return first?.projectId ?? null;
  }

  private async requireEntity(type: RiskEntityType, id: string): Promise<RiskEntityRow> {
    const [entity] = await this.risk.entities(type, { id });
    if (entity === undefined) {
      throw new NotFoundError(ENTITY_LABEL[type]);
    }
    await this.access.assertRouteAccess(entity.projectId, ENTITY_LABEL[type]);
    return entity;
  }
}

function manualInputs(row: AssessmentRow) {
  return {
    impact: row.impact,
    probability: row.probability,
    manualLevel: row.manualLevel,
    rationale: row.rationale,
  };
}

function contentDiffers(before: Prisma.JsonValue, after: Prisma.JsonValue, fields: string[]) {
  const a = (before ?? {}) as Record<string, unknown>;
  const b = (after ?? {}) as Record<string, unknown>;
  return fields.some(
    (field) => JSON.stringify(a[field] ?? null) !== JSON.stringify(b[field] ?? null),
  );
}

/**
 * Review state of a test case as a 0-point risk signal (S7-F10 debt): it never
 * changes the score; `operational` marks a high/critical case without an
 * approval of its current version.
 */
function reviewSignal(
  reviewStatus: RiskReviewSignal['reviewStatus'],
  currentVersion: number,
  approvedVersion: number | null,
  level: RiskLevel,
): RiskReviewSignal {
  const approved = reviewStatus === 'approved' && approvedVersion === currentVersion;
  return {
    reviewStatus,
    currentVersion,
    approvedVersion,
    approved,
    outdated: approvedVersion !== null && approvedVersion < currentVersion,
    operational: !approved && isHighRisk(level),
  };
}
