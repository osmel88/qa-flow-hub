import { z } from 'zod';
import { CRITICAL_DEFECT_SEVERITIES } from '../analytics/analytics.contracts.js';
import type { DefectSeverity } from '../defects/defect.contracts.js';
import {
  HISTORY_MAX_RANGE_DAYS,
  type HistoryRange,
  type ProjectQualityMetrics,
  type TrendGranularity,
  rangeBuckets,
} from '../history/history.contracts.js';
import {
  READINESS_DECISIONS,
  type ReadinessDecision,
} from '../releases/release-readiness.contracts.js';

/**
 * Organization analytics (S8-F4): a portfolio of the projects the caller may
 * analyse, read from the S8-F2 quality points and readiness snapshots plus a
 * few grouped live counts. Pure rules live here so the API, the CSV and the
 * Web explain the same status the same way.
 */

// ---------------------------------------------------------------------------
// Query
// ---------------------------------------------------------------------------

export const PORTFOLIO_HEALTH_STATUSES = [
  'critical',
  'needs_attention',
  'insufficient_data',
  'healthy',
] as const;
export type PortfolioHealthStatus = (typeof PORTFOLIO_HEALTH_STATUSES)[number];

/** Readiness of a project's current release, including the two "no decision" states. */
export const PORTFOLIO_READINESS_STATES = [
  ...READINESS_DECISIONS,
  'not_captured',
  'no_release',
] as const;
export type PortfolioReadinessState = (typeof PORTFOLIO_READINESS_STATES)[number];

export const PORTFOLIO_RELEASE_STATUSES = ['planned', 'in_progress', 'released'] as const;
export type PortfolioReleaseStatus = (typeof PORTFOLIO_RELEASE_STATUSES)[number];

const DAY_MS = 86_400_000;
const isoDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a YYYY-MM-DD date')
  .refine(
    (value) =>
      !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
      new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value,
    'Invalid date',
  );

export const portfolioQuerySchema = z
  .object({
    from: isoDay.optional(),
    to: isoDay.optional(),
    projectId: z.string().min(1).max(64).optional(),
    readiness: z.enum(PORTFOLIO_READINESS_STATES).optional(),
    health: z.enum(PORTFOLIO_HEALTH_STATUSES).optional(),
    releaseStatus: z.enum(PORTFOLIO_RELEASE_STATUSES).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.from === undefined || value.to === undefined) return;
    const span = (Date.parse(value.to) - Date.parse(value.from)) / DAY_MS + 1;
    if (span < 1) ctx.addIssue({ code: 'custom', path: ['from'], message: '`from` is after `to`' });
    else if (span > HISTORY_MAX_RANGE_DAYS)
      ctx.addIssue({
        code: 'custom',
        path: ['from'],
        message: `At most ${HISTORY_MAX_RANGE_DAYS} days`,
      });
  });
export type PortfolioQuery = z.infer<typeof portfolioQuerySchema>;

/** Ranges up to this many days are shown per day; longer ones per week. */
export const PORTFOLIO_DAILY_MAX_DAYS = 62;
/** Releases listed in the portfolio (open first, then the most recently published). */
export const PORTFOLIO_RELEASE_LIMIT = 100;

export function portfolioGranularity(range: HistoryRange): TrendGranularity {
  const days = (Date.parse(range.to) - Date.parse(range.from)) / DAY_MS + 1;
  return days > PORTFOLIO_DAILY_MAX_DAYS ? 'week' : 'day';
}

// ---------------------------------------------------------------------------
// Values that may be missing for a reason
// ---------------------------------------------------------------------------

export const PORTFOLIO_UNAVAILABLE_REASONS = [
  /** The history worker has not processed the project yet (S8-F2). */
  'not_tracked_yet',
  /** The project has no open or published release. */
  'no_release',
  /** The current release has no readiness snapshot. */
  'not_captured',
] as const;
export type PortfolioUnavailableReason = (typeof PORTFOLIO_UNAVAILABLE_REASONS)[number];

/**
 * A number is either a value (0 included), too small a sample to be shown, or
 * not available at all. The Web and the CSV never turn the last two into 0.
 */
