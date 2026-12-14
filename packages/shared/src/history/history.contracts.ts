import { z } from 'zod';
import type {
  CoverageGapEntityType,
  CoverageGapSettings,
  CoverageGapSeverity,
  CoverageGapType,
} from '../coverage-gaps/coverage-gap.contracts.js';
import { COVERAGE_GAP_SEVERITIES } from '../coverage-gaps/coverage-gap.contracts.js';
import type { DefectSeverity } from '../defects/defect.contracts.js';
import type {
  ReadinessDecision,
  ReleaseReadinessView,
} from '../releases/release-readiness.contracts.js';
import type { QualityConfigInForce } from '../quality-settings/quality-settings.contracts.js';
import type { RiskConfig, RiskLevel } from '../risk/risk.contracts.js';
import type { TestCaseReviewPolicy } from '../test-design/test-case-review.contracts.js';

/**
 * Historical snapshots and trends (S8-F2, ADR 0027). Everything here is
 * append-only and starts at deployment: nothing is reconstructed for the past.
 */
const DAY_MS = 86_400_000;

/** Default window when `from` is omitted, and the longest window accepted. */
export const HISTORY_DEFAULT_RANGE_DAYS = 30;
export const HISTORY_MAX_RANGE_DAYS = 366;

const isoDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a YYYY-MM-DD date')
  .refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)), 'Invalid date')
  .refine(
    (value) => new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value,
    'Invalid date',
  );

const dayMs = (day: string) => Date.parse(`${day}T00:00:00Z`);

function checkRange(
  value: { from?: string | undefined; to?: string | undefined },
  ctx: z.RefinementCtx,
): void {
  if (value.from === undefined || value.to === undefined) return;
  const span = (dayMs(value.to) - dayMs(value.from)) / DAY_MS + 1;
  if (span < 1) ctx.addIssue({ code: 'custom', path: ['from'], message: '`from` is after `to`' });
  else if (span > HISTORY_MAX_RANGE_DAYS)
    ctx.addIssue({
      code: 'custom',
      path: ['from'],
      message: `At most ${HISTORY_MAX_RANGE_DAYS} days`,
    });
}

/** `from` / `to`: inclusive UTC days. Default: the last 30 days up to today. */
export const historyRangeQuerySchema = z
  .object({ from: isoDay.optional(), to: isoDay.optional() })
  .strict()
  .superRefine(checkRange);
export type HistoryRangeQuery = z.infer<typeof historyRangeQuerySchema>;

export const TREND_GRANULARITIES = ['day', 'week'] as const;
export type TrendGranularity = (typeof TREND_GRANULARITIES)[number];

export const coverageGapTrendQuerySchema = z
  .object({
    from: isoDay.optional(),
    to: isoDay.optional(),
    granularity: z.enum(TREND_GRANULARITIES).default('day'),
  })
  .strict()
  .superRefine(checkRange);
export type CoverageGapTrendQuery = z.infer<typeof coverageGapTrendQuerySchema>;

/** Inclusive UTC days (YYYY-MM-DD). */
export interface HistoryRange {
  from: string;
  to: string;
}

/**
 * Applies the defaults: `to` = today (a future `to` is capped at today: there
 * is no history of tomorrow), `from` = `to` − 29 days, and a `from` alone is
 * clamped so the window never exceeds the maximum.
 */
export function resolveHistoryRange(query: HistoryRangeQuery, now: Date): HistoryRange {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const to = Math.min(query.to === undefined ? today : dayMs(query.to), today);
  let from =
    query.from === undefined ? to - (HISTORY_DEFAULT_RANGE_DAYS - 1) * DAY_MS : dayMs(query.from);
  from = Math.max(from, to - (HISTORY_MAX_RANGE_DAYS - 1) * DAY_MS);
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  return { from: day(Math.min(from, to)), to: day(to) };
}

/** [start, end) buckets of the range: one per day, or 7-day buckets from `from`. */
export function rangeBuckets(
  range: HistoryRange,
  granularity: TrendGranularity = 'day',
): Array<{ start: number; end: number }> {
  const step = granularity === 'week' ? 7 * DAY_MS : DAY_MS;
  const last = dayMs(range.to) + DAY_MS;
  const buckets: Array<{ start: number; end: number }> = [];
  for (let start = dayMs(range.from); start < last; start += step)
    buckets.push({ start, end: Math.min(start + step, last) });
  return buckets;
}

