import { Injectable } from '@nestjs/common';
import {
  DEFECT_SEVERITIES,
  DefectSeverity,
  FLAKY_STATUSES,
  FlakyRules,
  FlakyStatus,
  QA_METRICS_LIST_LIMIT,
  QaMetricsFlakyPoint,
  QaMetricsProgressRow,
  QaMetricsQuery,
  QaMetricsTrendPoint,
  QaMetricsView,
  ResolvedPeriod,
  analyzeFlakiness,
  bucketStarts,
  defectDensity,
  executionKpis,
  nextBucket,
  percentage,
  resolveAnalyticsPeriod,
  sampledRates,
  toAnalyticsPeriod,
} from '@qa-flow-hub/shared';
import { NotFoundError } from '../../errors';
import { FlakyService } from '../flaky/flaky.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { ProjectsRepository } from '../projects/projects.repository';
import { QualitySettingsService } from '../quality-settings/quality-settings.service';
import { TestCyclesService } from '../test-plans/test-cycles.service';
import { TestPlansService } from '../test-plans/test-plans.service';
import {
  EvolutionSample,
  ProgressRef,
  QaMetricsRepository,
  QaScope,
  ResultBucket,
} from './qa-metrics.repository';

/**
 * QA metrics dashboard (S7-F7). Nothing is stored: execution comes from the
 * analytics formulas, plan and cycle progress from their own services, flaky
 * counts from the S7-F6 service, and the rest from aggregate SQL. Each KPI is
 * documented in docs/stage-7-roadmap.md § S7-F7.
 */
@Injectable()
export class QaMetricsService {
  constructor(
    private readonly metrics: QaMetricsRepository,
    private readonly projects: ProjectsRepository,
    private readonly access: ProjectAccessService,
    private readonly plans: TestPlansService,
    private readonly cycles: TestCyclesService,
    private readonly flaky: FlakyService,
    private readonly quality: QualitySettingsService,
  ) {}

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
    // and evolution, and the plan/cycle progress. Each side stays sequential,
    // so a request holds at most two pooled connections.
    const [data, { planRefs, cycleRefs, flakyCounts, planProgress, cycleProgress }] =
      await Promise.all([
        this.metrics.read(async (tx) => ({
          runs: await this.metrics.runCount(tx, scope),
          execution: await this.metrics.execution(tx, scope),
          buckets: await this.metrics.resultBuckets(tx, scope),
          openDefects: await this.metrics.openDefects(tx, scope, filtered),
          raised: await this.metrics.defectsRaised(tx, scope),
          sessions: await this.metrics.sessionGroups(tx, scope),
          findings: await this.metrics.findingGroups(tx, scope),
          evolution: await this.metrics.evolutionSamples(tx, scope, quality.config.flaky.window),
        })),
        this.progress(project.id, scope),
      ]);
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
        evolution: evolution(period, data.evolution, quality.config.flaky),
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
   * instead of one full progress (case list, reviews, defects) per item.
   */
  private async progress(projectId: string, scope: QaScope) {
    const planRefs = await this.metrics.plans(scope, QA_METRICS_LIST_LIMIT);
    const cycleRefs = await this.metrics.cycles(scope, QA_METRICS_LIST_LIMIT);
    const flakyCounts = await this.flaky.statusCounts(projectId);
    const planProgress = await this.plans.progressSummaries(planRefs.map((ref) => ref.id));
    const cycleProgress = await this.cycles.progressSummaries(cycleRefs.map((ref) => ref.id));
    return { planRefs, cycleRefs, flakyCounts, planProgress, cycleProgress };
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

function bucketEnd(start: Date, period: ResolvedPeriod): Date {
  return new Date(Math.min(nextBucket(start, period.bucket).getTime(), period.to.getTime()));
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

/** Detected status of every case at the end of each bucket (no manual marks). */
function evolution(
  period: ResolvedPeriod,
  samples: readonly EvolutionSample[],
  rules: FlakyRules,
): QaMetricsFlakyPoint[] {
  // Samples arrive in executedAt order, so each case's list is sorted and the
  // samples before a bucket end are a prefix of it (S8-F6: no per-bucket filter).
  const byCase = new Map<string, EvolutionSample[]>();
  for (const sample of samples) {
    const list = byCase.get(sample.testCaseId);
    if (list === undefined) byCase.set(sample.testCaseId, [sample]);
    else list.push(sample);
  }
  // A case without new samples in a bucket keeps the status it had.
  const cases = [...byCase.values()];
  const prefix = cases.map(() => 0);
  const status: Array<FlakyStatus | null> = cases.map(() => null);
  return bucketStarts(period).map((start) => {
    const end = bucketEnd(start, period);
    const endMs = end.getTime();
    const counts: Record<FlakyStatus, number> = zero(FLAKY_STATUSES);
    cases.forEach((caseSamples, index) => {
      const previous = prefix[index]!;
      let length = previous;
      while (length < caseSamples.length && caseSamples[length]!.executedAt.getTime() < endMs) {
        length += 1;
      }
      prefix[index] = length;
      if (length > previous) {
        // analyzeFlakiness only reads the newest `window` samples.
        const from = Math.max(0, length - rules.window);
        status[index] = analyzeFlakiness(caseSamples.slice(from, length), rules).status;
      }
      const current = status[index];
      if (current !== null && current !== undefined) counts[current] += 1;
    });
    return {
      bucketStart: start.toISOString(),
      bucketEnd: end.toISOString(),
      flaky: counts.flaky,
      suspect: counts.suspect,
      failing: counts.failing,
    };
  });
}

function zero<K extends string>(keys: readonly K[]): Record<K, number> {
  return Object.fromEntries(keys.map((key) => [key, 0])) as Record<K, number>;
}