export type Measured<T> =
  | { state: 'value'; value: T }
  | { state: 'insufficient_data'; sample: number; required: number }
  | { state: 'unavailable'; reason: PortfolioUnavailableReason };

export const measuredValue = <T>(value: T): Measured<T> => ({ state: 'value', value });
export const unavailable = <T>(reason: PortfolioUnavailableReason): Measured<T> => ({
  state: 'unavailable',
  reason,
});

// ---------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------

export const PORTFOLIO_HEALTH_REASONS = {
  critical_defects_open: 'critical',
  critical_gaps_open: 'critical',
  readiness_no_go: 'critical',
  high_defects_open: 'needs_attention',
  high_gaps_open: 'needs_attention',
  failed_rate_above_threshold: 'needs_attention',
  flaky_tests: 'needs_attention',
  readiness_go_with_risks: 'needs_attention',
  not_tracked_yet: 'insufficient_data',
  few_verdicts: 'insufficient_data',
  readiness_insufficient_data: 'insufficient_data',
} as const satisfies Record<string, Exclude<PortfolioHealthStatus, 'healthy'>>;
export type PortfolioHealthReasonCode = keyof typeof PORTFOLIO_HEALTH_REASONS;

export interface PortfolioHealthReason {
  code: PortfolioHealthReasonCode;
  level: Exclude<PortfolioHealthStatus, 'healthy'>;
  /** Items behind the reason (defects, gaps, flaky cases, verdicts). */
  count?: number;
  /** Measured value and the threshold it was compared with (failed rate, verdicts). */
  value?: number;
  threshold?: number;
}

export interface PortfolioHealth {
  status: PortfolioHealthStatus;
  /** Every rule that fired, most severe first; empty when healthy. */
  reasons: PortfolioHealthReason[];
}

export interface PortfolioHealthInput {
  /** Live open defects: critical = blocker + critical, high = major. */
  defects: { critical: number; high: number };
  /** From the latest quality point; null when the project is not tracked yet. */
  gaps: { critical: number; high: number } | null;
  execution: { verdicts: number; failed: number } | null;
  flaky: number | null;
  /** Decision of the current release's latest snapshot, null without one. */
  readiness: ReadinessDecision | null;
  /** The project's quality configuration in force (S8-F3). */
  settings: { minVerdicts: number; maxFailedRate: number };
}

const LEVEL_ORDER: Record<Exclude<PortfolioHealthStatus, 'healthy'>, number> = {
  critical: 0,
  needs_attention: 1,
  insufficient_data: 2,
};

/**
 * Deterministic, explainable status: the most severe level among the rules
 * that fire, `healthy` when none does. Facts (defects, gaps, a NO-GO) decide
 * before missing evidence, so a project with an open critical defect is
 * `critical` even if it has no execution data.
 */
export function portfolioHealth(input: PortfolioHealthInput): PortfolioHealth {
  const reasons: PortfolioHealthReason[] = [];
  const add = (
    code: PortfolioHealthReasonCode,
    extra: Omit<PortfolioHealthReason, 'code' | 'level'> = {},
  ) => reasons.push({ code, level: PORTFOLIO_HEALTH_REASONS[code], ...extra });

  if (input.defects.critical > 0) add('critical_defects_open', { count: input.defects.critical });
  if (input.defects.high > 0) add('high_defects_open', { count: input.defects.high });
  if (input.readiness === 'no_go') add('readiness_no_go');
  if (input.readiness === 'go_with_risks') add('readiness_go_with_risks');
  if (input.readiness === 'insufficient_data') add('readiness_insufficient_data');

  if (input.gaps === null || input.execution === null) {
    add('not_tracked_yet');
  } else {
    if (input.gaps.critical > 0) add('critical_gaps_open', { count: input.gaps.critical });
    if (input.gaps.high > 0) add('high_gaps_open', { count: input.gaps.high });
    const { verdicts, failed } = input.execution;
    if (verdicts < input.settings.minVerdicts) {
      add('few_verdicts', { value: verdicts, threshold: input.settings.minVerdicts });
    } else {
      const failedRate = Math.round((failed / verdicts) * 1000) / 10;
      if (failedRate > input.settings.maxFailedRate)
        add('failed_rate_above_threshold', {
          value: failedRate,
          threshold: input.settings.maxFailedRate,
        });
    }
  }
  if (input.flaky !== null && input.flaky > 0) add('flaky_tests', { count: input.flaky });

  reasons.sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);
  return { status: reasons[0]?.level ?? 'healthy', reasons };
}

