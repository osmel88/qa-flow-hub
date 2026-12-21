import { Injectable, OnModuleInit } from '@nestjs/common';
import {
  DEFECT_SEVERITIES,
  DefectSeverity,
  FlakyRules,
  QA_METRICS_LIST_LIMIT,
  QaMetricsProgressRow,
  QaMetricsQuery,
  QaMetricsTrendPoint,
  QaMetricsView,
  ResolvedPeriod,
  bucketStarts,
  defectDensity,
  executionKpis,
  percentage,
  resolveAnalyticsPeriod,
  sampledRates,
  toAnalyticsPeriod,
} from '@qa-flow-hub/shared';
import { NotFoundError } from '../../errors';
import { FlakyService } from '../flaky/flaky.service';
import { ProjectionsService } from '../projections/projections.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { ProjectsRepository } from '../projects/projects.repository';
import { QualitySettingsService } from '../quality-settings/quality-settings.service';
import { CycleProgressSummary, TestCyclesService } from '../test-plans/test-cycles.service';
import { PlanProgressSummary, TestPlansService } from '../test-plans/test-plans.service';
import {
  FlakyTransitions,
  bucketEnd,
  evolution,
  flakyTransitions,
  replayEvolution,
  sameFlakyRules,
} from './qa-metrics-evolution';
import { ProgressRef, QaMetricsRepository, QaScope, ResultBucket } from './qa-metrics.repository';

/**
 * QA metrics dashboard (S7-F7). Execution comes from the analytics formulas,
 * plan and cycle progress from their own services, flaky counts from the
 * S7-F6 service, and the rest from aggregate SQL. Each KPI is documented in
 * docs/stage-7-roadmap.md § S7-F7.
 *
 * With projections on (S8-F6), the two parts that read every result of the
 * project, the flaky evolution and the plan/cycle progress, come from the
 * `qa_metrics` projection (S8-F1 table, dirty marks and worker); anything it
 * cannot answer is computed live.
 */
@Injectable()
export class QaMetricsService implements OnModuleInit {
  constructor(
    private readonly metrics: QaMetricsRepository,
    private readonly projects: ProjectsRepository,
    private readonly access: ProjectAccessService,
    private readonly plans: TestPlansService,
    private readonly cycles: TestCyclesService,
    private readonly flaky: FlakyService,
    private readonly quality: QualitySettingsService,
    private readonly projections: ProjectionsService,
  ) {}

  onModuleInit(): void {
    this.projections.register('qa_metrics', async (projectId) => ({
      value: await this.projection(projectId),
      validUntil: null,
    }));
  }