// ---------------------------------------------------------------------------
// Release readiness snapshots
// ---------------------------------------------------------------------------

/** `released`: captured by the publication itself; `manual`: on demand. */
/** `automatic`: written by the S8-F5 alert scan when an open release's decision changes. */
export const READINESS_SNAPSHOT_TRIGGERS = ['released', 'manual', 'automatic'] as const;
export type ReadinessSnapshotTrigger = (typeof READINESS_SNAPSHOT_TRIGGERS)[number];

/**
 * Version of the stored `view` + `settings` shape. Bump on a breaking change.
 * 2 (S8-F3): adds `view.configuration` and `settings.quality`.
 */
export const READINESS_SNAPSHOT_SCHEMA_VERSION = 2;

/** The configuration the decision was taken with. */
export interface ReadinessSnapshotSettings {
  thresholds: { minVerdicts: number; maxFailedRate: number };
  /** Project quality settings in force (S8-F3); absent in schema 1 snapshots. */
  quality?: QualityConfigInForce;
  coverageGaps: CoverageGapSettings;
  risk: RiskConfig;
  review: Pick<TestCaseReviewPolicy, 'reviewRequired' | 'approvalMode' | 'requiredApprovals'>;
}

export interface ReadinessSnapshotSummary {
  id: string;
  releaseId: string;
  trigger: ReadinessSnapshotTrigger;
  decision: ReadinessDecision;
  /** Status of the release when captured (`released` snapshots: before publishing). */
  releaseStatus: string;
  blockers: number;
  warnings: number;
  schemaVersion: number;
  capturedAt: string;
  capturedBy: { id: string; name: string } | null;
}

export interface ReadinessSnapshotView extends ReadinessSnapshotSummary {
  view: ReleaseReadinessView;
  settings: ReadinessSnapshotSettings | null;
  /** False when the stored schema is newer than this reader: shown as far as understood. */
  compatible: boolean;
}

export interface ReadinessSnapshotListView {
  release: { id: string; name: string; version: string; status: string; releasedAt: string | null };
  /** The release was published before S8-F2: there is no publication snapshot. */
  publishedWithoutSnapshot: boolean;
  snapshots: ReadinessSnapshotSummary[];
}

const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const asObject = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/**
 * Tolerant reader of a stored readiness view: a snapshot written by a newer
 * (or older) schema still opens. Lists default to empty, objects to `{}`; the
 * Web renders what it understands and says the snapshot is from another schema.
 */
export function readSnapshotView(
  raw: unknown,
  schemaVersion: number,
): { view: ReleaseReadinessView; compatible: boolean } {
  const view = asObject(raw);
  const metrics = asObject(view['metrics']);
  return {
    view: {
      ...view,
      reasons: asArray(view['reasons']),
      blockers: asArray(view['blockers']),
      warnings: asArray(view['warnings']),
      metrics,
      thresholds: asObject(view['thresholds']),
      configuration: view['configuration'] ?? null,
    } as unknown as ReleaseReadinessView,
    compatible: schemaVersion <= READINESS_SNAPSHOT_SCHEMA_VERSION,
  };
}

export function readSnapshotSettings(raw: unknown): ReadinessSnapshotSettings | null {
  const settings = asObject(raw);
  return Object.keys(settings).length === 0
    ? null
    : (settings as unknown as ReadinessSnapshotSettings);
}

// ---------------------------------------------------------------------------
// Coverage gap events
// ---------------------------------------------------------------------------

/**
 * `baseline`: open when history started for the project (not a new gap);
 * `opened` / `resolved`: appeared / disappeared; `changed`: type, severity or
 * reason changed (an escalation by risk is a change of type);
 * `accepted` / `revoked` / `expired`: acceptance lifecycle of the gap id.
 */
export const COVERAGE_GAP_EVENTS = [
  'baseline',
  'opened',
  'changed',
  'accepted',
  'revoked',
  'expired',
  'resolved',
] as const;
export type CoverageGapEventKind = (typeof COVERAGE_GAP_EVENTS)[number];

/** Gap families: an entity has at most one gap per family at a time. */
export type CoverageGapFamily = 'uncovered' | 'not_executed' | 'failing';

export function gapFamily(type: CoverageGapType): CoverageGapFamily {
  if (type === 'coverage_failing') return 'failing';
  if (type === 'covered_not_executed' || type.endsWith('_not_executed')) return 'not_executed';
  return 'uncovered';
}