// ---------------------------------------------------------------------------
// Rows, releases, trends
// ---------------------------------------------------------------------------

export interface PortfolioReleaseRef {
  id: string;
  name: string;
  version: string;
  status: string;
  targetDate: string | null;
  releasedAt: string | null;
}

export interface PortfolioReadiness {
  decision: ReadinessDecision;
  trigger: 'released' | 'manual';
  capturedAt: string;
  blockers: number;
  warnings: number;
  /** Up to three reason codes, blockers first (readiness reason codes). */
  reasons: string[];
}

export interface PortfolioTrend {
  /** Day the comparison starts from (the first point in force inside the range). */
  since: string;
  passRateDelta: number | null;
  /** Change of open Critical + High coverage gaps. */
  gapsDelta: number;
  /** Change of High + Critical risk items. */
  riskDelta: number;
  direction: 'improving' | 'worsening' | 'stable';
}

export interface PortfolioProjectRow {
  projectId: string;
  key: string;
  name: string;
  health: PortfolioHealth;
  /** When the history worker last processed the project (S8-F2); metrics are as of then. */
  trackedAt: string | null;
  /** The configuration version the metrics were computed with (S8-F3, 0 = defaults). */
  configurationVersion: number | null;
  release: PortfolioReleaseRef | null;
  readiness: Measured<PortfolioReadiness>;
  /** Live counts of open defects. */
  defects: { open: number; critical: number; high: number };
  risk: Measured<{ high: number; critical: number }>;
  gaps: Measured<{ total: number; critical: number; high: number; accepted: number }>;
  passRate: Measured<{ rate: number; verdicts: number; windowDays: number }>;
  flaky: Measured<{ flaky: number; suspect: number }>;
  lastActivityAt: string | null;
  trend: Measured<PortfolioTrend>;
}

export interface PortfolioReleaseRow extends PortfolioReleaseRef {
  project: { id: string; key: string; name: string };
  readiness: Measured<PortfolioReadiness>;
}

export interface PortfolioTrendBucket {
  start: string;
  end: string;
  /** Projects with a quality point in force at the end of the bucket. */
  trackedProjects: number;
  /** Verdict-weighted pass rate over the tracked projects; null without verdicts. */
  passRate: number | null;
  verdicts: number;
  criticalHighGaps: number;
  highCriticalRisk: number;
  criticalDefects: number;
  flaky: number;
  /** Readiness snapshots captured in the bucket, by decision. */
  readiness: Record<ReadinessDecision, number>;
}

export interface PortfolioSummary {
  /** Projects the caller may analyse, before the readiness and health filters. */
  visibleProjects: number;
  /** Rows shown; every other total is computed over these rows only. */
  projects: number;
  byHealth: Record<PortfolioHealthStatus, number>;
  releases: {
    open: number;
    publishedInRange: number;
    noGo: number;
    goWithRisks: number;
    notCaptured: number;
  };
  criticalDefects: number;
  criticalGaps: number;
  highCriticalRisk: number;
  flaky: number;
  suspect: number;
  /** Projects whose status is `insufficient_data`. */
  insufficientEvidence: number;
  notTracked: number;
}

export interface OrganizationPortfolioView {
  range: HistoryRange;
  granularity: TrendGranularity;
  filters: {
    projectId: string | null;
    readiness: PortfolioReadinessState | null;
    health: PortfolioHealthStatus | null;
    releaseStatus: PortfolioReleaseStatus | null;
  };
  computedAt: string;
  summary: PortfolioSummary;
  projects: PortfolioProjectRow[];
  releases: PortfolioReleaseRow[];
  trend: PortfolioTrendBucket[];
}