  async get(projectId: string, query: QaMetricsQuery): Promise<QaMetricsView> {
    const project = await this.projects.findById(projectId);
    if (project === null) {
      throw new NotFoundError('Project');
    }
    await this.access.assertRouteAccess(project.id);
    const quality = await this.quality.inForce(project.id);
    const settings = quality.config.qaMetrics;
    const period = resolveAnalyticsPeriod(query, new Date(), settings.defaultWindowDays);
    const scope = await this.resolveScope(project.id, period, query);
    const filtered =
      scope.testPlanId !== null ||
      scope.testCycleId !== null ||
      scope.releaseId !== null ||
      scope.environment !== null;

    // Two independent transactions in parallel (S8-F6): the result aggregates
    // (and the live evolution with projections off), and the plan/cycle
    // progress with the projected evolution. Each side stays sequential, so a
    // request holds at most two pooled connections.
    const rules = quality.config.flaky;
    const live = !this.projections.enabled;
    const [data, { planRefs, cycleRefs, flakyCounts, planProgress, cycleProgress, projected }] =
      await Promise.all([
        this.metrics.read(async (tx) => ({
          runs: await this.metrics.runCount(tx, scope),
          execution: await this.metrics.execution(tx, scope),
          buckets: await this.metrics.resultBuckets(tx, scope),
          openDefects: await this.metrics.openDefects(tx, scope, filtered),
          raised: await this.metrics.defectsRaised(tx, scope),
          sessions: await this.metrics.sessionGroups(tx, scope),
          findings: await this.metrics.findingGroups(tx, scope),
          evolution: live ? await this.metrics.evolutionSamples(tx, scope, rules.window) : null,
        })),
        this.progress(project.id, scope, rules),
      ]);
    const flakyEvolution =
      projected ??
      evolution(
        period,
        data.evolution ??
          (await this.metrics.read((tx) => this.metrics.evolutionSamples(tx, scope, rules.window))),
        rules,
      );
    const plans = planRefs.flatMap((ref) => {
      const progress = planProgress.get(ref.id);
      return progress === undefined ? [] : [progressRow(ref, progress)];
    });
    const cycles = cycleRefs.flatMap((ref) => {
      const progress = cycleProgress.get(ref.id);
      return progress === undefined ? [] : [progressRow(ref, progress)];
    });

    const execution = executionKpis(data.execution);
    const openBySeverity = zero(DEFECT_SEVERITIES);
    for (const row of data.openDefects) {
      if ((DEFECT_SEVERITIES as readonly string[]).includes(row.severity)) {
        openBySeverity[row.severity as DefectSeverity] += row.count;
      }
    }
    const density = defectDensity(data.raised, execution.executed, settings.minExecutedForDensity);

    const byStatus: Record<string, number> = {};
    let sessions = 0;
    let activeSeconds = 0;
    for (const row of data.sessions) {
      byStatus[row.status] = row.count;
      sessions += row.count;
      activeSeconds += row.seconds;
    }
    const findingsByKind: Record<string, number> = {};
    const findingsBySeverity = zero(DEFECT_SEVERITIES);
    let findings = 0;
    let defectsCreated = 0;
    for (const row of data.findings) {
      findingsByKind[row.kind] = (findingsByKind[row.kind] ?? 0) + row.count;
      if ((DEFECT_SEVERITIES as readonly string[]).includes(row.severity)) {
        findingsBySeverity[row.severity as DefectSeverity] += row.count;
      }
      findings += row.count;
      defectsCreated += row.created;
    }

    return {
      period: toAnalyticsPeriod(period),
      computedAt: new Date().toISOString(),
      projectId: project.id,
      filters: {
        testPlanId: scope.testPlanId,
        testCycleId: scope.testCycleId,
        releaseId: scope.releaseId,
        environmentId: scope.environment?.id ?? null,
      },
      runs: data.runs,
      execution,
      rates: sampledRates(execution, settings.minVerdicts),
      settings: { ...settings, version: quality.version },
      trend: trend(period, data.buckets),
      plans,
      cycles,
      defects: {
        open: Object.values(openBySeverity).reduce((sum, count) => sum + count, 0),
        openBySeverity,
        raisedInPeriod: data.raised,
        density,
        densityInsufficientData: density === null && execution.executed > 0,
      },
      flaky: {
        counts: flakyCounts,
        evolution: flakyEvolution,
      },
      exploratory: {
        sessions,
        byStatus,
        activeSeconds,
        findings,
        findingsByKind,
        findingsBySeverity,
        defectsCreated,
      },
    };
  }

  /**
   * Plan and cycle progress, batched (S8-F6): one transaction per list
   * instead of one full progress (case list, reviews, defects) per item. With
   * projections on, the stored summaries and evolution answer; a plan or cycle
   * the projection lacks is computed live, and so is the evolution when the
   * projection was built with other flaky rules (`projected` is then null).
   */
  private async progress(projectId: string, scope: QaScope, rules: FlakyRules) {
    const planRefs = await this.metrics.plans(scope, QA_METRICS_LIST_LIMIT);
    const cycleRefs = await this.metrics.cycles(scope, QA_METRICS_LIST_LIMIT);
    const flakyCounts = await this.flaky.statusCounts(projectId);
    const stored = this.projections.enabled
      ? (await this.projections.read<QaMetricsProjection>(projectId, 'qa_metrics', 'project')).value
      : null;
    const planProgress = await completed(planRefs, stored?.plans, (ids) =>
      this.plans.progressSummaries(ids),
    );
    const cycleProgress = await completed(cycleRefs, stored?.cycles, (ids) =>
      this.cycles.progressSummaries(ids),
    );
    const projected =
      stored !== null && sameFlakyRules(stored.rules, rules)
        ? replayEvolution(scope.period, stored.flaky)
        : null;
    return { planRefs, cycleRefs, flakyCounts, planProgress, cycleProgress, projected };
  }