/** Stable across escalations: `uncovered:requirement:<id>`. */
export function gapSubjectKey(
  type: CoverageGapType,
  entityType: CoverageGapEntityType,
  entityId: string,
): string {
  return `${gapFamily(type)}:${entityType}:${entityId}`;
}

/** What the history worker remembers of an open gap. */
export interface GapState {
  subjectKey: string;
  gapId: string;
  type: CoverageGapType;
  severity: CoverageGapSeverity;
  reason: string;
  entityType: CoverageGapEntityType;
  entityId: string;
  entityKey: string;
  entityTitle: string;
  riskLevel: RiskLevel | null;
}

export interface GapDiff {
  opened: GapState[];
  changed: Array<{ previous: GapState; current: GapState }>;
  resolved: GapState[];
}

/**
 * Previous vs current open gaps. Only type, severity and reason are relevant
 * changes: evidence counts or a risk score moving inside the same level are not.
 */
export function diffGaps(previous: readonly GapState[], current: readonly GapState[]): GapDiff {
  const before = new Map(previous.map((gap) => [gap.subjectKey, gap]));
  const after = new Map(current.map((gap) => [gap.subjectKey, gap]));
  const diff: GapDiff = { opened: [], changed: [], resolved: [] };
  for (const gap of current) {
    const old = before.get(gap.subjectKey);
    if (old === undefined) diff.opened.push(gap);
    else if (old.type !== gap.type || old.severity !== gap.severity || old.reason !== gap.reason)
      diff.changed.push({ previous: old, current: gap });
  }
  for (const gap of previous) if (!after.has(gap.subjectKey)) diff.resolved.push(gap);
  return diff;
}

export interface CoverageGapEventView {
  id: string;
  event: CoverageGapEventKind;
  gapId: string;
  subjectKey: string;
  entityType: CoverageGapEntityType;
  entity: { id: string; key: string; title: string };
  type: CoverageGapType;
  severity: CoverageGapSeverity;
  reason: string;
  riskLevel: RiskLevel | null;
  previous: { type: CoverageGapType; severity: CoverageGapSeverity; reason: string } | null;
  acceptanceId: string | null;
  actor: { id: string; name: string } | null;
  occurredAt: string;
}

export interface CoverageGapHistoryView {
  projectId: string;
  /**
   * The gap asked for. The history is the item's: every gap it has had, so an
   * escalation (`requirement_uncovered` → `critical_risk_uncovered`) or a move
   * (`uncovered` → `not_executed`) reads as one story.
   */
  gapId: string;
  entityType: CoverageGapEntityType;
  entityId: string;
  /** Oldest first. */
  events: CoverageGapEventView[];
}

export interface CoverageGapTrendPoint {
  /** First UTC day of the bucket (YYYY-MM-DD); counts at the end of the bucket. */
  date: string;
  /** Last UTC day of the bucket (equal to `date` by day). */
  endDate: string;
  total: number;
  bySeverity: Record<CoverageGapSeverity, number>;
  accepted: number;
  opened: number;
  resolved: number;
}

export interface CoverageGapTrendView {
  projectId: string;
  from: string;
  to: string;
  granularity: TrendGranularity;
  /** First event of the project; null = history has not started yet. */
  trackedSince: string | null;
  points: CoverageGapTrendPoint[];
}

type TrendEvent = Pick<
  CoverageGapEventView,
  'event' | 'subjectKey' | 'gapId' | 'severity' | 'occurredAt'
>;

const emptySeverities = (): Record<CoverageGapSeverity, number> =>
  Object.fromEntries(COVERAGE_GAP_SEVERITIES.map((s) => [s, 0])) as Record<
    CoverageGapSeverity,
    number
  >;

/**
 * Replays the events (oldest first) into one point per bucket of the range,
 * skipping the buckets before the first event: before deployment there is no
 * history, and zero would be a lie. Events before the range build the state
 * the range opens with.
 */
