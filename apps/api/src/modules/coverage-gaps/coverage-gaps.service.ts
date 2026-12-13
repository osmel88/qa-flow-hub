import { Injectable, OnModuleInit } from '@nestjs/common';
import { AuditAction } from '@prisma/client';
import {
  AcceptCoverageGapInput,
  COVERAGE_GAP_ACCEPTANCE_MAX_DAYS,
  COVERAGE_GAP_SEVERITIES,
  COVERAGE_GAP_TYPES,
  CoverageCaseFact,
  CoverageGapAcceptanceView,
  CoverageGapEntityType,
  CoverageGapListView,
  CoverageGapSettings,
  CoverageGapSettingsInput,
  CoverageGapSettingsView,
  CoverageGapView,
  CoverageEvaluation,
  COVERAGE_GAP_SEVERITY,
  CoverageGapEventKind,
  DEFAULT_COVERAGE_GAP_SETTINGS,
  GapState,
  ListCoverageGapsQuery,
  ProjectionSource,
  RISK_LEVELS,
  evaluateCoverage as evaluateCoverageShared,
  gapSubjectKey,
  isApprovedVersion,
  listCoverageGapsQuerySchema,
  parseGapId,
} from '@qa-flow-hub/shared';
import { PrismaService } from '../../database/prisma.service';
import { ConflictError, NotFoundError, ValidationError } from '../../errors';
import { AuditService } from '../audit/audit.service';
import { ProjectAccessService } from '../projects/project-access.service';
import {
  earliestOf,
  filtersOf,
  scopeKeyOf,
  windowBoundary,
} from '../projections/projection-freshness';
import { ProjectionsService } from '../projections/projections.service';
import { RiskService } from '../risk/risk.service';
import { TestCaseReviewPolicyService } from '../test-design/test-case-review-policy.service';
import { CoverageGapsRepository } from './coverage-gaps.repository';

type Latest = CoverageCaseFact['latest'];
type AcceptanceRow = Awaited<ReturnType<CoverageGapsRepository['acceptances']>>[number];
const DAY_MS = 86_400_000;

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

/** The filters that change which runs count as evidence: one projection each. */
interface GapScope {
  releaseId?: string | undefined;
  testPlanId?: string | undefined;
  testCycleId?: string | undefined;
  environmentId?: string | undefined;
}

/** Every gap of one scope before acceptances and output filters. */
interface ScopeGaps {
  gaps: CoverageGapView[];
  settings: CoverageGapSettings;
  reviewRequired: boolean;
}

/** What the gap history (S8-F2) records of a gap. */
export function gapStateOf(gap: CoverageGapView): GapState {
  return {
    subjectKey: gapSubjectKey(gap.type, gap.entityType, gap.entity.id),
    gapId: gap.id,
    type: gap.type,
    severity: gap.severity,
    reason: gap.reason.code,
    entityType: gap.entityType,
    entityId: gap.entity.id,
    entityKey: gap.entity.key,
    entityTitle: gap.entity.title,
    riskLevel: gap.risk?.level ?? null,
  };
}

/** A coverage_gap_events row for `gap`. */
export function gapEventRow(
  projectId: string,
  event: CoverageGapEventKind,
  gap: GapState,
  occurredAt: Date,
  extra: {
    previous?: GapState;
    acceptanceId?: string | null;
    actorId?: string | null;
  } = {},
) {
  return {
    projectId,
    event,
    subjectKey: gap.subjectKey,
    gapId: gap.gapId,
    entityType: gap.entityType,
    entityId: gap.entityId,
    entityKey: gap.entityKey,
    entityTitle: gap.entityTitle,
    type: gap.type,
    severity: gap.severity,
    reason: gap.reason,
    riskLevel: gap.riskLevel,
    previousType: extra.previous?.type ?? null,
    previousSeverity: extra.previous?.severity ?? null,
    previousReason: extra.previous?.reason ?? null,
    acceptanceId: extra.acceptanceId ?? null,
    actorId: extra.actorId ?? null,
    occurredAt,
  };
}
export type GapEventRow = ReturnType<typeof gapEventRow>;

/**
 * Coverage gaps of a project (S7-F11). Rules live in `evaluateCoverage()`
 * (shared). With projections on (S8-F1) the gaps of each evidence scope are
 * stored and served until a write or the execution window changes them;
 * acceptances and the output filters are always applied on read.
 */
