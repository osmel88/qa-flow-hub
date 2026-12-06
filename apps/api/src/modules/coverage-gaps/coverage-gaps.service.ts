import { Injectable } from '@nestjs/common';
import { AuditAction } from '@prisma/client';
import {
  COVERAGE_GAP_SEVERITIES,
  COVERAGE_GAP_TYPES,
  CoverageCaseFact,
  CoverageGapEntityType,
  CoverageGapListView,
  CoverageGapSettings,
  CoverageGapSettingsInput,
  CoverageGapSettingsView,
  CoverageGapView,
  CoverageEvaluation,
  DEFAULT_COVERAGE_GAP_SETTINGS,
  ListCoverageGapsQuery,
  RISK_LEVELS,
  evaluateCoverage as evaluateCoverageShared,
  isApprovedVersion,
} from '@qa-flow-hub/shared';
import { PrismaService } from '../../database/prisma.service';
import { NotFoundError } from '../../errors';
import { AuditService } from '../audit/audit.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { RiskService } from '../risk/risk.service';
import { TestCaseReviewPolicyService } from '../test-design/test-case-review-policy.service';
import { CoverageGapsRepository } from './coverage-gaps.repository';

type Latest = CoverageCaseFact['latest'];

/** One requirement, work item or case and the facts its gaps are derived from. */
interface Subject {
  entityType: CoverageGapEntityType;
  id: string;
  key: string;
  title: string;
  status: string;
  caseIds: string[];
}

const MESSAGES: Record<string, (values: Record<string, number | string>) => string> = {
  no_cases: () => 'No test case is linked.',
  only_archived: (v) => `Only archived test cases are linked (${v['linked']}).`,
  only_unapproved: (v) =>
    `Review is required and none of the ${v['linked']} linked cases is approved at its current version.`,
  never_executed: (v) => `None of the ${v['effective']} covering cases has a valid execution.`,
  stale: (v) => `No valid execution in the last ${v['days']} days (last on ${v['last']}).`,
  failed: (v) => `${v['cases']} covering case(s) failed in the latest execution.`,
  blocked: (v) => `${v['cases']} covering case(s) are blocked; blocked is not counted as evidence.`,
};

/**
 * Coverage gaps of a project (S7-F11), derived on read; nothing but the
 * settings is stored. Rules live in `evaluateCoverage()` (shared).
 */