  /**
   * Projection builder: the whole-project inputs of the evolution and of the
   * progress of every unarchived plan and cycle, for any period or filter. The
   * project is already authorized (request) or system-owned (worker).
   */
  private async projection(projectId: string): Promise<QaMetricsProjection> {
    const rules = (await this.quality.inForce(projectId)).config.flaky;
    const samples = await this.metrics.read((tx) => this.metrics.flakySamples(tx, projectId));
    const plans = await this.plans.projectProgressSummaries(projectId);
    const cycles = await this.cycles.projectProgressSummaries(projectId);
    return {
      rules,
      flaky: flakyTransitions(samples, rules),
      plans: Object.fromEntries(plans),
      cycles: Object.fromEntries(cycles),
    };
  }

  /** Every filter must name a resource of this project; anything else is a 404. */
  private async resolveScope(
    projectId: string,
    period: ResolvedPeriod,
    query: QaMetricsQuery,
  ): Promise<QaScope> {
    const [plan, cycle, release, environment] = await Promise.all([
      query.testPlanId === undefined ? null : this.metrics.findPlan(projectId, query.testPlanId),
      query.testCycleId === undefined ? null : this.metrics.findCycle(projectId, query.testCycleId),
      query.releaseId === undefined ? null : this.metrics.findRelease(projectId, query.releaseId),
      query.environmentId === undefined
        ? null
        : this.metrics.findEnvironment(projectId, query.environmentId),
    ]);
    if (query.testPlanId !== undefined && plan === null) throw new NotFoundError('Test plan');
    if (query.testCycleId !== undefined && cycle === null) throw new NotFoundError('Test cycle');
    if (query.releaseId !== undefined && release === null) throw new NotFoundError('Release');
    if (query.environmentId !== undefined && environment === null) {
      throw new NotFoundError('Environment');
    }
    return {
      projectId,
      period,
      testPlanId: plan?.id ?? null,
      testCycleId: cycle?.id ?? null,
      releaseId: release?.id ?? null,
      environment,
    };
  }
}

function progressRow(
  ref: ProgressRef,
  progress: {
    counts: { total: number; executed: number; passed: number; failed: number; blocked: number };
    completion: number;
    passRate: number | null;
  },
): QaMetricsProgressRow {
  const { counts } = progress;
  return {
    id: ref.id,
    name: ref.name,
    status: ref.status,
    testPlanId: ref.testPlanId,
    total: counts.total,
    executed: counts.executed,
    passed: counts.passed,
    failed: counts.failed,
    blocked: counts.blocked,
    completion: counts.total === 0 ? null : progress.completion,
    passRate: progress.passRate,
  };
}

/** Stored payload of the `qa_metrics` projection of a project. */
export interface QaMetricsProjection {
  rules: FlakyRules;
  flaky: FlakyTransitions;
  plans: Record<string, PlanProgressSummary>;
  cycles: Record<string, CycleProgressSummary>;
}

/** Stored summaries of `refs`, completed live for those the projection lacks. */
async function completed<T>(
  refs: readonly ProgressRef[],
  stored: Readonly<Record<string, T>> | undefined,
  live: (ids: string[]) => Promise<Map<string, T>>,
): Promise<Map<string, T>> {
  const found = new Map<string, T>();
  const missing: string[] = [];
  for (const ref of refs) {
    if (stored !== undefined && Object.hasOwn(stored, ref.id)) found.set(ref.id, stored[ref.id]!);
    else missing.push(ref.id);
  }
  if (missing.length > 0) {
    for (const [id, summary] of await live(missing)) found.set(id, summary);
  }
  return found;
}

function trend(period: ResolvedPeriod, rows: readonly ResultBucket[]): QaMetricsTrendPoint[] {
  const byBucket = new Map(rows.map((row) => [new Date(row.bucket).getTime(), row]));
  return bucketStarts(period).map((start) => {
    const row = byBucket.get(start.getTime());
    const passed = row?.passed ?? 0;
    const failed = row?.failed ?? 0;
    const blocked = row?.blocked ?? 0;
    return {
      bucketStart: start.toISOString(),
      bucketEnd: bucketEnd(start, period).toISOString(),
      passed,
      failed,
      blocked,
      passRate: percentage(passed, passed + failed + blocked),
    };
  });
}

function zero<K extends string>(keys: readonly K[]): Record<K, number> {
  return Object.fromEntries(keys.map((key) => [key, 0])) as Record<K, number>;
}