@Injectable()
export class CoverageGapsService implements OnModuleInit {
  constructor(
    private readonly gaps: CoverageGapsRepository,
    private readonly access: ProjectAccessService,
    private readonly risk: RiskService,
    private readonly reviewPolicy: TestCaseReviewPolicyService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly projections: ProjectionsService,
  ) {}

  onModuleInit(): void {
    this.projections.register('coverage_gaps', (projectId, scopeKey, now) =>
      this.scopeGaps(projectId, filtersOf(scopeKey), now),
    );
  }

  async list(
    projectIdInput: string,
    query: ListCoverageGapsQuery,
    now = new Date(),
  ): Promise<CoverageGapListView> {
    const projectId = await this.requireProject(projectIdInput);
    const {
      gaps: filtered,
      settings,
      reviewRequired,
      computedAt,
      source,
    } = await this.compute(projectId, query, now);
    const byType = Object.fromEntries(
      COVERAGE_GAP_TYPES.map((type) => [type, 0]),
    ) as CoverageGapListView['summary']['byType'];
    const bySeverity = Object.fromEntries(
      COVERAGE_GAP_SEVERITIES.map((s) => [s, 0]),
    ) as CoverageGapListView['summary']['bySeverity'];
    let accepted = 0;
    for (const gap of filtered) {
      byType[gap.type] += 1;
      bySeverity[gap.severity] += 1;
      if (gap.acceptance?.status === 'active') accepted += 1;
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
      summary: { total: filtered.length, byType, bySeverity, accepted },
      settings: { ...settings, reviewRequired },
      computedAt: computedAt.toISOString(),
      source,
    };
  }

  /**
   * Every gap of a release scope, for Release Readiness: the same rules,
   * settings and acceptances as the list, so both can never diverge.
   */
  async forRelease(projectIdInput: string, releaseId: string, now = new Date()) {
    const projectId = await this.requireProject(projectIdInput);
    const query = listCoverageGapsQuerySchema.parse({ releaseId });
    return (await this.compute(projectId, query, now)).gaps;
  }

  /**
   * Every gap of the whole project with acceptances applied, for the history
   * worker (S8-F2), plus the first instant a time window can change them.
   * The caller has already resolved the project in its tenant.
   */
  async projectGaps(
    projectId: string,
    now = new Date(),
  ): Promise<{ gaps: CoverageGapView[]; validUntil: Date | null }> {
    const { gaps, validUntil } = await this.compute(
      projectId,
      listCoverageGapsQuerySchema.parse({}),
      now,
    );
    return { gaps, validUntil };
  }

  /** The settings in force (defaults when never set), for snapshots and history. */
  settingsInForce(projectId: string): Promise<CoverageGapSettings> {
    return this.settingsOf(projectId);
  }

  private async compute(
    projectId: string,
    query: ListCoverageGapsQuery,
    now: Date,
  ): Promise<ScopeGaps & { computedAt: Date; source: ProjectionSource; validUntil: Date | null }> {
    const scope: GapScope = {
      releaseId: query.releaseId,
      testPlanId: query.testPlanId,
      testCycleId: query.testCycleId,
      environmentId: query.environmentId,
    };
    const read = await this.projections.read<ScopeGaps>(
      projectId,
      'coverage_gaps',
      scopeKeyOf({ ...scope }),
      now,
    );
    const { settings, reviewRequired } = read.value;
    const acceptances = await this.acceptanceViews(projectId, now);
    const minRisk = query.riskLevel === undefined ? 0 : RISK_LEVELS.indexOf(query.riskLevel);
    const gaps = read.value.gaps
      .filter(
        (gap) =>
          (query.entityType === undefined || gap.entityType === query.entityType) &&
          (query.requirementId === undefined ||
            (gap.entityType === 'requirement' && gap.entity.id === query.requirementId)) &&
          (query.workItemId === undefined ||
            (gap.entityType === 'work_item' && gap.entity.id === query.workItemId)) &&
          (query.status === undefined || gap.entity.status === query.status) &&
          (minRisk === 0 ||
            (gap.risk !== null && RISK_LEVELS.indexOf(gap.risk.level) >= minRisk)) &&
          (query.type === undefined || gap.type === query.type) &&
          (query.severity === undefined || gap.severity === query.severity),
      )
      .map((gap) => ({ ...gap, acceptance: acceptances.get(gap.id) ?? null }))
      .filter(
        (gap) =>
          query.acceptance === undefined ||
          (gap.acceptance?.status === 'active') === (query.acceptance === 'accepted'),
      );
    return {
      gaps,
      settings,
      reviewRequired,
      computedAt: read.computedAt,
      source: read.source,
      validUntil: read.validUntil,
    };
  }

