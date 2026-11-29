import { Injectable } from '@nestjs/common';
import { AuditAction } from '@prisma/client';
import {
  ListRiskQuery,
  Paginated,
  RISK_DEFECT_HISTORY_DAYS,
  RISK_ENTITY_TYPES,
  RISK_LEVELS,
  ReadinessFacts,
  ReadinessLink,
  RiskEntityRef,
  RiskEntityType,
  RiskLevel,
  RiskSummaryView,
  RiskView,
  ScopeRiskCase,
  ScopeRiskView,
  UpdateRiskAssessmentInput,
  buildPaginationMeta,
  computeRisk,
  isHighRisk,
} from '@qa-flow-hub/shared';
import { PrismaService } from '../../database/prisma.service';
import { NotFoundError } from '../../errors';
import { AuditService } from '../audit/audit.service';
import { FlakyService } from '../flaky/flaky.service';
import { ProjectAccessService } from '../projects/project-access.service';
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

/** Risk views of one project, evaluated together because they share the case facts. */
export interface ProjectRisk {
  views: RiskView[];
  byKey: Map<string, RiskView>;
  cases: Map<string, CaseFacts>;
}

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
export class RiskService {
  constructor(
    private readonly risk: RiskRepository,
    private readonly access: ProjectAccessService,
    private readonly flaky: FlakyService,
    private readonly plans: TestPlansService,
    private readonly cycles: TestCyclesService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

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
    return this.scopeRisk({ type: 'test_plan', ...progress.plan }, progress.cases);
  }

  async cycleRisk(id: string): Promise<ScopeRiskView> {
    const progress = await this.cycles.progress(id);
    return this.scopeRisk({ type: 'test_cycle', ...progress.cycle }, progress.cases);
  }

  /**
   * Risk facts of a release for the readiness report: critical items are
   * blockers and high items warnings (`decideReadiness()`).
   */
  async releaseFacts(
    projectId: string,
    releaseId: string,
    requirements: Array<{ requirementId: string; cases: Array<{ status: string }> }>,
    cases: Array<{ testCaseId: string; status: string }>,
  ): Promise<{
    facts: ReadinessFacts['risk'];
    metrics: { high: number; critical: number; uncovered: number; notExecuted: number };
  }> {
    const { byKey } = await this.evaluate(projectId);
    const workItemIds = await this.risk.releaseWorkItemIds(projectId, releaseId);
    const items: Array<{ view: RiskView; uncovered: boolean; notExecuted: boolean }> = [];
    for (const row of requirements) {
      const view = byKey.get(viewKey('requirement', row.requirementId));
      if (view === undefined) continue;
      items.push({
        view,
        uncovered: row.cases.length === 0,
        notExecuted: row.cases.length > 0 && row.cases.every((c) => c.status === 'untested'),
      });
    }
    for (const id of workItemIds) {
      const view = byKey.get(viewKey('work_item', id));
      if (view === undefined) continue;
      items.push({ view, uncovered: view.linkedCases === 0, notExecuted: false });
    }
    for (const row of cases) {
      const view = byKey.get(viewKey('test_case', row.testCaseId));
      if (view === undefined) continue;
      items.push({ view, uncovered: false, notExecuted: row.status === 'untested' });
    }
    const pick = (level: RiskLevel, flag: 'uncovered' | 'notExecuted') =>
      items
        .filter((item) => item.view.level === level && item[flag])
        .map((i) => readinessLink(i.view));
    const facts = {
      criticalUncovered: pick('critical', 'uncovered'),
      criticalNotExecuted: pick('critical', 'notExecuted'),
      highUncovered: pick('high', 'uncovered'),
      highNotExecuted: pick('high', 'notExecuted'),
    };
    return {
      facts,
      metrics: {
        high: items.filter((item) => item.view.level === 'high').length,
        critical: items.filter((item) => item.view.level === 'critical').length,
        uncovered: facts.criticalUncovered.length + facts.highUncovered.length,
        notExecuted: facts.criticalNotExecuted.length + facts.highNotExecuted.length,
      },
    };
  }

  /** Every risk view of a project; the project must already be authorized. */
  async evaluate(projectId: string, now: Date = new Date()): Promise<ProjectRisk> {
    const [requirements, workItems, testCases] = (await Promise.all(
      RISK_ENTITY_TYPES.map((type) => this.risk.entities(type, { projectId })),
    )) as [RiskEntityRow[], RiskEntityRow[], RiskEntityRow[]];
    const caseIds = testCases.map((c) => c.id);
    const liveCases = new Set(caseIds);
    const [reqLinks, wiLinks, defects, results, flakyViews, assessments] = await Promise.all([
      this.risk.requirementCaseLinks(requirements.map((r) => r.id)),
      this.risk.requirementWorkItemLinks(projectId),
      this.risk.defects(projectId),
      this.risk.executedResults(projectId),
      this.flaky.views(projectId, caseIds),
      this.risk.assessments(projectId),
    ]);

    const historyFrom = now.getTime() - RISK_DEFECT_HISTORY_DAYS * DAY_MS;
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
    const casesOfWorkItem = new Map<string, Set<string>>();
    for (const link of wiLinks) {
      const set = casesOfWorkItem.get(link.workItemId) ?? new Set<string>();
      for (const id of casesOfRequirement.get(link.requirementId) ?? []) set.add(id);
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
          changedAt: row.updatedAt,
        },
        now,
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
      });
    };
    for (const row of requirements) build('requirement', row, casesOfRequirement.get(row.id) ?? []);
    for (const row of workItems) build('work_item', row, casesOfWorkItem.get(row.id) ?? []);
    for (const row of testCases) build('test_case', row, [row.id]);

    return {
      views,
      byKey: new Map(views.map((view) => [viewKey(view.entity.type, view.entity.id), view])),
      cases,
    };
  }

  private async scopeRisk(
    scope: ScopeRiskView['scope'] & { projectId?: string },
    progressCases: Array<{ testCaseId: string; key: string; title: string; status: string }>,
  ): Promise<ScopeRiskView> {
    const projectId = await this.projectOfCases(progressCases.map((c) => c.testCaseId));
    const risk = projectId === null ? null : await this.evaluate(projectId);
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
      uncoveredHighRiskRequirements:
        risk === null
          ? []
          : risk.views
              .filter(
                (view) =>
                  view.entity.type === 'requirement' &&
                  view.linkedCases === 0 &&
                  isHighRisk(view.level),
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