@Injectable()
export class CoverageGapsService {
  constructor(
    private readonly gaps: CoverageGapsRepository,
    private readonly access: ProjectAccessService,
    private readonly risk: RiskService,
    private readonly reviewPolicy: TestCaseReviewPolicyService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(
    projectIdInput: string,
    query: ListCoverageGapsQuery,
    now = new Date(),
  ): Promise<CoverageGapListView> {
    const projectId = await this.requireProject(projectIdInput);
    const project = await this.gaps.project(projectId);
    if (project === null) throw new NotFoundError('Project');
    const settings = await this.settingsOf(projectId);
    const { reviewRequired } = await this.reviewPolicy.policy(projectId);
    const scope = await this.scope(projectId, query);

    const requirements = await this.gaps.requirements(projectId);
    const [workItems, cases, reqLinks, wiReqLinks, wiCaseLinks, results, riskView] =
      await Promise.all([
        this.gaps.workItems(projectId),
        this.gaps.testCases(projectId),
        this.gaps.requirementCaseLinks(requirements.map((row) => row.id)),
        this.gaps.requirementWorkItemLinks(projectId),
        this.gaps.workItemCaseLinks(projectId),
        this.gaps.results(projectId, scope.runIds),
        this.risk.evaluate(projectId, now),
      ]);

    const caseById = new Map(cases.map((row) => [row.id, row]));
    const latest = new Map<string, Latest>();
    for (const result of results) {
      const caseId = result.testRunCase.testCaseId;
      if (!latest.has(caseId) && result.executedAt !== null && result.status !== 'untested') {
        latest.set(caseId, { status: result.status, executedAt: result.executedAt });
      }
    }
    const casesOfRequirement = new Map<string, Set<string>>();
    for (const link of reqLinks) {
      if (!caseById.has(link.targetId)) continue;
      const set = casesOfRequirement.get(link.sourceId) ?? new Set<string>();
      set.add(link.targetId);
      casesOfRequirement.set(link.sourceId, set);
    }
    const casesOfWorkItem = new Map<string, Set<string>>();
    const add = (workItemId: string, caseId: string) => {
      const set = casesOfWorkItem.get(workItemId) ?? new Set<string>();
      set.add(caseId);
      casesOfWorkItem.set(workItemId, set);
    };
    for (const link of wiReqLinks) {
      for (const caseId of casesOfRequirement.get(link.requirementId) ?? [])
        add(link.workItemId, caseId);
    }
    for (const link of wiCaseLinks)
      if (caseById.has(link.testCaseId)) add(link.workItemId, link.testCaseId);

    const subjects: Subject[] = [
      ...requirements.map((row) => ({
        entityType: 'requirement' as const,
        ...row,
        caseIds: [...(casesOfRequirement.get(row.id) ?? [])],
      })),
      ...workItems.map((row) => ({
        entityType: 'work_item' as const,
        id: row.id,
        key: row.key,
        title: row.title,
        status: row.status,
        caseIds: [...(casesOfWorkItem.get(row.id) ?? [])],
      })),
      ...cases
        .filter((row) => row.archivedAt === null)
        .map((row) => ({
          entityType: 'test_case' as const,
          id: row.id,
          key: row.key,
          title: row.title,
          status: row.status,
          caseIds: [row.id],
        })),
    ];

    const inScope = (subject: Subject): boolean => {
      if (scope.caseIds === null && scope.workItemIds === null) return true;
      if (subject.entityType === 'work_item' && scope.workItemIds?.has(subject.id)) return true;
      if (subject.entityType === 'test_case') return scope.caseIds?.has(subject.id) ?? false;
      return (
        subject.caseIds.some((id) => scope.caseIds?.has(id) ?? false) ||
        (subject.entityType === 'requirement' && (scope.requirementIds?.has(subject.id) ?? false))
      );
    };
    const minRisk = query.riskLevel === undefined ? 0 : RISK_LEVELS.indexOf(query.riskLevel);

    const all: CoverageGapView[] = [];
    for (const subject of subjects) {
      if (query.entityType !== undefined && subject.entityType !== query.entityType) continue;
      if (
        query.requirementId !== undefined &&
        !(subject.entityType === 'requirement' && subject.id === query.requirementId)
      )
        continue;
      if (
        query.workItemId !== undefined &&
        !(subject.entityType === 'work_item' && subject.id === query.workItemId)
      )
        continue;
      if (query.status !== undefined && subject.status !== query.status) continue;
      if (!inScope(subject)) continue;
      const view = riskView.byKey.get(`${subject.entityType}:${subject.id}`);
      const level = view?.level ?? null;
      if (minRisk > 0 && (level === null || RISK_LEVELS.indexOf(level) < minRisk)) continue;
      const facts: CoverageCaseFact[] = subject.caseIds.flatMap((id) => {
        const row = caseById.get(id);
        if (row === undefined) return [];
        const result = latest.get(id) ?? null;
        return [
          {
            id,
            archived: row.archivedAt !== null,
            approved: isApprovedVersion(row),
            latest: result,
          },
        ];
      });
      for (const gap of evaluateFor(subject, level, facts, reviewRequired, settings, now)) {
        all.push(this.toView(gap, subject, project, view, caseById, settings, now));
      }
    }

    const filtered = all.filter(
      (gap) =>
        (query.type === undefined || gap.type === query.type) &&
        (query.severity === undefined || gap.severity === query.severity),
    );
    const order = (gap: CoverageGapView) => COVERAGE_GAP_SEVERITIES.indexOf(gap.severity);
    filtered.sort(
      (a, b) =>
        order(b) - order(a) ||
        a.entity.key.localeCompare(b.entity.key) ||
        a.type.localeCompare(b.type),
    );
    const byType = Object.fromEntries(
      COVERAGE_GAP_TYPES.map((type) => [type, 0]),
    ) as CoverageGapListView['summary']['byType'];
    const bySeverity = Object.fromEntries(
      COVERAGE_GAP_SEVERITIES.map((s) => [s, 0]),
    ) as CoverageGapListView['summary']['bySeverity'];
    for (const gap of filtered) {
      byType[gap.type] += 1;
      bySeverity[gap.severity] += 1;
    }
    const start = (query.page - 1) * query.pageSize;
    return {
      data: filtered.slice(start, start + query.pageSize),
      meta: {
        page: query.page,
        pageSize: query.pageSize,
        total: filtered.length,
        totalPages: Math.max(1, Math.ceil(filtered.length / query.pageSize)),
      },
      summary: { total: filtered.length, byType, bySeverity },
      settings: { ...settings, reviewRequired },
      computedAt: now.toISOString(),
    };
  }

  async settings(projectIdInput: string): Promise<CoverageGapSettingsView> {
    const projectId = await this.requireProject(projectIdInput);
    const row = await this.gaps.setting(projectId);
    return {
      projectId,
      ...(await this.settingsOf(projectId)),
      customized: row !== null,
      defaults: { ...DEFAULT_COVERAGE_GAP_SETTINGS },
      updatedAt: row?.updatedAt.toISOString() ?? null,
    };
  }

  async updateSettings(
    projectIdInput: string,
    input: CoverageGapSettingsInput,
    userId: string,
  ): Promise<CoverageGapSettingsView> {
    const projectId = await this.requireProject(projectIdInput);
    await this.prisma.runInTransaction(async (tx) => {
      const before = await this.settingsOf(projectId);
      await this.gaps.upsertSetting(projectId, input, userId, tx);
      await this.audit.record(
        {
          action: AuditAction.update,
          entityType: 'CoverageGapSetting',
          entityId: projectId,
          summary: `Coverage gap settings: ${input.recentExecutionDays}-day window`,
          changes: { before: { ...before }, after: { ...input } },
        },
        tx,
      );
    });
    return this.settings(projectId);
  }

  private async settingsOf(projectId: string): Promise<CoverageGapSettings> {
    const row = await this.gaps.setting(projectId);
    return row === null
      ? { ...DEFAULT_COVERAGE_GAP_SETTINGS }
      : {
          recentExecutionDays: row.recentExecutionDays,
          blockedCountsAsEvidence: row.blockedCountsAsEvidence,
          unapprovedCountsAsCoverage: row.unapprovedCountsAsCoverage,
        };
  }

  /**
   * Scope filters. `null` = whole project. A release, plan or cycle limits
   * both the entities and the runs whose results count; an environment the runs.
   */
  private async scope(
    projectId: string,
    query: ListCoverageGapsQuery,
  ): Promise<{
    caseIds: Set<string> | null;
    workItemIds: Set<string> | null;
    requirementIds: Set<string> | null;
    runIds: string[] | null;
  }> {
    let caseIds: Set<string> | null = null;
    let workItemIds: Set<string> | null = null;
    let runIds: string[] | null = null;
    const intersect = (ids: string[]) => {
      runIds = runIds === null ? ids : runIds.filter((id) => ids.includes(id));
    };
    if (query.releaseId !== undefined) {
      if ((await this.gaps.release(projectId, query.releaseId)) === null)
        throw new NotFoundError('Release');
      const releaseRuns = await this.gaps.runIds({ projectId, releaseId: query.releaseId });
      intersect(releaseRuns);
      const items = (await this.gaps.workItems(projectId)).filter(
        (row) => row.releaseId === query.releaseId,
      );
      workItemIds = new Set(items.map((row) => row.id));
      caseIds = new Set(await this.gaps.runCaseIds(releaseRuns));
    }
    if (query.testPlanId !== undefined) {
      const plan = await this.gaps.plan(projectId, query.testPlanId);
      if (plan === null) throw new NotFoundError('Test plan');
      intersect(await this.gaps.planRunIds(plan.id));
      const ids = new Set(await this.gaps.planCaseIds(plan));
      caseIds = caseIds === null ? ids : new Set([...caseIds].filter((id) => ids.has(id)));
      workItemIds = null;
    }
    if (query.testCycleId !== undefined) {
      const cycle = await this.gaps.cycle(projectId, query.testCycleId);
      if (cycle === null) throw new NotFoundError('Test cycle');
      intersect(await this.gaps.cycleRunIds({ cycleId: cycle.id }));
      const ids = new Set(await this.gaps.cycleCaseIds(cycle.id));
      caseIds = caseIds === null ? ids : new Set([...caseIds].filter((id) => ids.has(id)));
      workItemIds = null;
    }
    if (query.environmentId !== undefined) {
      const environment = await this.gaps.environment(projectId, query.environmentId);
      if (environment === null) throw new NotFoundError('Environment');
      const named = await this.gaps.runIds({ projectId, environment: environment.name });
      const cycleRuns = await this.gaps.cycleRunIds({ cycle: { environmentId: environment.id } });
      intersect([...new Set([...named, ...cycleRuns])]);
    }
    return { caseIds, workItemIds, requirementIds: null, runIds };
  }

  private toView(
    gap: CoverageEvaluation,
    subject: Subject,
    project: { id: string; key: string; name: string },
    risk: { level: (typeof RISK_LEVELS)[number]; score: number } | undefined,
    caseById: Map<string, { key: string; title: string }>,
    settings: CoverageGapSettings,
    now: Date,
  ): CoverageGapView {
    const values: Record<string, number | string> = {
      linked: gap.linkedCases,
      effective: gap.effectiveCases,
      cases: gap.caseIds.length,
      days: settings.recentExecutionDays,
      last: gap.lastExecutedAt?.toISOString().slice(0, 10) ?? '',
    };
    return {
      id: `${gap.type}:${subject.entityType}:${subject.id}`,
      type: gap.type,
      severity: gap.severity,
      entityType: subject.entityType,
      entity: { id: subject.id, key: subject.key, title: subject.title, status: subject.status },
      project,
      risk: risk === undefined ? null : { level: risk.level, score: risk.score },
      reason: { code: gap.reason, values, message: MESSAGES[gap.reason]?.(values) ?? gap.reason },
      evidence: {
        linkedCases: gap.linkedCases,
        effectiveCases: gap.effectiveCases,
        executedCases: gap.executedCases,
        lastExecutedAt: gap.lastExecutedAt?.toISOString() ?? null,
        lastStatus: gap.lastStatus,
        cases: gap.caseIds.flatMap((id) => {
          const row = caseById.get(id);
          return row === undefined ? [] : [{ id, key: row.key, title: row.title }];
        }),
      },
      detectedAt: now.toISOString(),
    };
  }

  private async requireProject(projectIdInput: string): Promise<string> {
    const projectId = await this.access.authorizeProjectScope(projectIdInput);
    if (projectId === null) throw new NotFoundError('Project');
    return projectId;
  }
}

function evaluateFor(
  subject: Subject,
  level: (typeof RISK_LEVELS)[number] | null,
  cases: CoverageCaseFact[],
  reviewRequired: boolean,
  settings: CoverageGapSettings,
  now: Date,
): CoverageEvaluation[] {
  return evaluateCoverageShared(
    { entityType: subject.entityType, riskLevel: level, cases, reviewRequired, settings },
    now,
  );
}