export function replayGapTrend(
  events: readonly TrendEvent[],
  range: HistoryRange,
  granularity: TrendGranularity = 'day',
): CoverageGapTrendPoint[] {
  const open = new Map<string, { gapId: string; severity: CoverageGapSeverity }>();
  const accepted = new Set<string>();
  const points: CoverageGapTrendPoint[] = [];
  const first = events[0] === undefined ? null : new Date(events[0].occurredAt).getTime();
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  let index = 0;
  for (const { start, end } of rangeBuckets(range, granularity)) {
    let opened = 0;
    let resolved = 0;
    while (index < events.length && new Date(events[index]!.occurredAt).getTime() < end) {
      const event = events[index]!;
      const at = new Date(event.occurredAt).getTime();
      switch (event.event) {
        case 'baseline':
        case 'opened':
        case 'changed':
          open.set(event.subjectKey, { gapId: event.gapId, severity: event.severity });
          if (event.event === 'opened' && at >= start) opened += 1;
          break;
        case 'resolved':
          open.delete(event.subjectKey);
          if (at >= start) resolved += 1;
          break;
        case 'accepted':
          accepted.add(event.gapId);
          break;
        case 'revoked':
        case 'expired':
          accepted.delete(event.gapId);
          break;
      }
      index += 1;
    }
    if (first === null || first >= end) continue;
    const bySeverity = emptySeverities();
    let acceptedOpen = 0;
    for (const gap of open.values()) {
      bySeverity[gap.severity] += 1;
      if (accepted.has(gap.gapId)) acceptedOpen += 1;
    }
    points.push({
      date: day(start),
      endDate: day(end - DAY_MS),
      total: open.size,
      bySeverity,
      accepted: acceptedOpen,
      opened,
      resolved,
    });
  }
  return points;
}

// ---------------------------------------------------------------------------
// Project quality trend
// ---------------------------------------------------------------------------

/** Days of results the quality point's pass rate covers. */
export const QUALITY_EXECUTION_WINDOW_DAYS = 30;

export interface ProjectQualityMetrics {
  execution: {
    windowDays: number;
    passed: number;
    failed: number;
    blocked: number;
    skipped: number;
    /** passed / (passed + failed), percent with one decimal; null without verdicts. */
    passRate: number | null;
  };
  coverage: {
    requirements: number;
    /** Requirements with an open uncovered gap (any risk). */
    uncoveredRequirements: number;
    /** Percent of requirements without an uncovered gap; null without requirements. */
    coverage: number | null;
  };
  gaps: {
    total: number;
    bySeverity: Record<CoverageGapSeverity, number>;
    accepted: number;
    highRiskUncovered: number;
    criticalRiskUncovered: number;
  };
  risk: { byLevel: Record<RiskLevel, number> };
  flaky: { flaky: number; suspect: number; failing: number };
  defects: { open: number; bySeverity: Record<DefectSeverity, number> };
}

export interface QualitySettingsInForce {
  /** Project quality settings (S8-F3); absent in points recorded before it. */
  quality?: QualityConfigInForce;
  coverageGaps: CoverageGapSettings;
  risk: RiskConfig;
  review: Pick<TestCaseReviewPolicy, 'reviewRequired' | 'approvalMode' | 'requiredApprovals'>;
}

export interface ProjectQualityPointView {
  recordedAt: string;
  metrics: ProjectQualityMetrics;
  settings: QualitySettingsInForce;
}

export interface QualityTrendDay {
  date: string;
  metrics: ProjectQualityMetrics;
}

export interface QualityTrendView {
  projectId: string;
  from: string;
  to: string;
  trackedSince: string | null;
  /** Change points inside the window, oldest first (each differs from the previous one). */
  points: ProjectQualityPointView[];
  /** The metrics in force at the end of each day, from the first point on. */
  daily: QualityTrendDay[];
  /** Readiness snapshots of the project's releases inside the window, newest first. */
  readiness: Array<
    ReadinessSnapshotSummary & { release: { id: string; name: string; version: string } }
  >;
}

/**
 * The metrics in force at the end of each day: the last point recorded up to
 * then. `points` must be oldest first and may start before the window (the
 * point in force when the window opens).
 */
export function dailyQuality(
  points: ReadonlyArray<{ recordedAt: string; metrics: ProjectQualityMetrics }>,
  range: HistoryRange,
): QualityTrendDay[] {
  const out: QualityTrendDay[] = [];
  let index = 0;
  let current: ProjectQualityMetrics | null = null;
  for (const { start, end } of rangeBuckets(range)) {
    while (index < points.length && new Date(points[index]!.recordedAt).getTime() < end) {
      current = points[index]!.metrics;
      index += 1;
    }
    if (current !== null)
      out.push({ date: new Date(start).toISOString().slice(0, 10), metrics: current });
  }
  return out;
}

/** Key-sorted JSON, so equal values always fingerprint the same. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}