  /**
   * The live computation of one evidence scope: every gap, sorted, without
   * acceptances, plus the first instant the execution window (or a risk
   * window) can change it.
   */
  private async scopeGaps(
    projectId: string,
    query: GapScope,
    now: Date,
  ): Promise<{ value: ScopeGaps; validUntil: Date | null }> {
    const project = await this.gaps.project(projectId);
    if (project === null) throw new NotFoundError('Project');
    const settings = await this.settingsOf(projectId);
    const { reviewRequired } = await this.reviewPolicy.policy(projectId);
    const scope = await this.scope(projectId, query);

    const requirements = await this.gaps.requirements(projectId);
    const [workItems, cases, reqLinks, wiReqLinks, wiCaseLinks, results, riskRead] =
      await Promise.all([
        this.gaps.workItems(projectId),
        this.gaps.testCases(projectId),
        this.gaps.requirementCaseLinks(requirements.map((row) => row.id)),
        this.gaps.requirementWorkItemLinks(projectId),
        this.gaps.workItemCaseLinks(projectId),
        this.gaps.results(projectId, scope.runIds),
        this.risk.evaluateWithValidity(projectId, now),
      ]);
    const riskView = riskRead.risk;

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
      if (subject.entityType === 'requirement' && scope.allRequirements) return true;
      if (subject.entityType === 'work_item' && scope.workItemIds?.has(subject.id)) return true;
      if (subject.entityType === 'test_case') return scope.caseIds?.has(subject.id) ?? false;
      return (
        subject.caseIds.some((id) => scope.caseIds?.has(id) ?? false) ||
        (subject.entityType === 'requirement' && (scope.requirementIds?.has(subject.id) ?? false))
      );
    };