// ---------------------------------------------------------------------------
// Pure helpers over quality points
// ---------------------------------------------------------------------------

export const HIGH_DEFECT_SEVERITIES = ['major'] as const satisfies readonly DefectSeverity[];

export function criticalDefects(bySeverity: Partial<Record<DefectSeverity, number>>): number {
  return CRITICAL_DEFECT_SEVERITIES.reduce((sum, s) => sum + (bySeverity[s] ?? 0), 0);
}

export function verdictsOf(metrics: ProjectQualityMetrics): number {
  return metrics.execution.passed + metrics.execution.failed + metrics.execution.blocked;
}

const criticalHighGaps = (m: ProjectQualityMetrics) =>
  m.gaps.bySeverity.critical + m.gaps.bySeverity.high;
const highCriticalRisk = (m: ProjectQualityMetrics) =>
  m.risk.byLevel.high + m.risk.byLevel.critical;

/** A pass-rate move of at least this many points counts as a change. */
export const PORTFOLIO_PASS_RATE_STEP = 5;

/**
 * Compares the metrics in force at the start of the range with the latest
 * ones. Worsening: more Critical/High gaps or the pass rate down by at least
 * 5 points; improving: the opposite (and not worsening); otherwise stable.
 * Needs two points — the one in force when the range opens and a later one.
 */
export function portfolioTrend(
  points: ReadonlyArray<{ recordedAt: string; metrics: ProjectQualityMetrics }>,
  range: HistoryRange,
): Measured<PortfolioTrend> {
  if (points.length === 0) return unavailable('not_tracked_yet');
  if (points.length < 2) return { state: 'insufficient_data', sample: points.length, required: 2 };
  const first = points[0]!;
  const last = points[points.length - 1]!;
  const a = first.metrics;
  const b = last.metrics;
  const passRateDelta =
    a.execution.passRate === null || b.execution.passRate === null
      ? null
      : Math.round((b.execution.passRate - a.execution.passRate) * 10) / 10;
  const gapsDelta = criticalHighGaps(b) - criticalHighGaps(a);
  const riskDelta = highCriticalRisk(b) - highCriticalRisk(a);
  const worse = gapsDelta > 0 || (passRateDelta ?? 0) <= -PORTFOLIO_PASS_RATE_STEP;
  const better = gapsDelta < 0 || (passRateDelta ?? 0) >= PORTFOLIO_PASS_RATE_STEP;
  const firstDay = first.recordedAt.slice(0, 10);
  return measuredValue({
    since: firstDay < range.from ? range.from : firstDay,
    passRateDelta,
    gapsDelta,
    riskDelta,
    direction: worse ? 'worsening' : better ? 'improving' : 'stable',
  });
}

const emptyDecisions = (): Record<ReadinessDecision, number> => ({
  go: 0,
  go_with_risks: 0,
  no_go: 0,
  insufficient_data: 0,
});

/**
 * Organization buckets: for each bucket, every project contributes the point
 * in force at the bucket's end (carried forward), so a project without a
 * change still counts. `pointsByProject` must be oldest first and may start
 * with the point in force before the range.
 */