    const all: CoverageGapView[] = [];
    for (const subject of subjects) {
      if (!inScope(subject)) continue;
      const view = riskView.byKey.get(`${subject.entityType}:${subject.id}`);
      const level = view?.level ?? null;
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
        all.push(this.toView(gap, subject, project, view, caseById, settings, undefined, now));
      }
    }

    const order = (gap: CoverageGapView) => COVERAGE_GAP_SEVERITIES.indexOf(gap.severity);
    all.sort(
      (a, b) =>
        order(b) - order(a) ||
        a.entity.key.localeCompare(b.entity.key) ||
        a.type.localeCompare(b.type),
    );
    const validUntil = earliestOf(
      riskRead.validUntil,
      windowBoundary(
        [...latest.values()].map((row) => row?.executedAt),
        settings.recentExecutionDays * DAY_MS,
        now,
      ),
    );
    return { value: { gaps: all, settings, reviewRequired }, validUntil };
  }

  /**
   * Accepts a gap that exists now. The gap stays in every list; only
   * {@link acceptanceDegrades} gaps leave their readiness blocker/warning.
   */
  async accept(
    projectIdInput: string,
    input: AcceptCoverageGapInput,
    userId: string,
    now = new Date(),
  ): Promise<CoverageGapAcceptanceView> {
    const projectId = await this.requireProject(projectIdInput);
    const parsed = parseGapId(input.gapId);
    if (parsed === null) throw new ValidationError('Unknown coverage gap id');
    const expiresAt = input.expiresAt == null ? null : new Date(input.expiresAt);
    if (expiresAt !== null) {
      if (expiresAt.getTime() <= now.getTime())
        throw new ValidationError('expiresAt must be in the future');
      if (expiresAt.getTime() > now.getTime() + COVERAGE_GAP_ACCEPTANCE_MAX_DAYS * DAY_MS)
        throw new ValidationError(
          `expiresAt must be at most ${COVERAGE_GAP_ACCEPTANCE_MAX_DAYS} days away`,
        );
    }
    const query = listCoverageGapsQuerySchema.parse({ entityType: parsed.entityType });
    const { gaps } = await this.compute(projectId, query, now);
    const gap = gaps.find((row) => row.id === input.gapId);
    if (gap === undefined) throw new NotFoundError('Coverage gap');
    if (gap.acceptance?.status === 'active') {
      throw new ConflictError('Coverage gap is already accepted', {
        acceptanceId: gap.acceptance.id,
      });
    }
    const row = await this.prisma.runInTransaction(async (tx) => {
      if (gap.acceptance !== null) {
        await this.gaps.revokeAcceptance(gap.acceptance.id, userId, now, tx);
      }
      const created = await this.gaps.createAcceptance(
        {
          projectId,
          gapId: gap.id,
          gapType: gap.type,
          entityType: gap.entityType,
          entityId: gap.entity.id,
          justification: input.justification,
          acceptedById: userId,
          expiresAt,
        },
        tx,
      );
      const state = gapStateOf(gap);
      if (gap.acceptance !== null) {
        await this.gaps.addEvents(
          [
            gapEventRow(projectId, 'expired', state, new Date(gap.acceptance.expiresAt ?? now), {
              acceptanceId: gap.acceptance.id,
            }),
          ],
          tx,
        );
      }
      await this.gaps.addEvents(
        [
          gapEventRow(projectId, 'accepted', state, now, {
            acceptanceId: created.id,
            actorId: userId,
          }),
        ],
        tx,
      );
      await this.audit.record(
        {
          action: AuditAction.create,
          entityType: 'CoverageGapAcceptance',
          entityId: created.id,
          summary: `Accepted coverage gap ${gap.type} on ${gap.entity.key}`,
          changes: {
            after: {
              gapId: gap.id,
              severity: gap.severity,
              reason: gap.reason.code,
              justification: input.justification,
              expiresAt: expiresAt?.toISOString() ?? null,
            },
          },
        },
        tx,
      );
      return created;
    });
    return (await this.views([row], now))[0] as CoverageGapAcceptanceView;
  }

  async revoke(
    projectIdInput: string,
    acceptanceId: string,
    userId: string,
    now = new Date(),
  ): Promise<CoverageGapAcceptanceView> {
    const projectId = await this.requireProject(projectIdInput);
    const current = await this.gaps.acceptance(projectId, acceptanceId);
    if (current === null) throw new NotFoundError('Coverage gap acceptance');
    if (current.revokedAt !== null) throw new ConflictError('Acceptance is already revoked');
    const state = await this.stateOfGap(projectId, current, now);
    await this.prisma.runInTransaction(async (tx) => {
      await this.gaps.revokeAcceptance(current.id, userId, now, tx);
      await this.gaps.addEvents(
        [
          gapEventRow(projectId, 'revoked', state, now, {
            acceptanceId: current.id,
            actorId: userId,
          }),
        ],
        tx,
      );
      await this.audit.record(
        {
          action: AuditAction.revoke,
          entityType: 'CoverageGapAcceptance',
          entityId: current.id,
          summary: `Revoked acceptance of coverage gap ${current.gapType}`,
          changes: { before: { gapId: current.gapId, justification: current.justification } },
        },
        tx,
      );
    });
    const row = await this.gaps.acceptance(projectId, acceptanceId);
    return (await this.views(row === null ? [] : [row], now))[0] as CoverageGapAcceptanceView;
  }

  /**
   * The gap an acceptance is about, for its history event: the gap as it is
   * now, else as the history last recorded it, else what the acceptance row knows.
   */
  async stateOfGap(
    projectId: string,
    acceptance: { gapId: string; gapType: string; entityType: string; entityId: string },
    now: Date,
    current?: readonly CoverageGapView[],
  ): Promise<GapState> {
    const gaps =
      current ??
      (
        await this.compute(
          projectId,
          listCoverageGapsQuerySchema.parse({ entityType: acceptance.entityType }),
          now,
        )
      ).gaps;
    const live = gaps.find((gap) => gap.id === acceptance.gapId);
    if (live !== undefined) return gapStateOf(live);
    const last = await this.gaps.latestEvent(projectId, acceptance.gapId);
    const type = acceptance.gapType as CoverageGapView['type'];
    const entityType = acceptance.entityType as CoverageGapEntityType;
    return {
      subjectKey: gapSubjectKey(type, entityType, acceptance.entityId),
      gapId: acceptance.gapId,
      type,
      severity: (last?.severity as GapState['severity'] | undefined) ?? COVERAGE_GAP_SEVERITY[type],
      reason: last?.reason ?? 'unknown',
      entityType,
      entityId: acceptance.entityId,
      entityKey: last?.entityKey ?? acceptance.entityId,
      entityTitle: last?.entityTitle ?? '',
      riskLevel: (last?.riskLevel as GapState['riskLevel'] | undefined) ?? null,
    };
  }

  /** Every acceptance of the project (revoked and expired included), newest first. */
  async acceptanceHistory(
    projectIdInput: string,
    gapId: string | undefined,
    now = new Date(),
  ): Promise<CoverageGapAcceptanceView[]> {
    const projectId = await this.requireProject(projectIdInput);
    return this.views(await this.gaps.acceptanceHistory(projectId, gapId), now);
  }

  private async acceptanceViews(
    projectId: string,
    now: Date,
  ): Promise<Map<string, CoverageGapAcceptanceView>> {
    const views = await this.views(await this.gaps.acceptances(projectId), now);
    const map = new Map<string, CoverageGapAcceptanceView>();
    for (const view of views) if (!map.has(view.gapId)) map.set(view.gapId, view);
    return map;
  }

  private async views(rows: AcceptanceRow[], now: Date): Promise<CoverageGapAcceptanceView[]> {
    const ids = [...new Set(rows.flatMap((row) => [row.acceptedById, row.revokedById]))].filter(
      (id): id is string => id !== null,
    );
    const users = new Map(
      (ids.length === 0 ? [] : await this.gaps.users(ids)).map((u) => [u.id, u.fullName]),
    );
    const user = (id: string | null) =>
      id === null ? null : { id, name: users.get(id) ?? 'Unknown user' };
    return rows.map((row) => ({
      id: row.id,
      gapId: row.gapId,
      gapType: row.gapType as CoverageGapAcceptanceView['gapType'],
      entityType: row.entityType as CoverageGapAcceptanceView['entityType'],
      entityId: row.entityId,
      justification: row.justification,
      acceptedBy: user(row.acceptedById),
      acceptedAt: row.acceptedAt.toISOString(),
      expiresAt: row.expiresAt?.toISOString() ?? null,
      revokedAt: row.revokedAt?.toISOString() ?? null,
      revokedBy: user(row.revokedById),
      status:
        row.revokedAt !== null
          ? 'revoked'
          : row.expiresAt !== null && row.expiresAt.getTime() <= now.getTime()
            ? 'expired'
            : 'active',
    }));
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
    query: GapScope,
  ): Promise<{
    caseIds: Set<string> | null;
    workItemIds: Set<string> | null;
    requirementIds: Set<string> | null;
    /** Release scope: every live requirement, as in the release traceability. */
    allRequirements: boolean;
    runIds: string[] | null;
  }> {
    let allRequirements = false;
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
      allRequirements = true;
    }
    if (query.testPlanId !== undefined) {
      const plan = await this.gaps.plan(projectId, query.testPlanId);
      if (plan === null) throw new NotFoundError('Test plan');
      intersect(await this.gaps.planRunIds(plan.id));
      const ids = new Set(await this.gaps.planCaseIds(plan));
      caseIds = caseIds === null ? ids : new Set([...caseIds].filter((id) => ids.has(id)));
      workItemIds = null;
      allRequirements = false;
    }
    if (query.testCycleId !== undefined) {
      const cycle = await this.gaps.cycle(projectId, query.testCycleId);
      if (cycle === null) throw new NotFoundError('Test cycle');
      intersect(await this.gaps.cycleRunIds({ cycleId: cycle.id }));
      const ids = new Set(await this.gaps.cycleCaseIds(cycle.id));
      caseIds = caseIds === null ? ids : new Set([...caseIds].filter((id) => ids.has(id)));
      workItemIds = null;
      allRequirements = false;
    }
    if (query.environmentId !== undefined) {
      const environment = await this.gaps.environment(projectId, query.environmentId);
      if (environment === null) throw new NotFoundError('Environment');
      // Stable ids only: the run's own environment or its cycle's. Legacy runs
      // whose free text matched no single environment are not attributed.
      const own = await this.gaps.runIds({ projectId, environmentId: environment.id });
      const cycleRuns = await this.gaps.cycleRunIds({ cycle: { environmentId: environment.id } });
      intersect([...new Set([...own, ...cycleRuns])]);
    }
    return { caseIds, workItemIds, requirementIds: null, allRequirements, runIds };
  }

  private toView(
    gap: CoverageEvaluation,
    subject: Subject,
    project: { id: string; key: string; name: string },
    risk: { level: (typeof RISK_LEVELS)[number]; score: number; priority: string } | undefined,
    caseById: Map<string, { key: string; title: string }>,
    settings: CoverageGapSettings,
    acceptance: CoverageGapAcceptanceView | undefined,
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
      risk:
        risk === undefined
          ? null
          : { level: risk.level, score: risk.score, priority: risk.priority },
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
      acceptance: acceptance ?? null,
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