export function portfolioTrendBuckets(
  pointsByProject: ReadonlyMap<
    string,
    ReadonlyArray<{ recordedAt: string; metrics: ProjectQualityMetrics }>
  >,
  snapshots: ReadonlyArray<{ capturedAt: string; decision: ReadinessDecision }>,
  range: HistoryRange,
  granularity: TrendGranularity,
): PortfolioTrendBucket[] {
  const series = [...pointsByProject.values()].map((points) => ({
    points: points.map((p) => ({ at: Date.parse(p.recordedAt), metrics: p.metrics })),
    index: 0,
    current: null as ProjectQualityMetrics | null,
  }));
  const captured = snapshots.map((s) => ({ at: Date.parse(s.capturedAt), decision: s.decision }));
  return rangeBuckets(range, granularity).map(({ start, end }) => {
    const bucket: PortfolioTrendBucket = {
      start: new Date(start).toISOString().slice(0, 10),
      end: new Date(end - DAY_MS).toISOString().slice(0, 10),
      trackedProjects: 0,
      passRate: null,
      verdicts: 0,
      criticalHighGaps: 0,
      highCriticalRisk: 0,
      criticalDefects: 0,
      flaky: 0,
      readiness: emptyDecisions(),
    };
    let passed = 0;
    let passedOrFailed = 0;
    for (const project of series) {
      while (project.index < project.points.length && project.points[project.index]!.at < end) {
        project.current = project.points[project.index]!.metrics;
        project.index += 1;
      }
      const m = project.current;
      if (m === null) continue;
      bucket.trackedProjects += 1;
      bucket.verdicts += verdictsOf(m);
      passed += m.execution.passed;
      passedOrFailed += m.execution.passed + m.execution.failed;
      bucket.criticalHighGaps += criticalHighGaps(m);
      bucket.highCriticalRisk += highCriticalRisk(m);
      bucket.criticalDefects += criticalDefects(m.defects.bySeverity);
      bucket.flaky += m.flaky.flaky;
    }
    bucket.passRate =
      passedOrFailed === 0 ? null : Math.round((passed / passedOrFailed) * 1000) / 10;
    for (const snapshot of captured)
      if (snapshot.at >= start && snapshot.at < end) bucket.readiness[snapshot.decision] += 1;
    return bucket;
  });
}

/** Totals over the rows shown (after every filter) and the releases listed. */
export function portfolioSummary(
  visibleProjects: number,
  rows: readonly PortfolioProjectRow[],
  releases: readonly PortfolioReleaseRow[],
  range: HistoryRange,
): PortfolioSummary {
  const byHealth: Record<PortfolioHealthStatus, number> = {
    critical: 0,
    needs_attention: 0,
    insufficient_data: 0,
    healthy: 0,
  };
  const sum = (pick: (row: PortfolioProjectRow) => number) =>
    rows.reduce((total, row) => total + pick(row), 0);
  for (const row of rows) byHealth[row.health.status] += 1;
  const decision = (release: PortfolioReleaseRow) =>
    release.readiness.state === 'value' ? release.readiness.value.decision : null;
  const rangeEnd = Date.parse(range.to) + DAY_MS;
  return {
    visibleProjects,
    projects: rows.length,
    byHealth,
    releases: {
      open: releases.filter((r) => r.status === 'planned' || r.status === 'in_progress').length,
      publishedInRange: releases.filter(
        (r) =>
          r.releasedAt !== null &&
          Date.parse(r.releasedAt) >= Date.parse(range.from) &&
          Date.parse(r.releasedAt) < rangeEnd,
      ).length,
      noGo: releases.filter((r) => decision(r) === 'no_go').length,
      goWithRisks: releases.filter((r) => decision(r) === 'go_with_risks').length,
      notCaptured: releases.filter((r) => r.readiness.state !== 'value').length,
    },
    criticalDefects: sum((row) => row.defects.critical),
    criticalGaps: sum((row) => (row.gaps.state === 'value' ? row.gaps.value.critical : 0)),
    highCriticalRisk: sum((row) =>
      row.risk.state === 'value' ? row.risk.value.high + row.risk.value.critical : 0,
    ),
    flaky: sum((row) => (row.flaky.state === 'value' ? row.flaky.value.flaky : 0)),
    suspect: sum((row) => (row.flaky.state === 'value' ? row.flaky.value.suspect : 0)),
    insufficientEvidence: byHealth.insufficient_data,
    notTracked: rows.filter((row) => row.trackedAt === null).length,
  };
}

/** The readiness state a row is filtered by. */
export function readinessStateOf(
  row: Pick<PortfolioProjectRow, 'readiness'>,
): PortfolioReadinessState {
  return row.readiness.state === 'value'
    ? row.readiness.value.decision
    : row.readiness.state === 'unavailable' && row.readiness.reason === 'no_release'
      ? 'no_release'
      : 'not_captured';
}
