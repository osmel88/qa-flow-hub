import { describe, expect, it } from 'vitest';
import {
  READINESS_SNAPSHOT_SCHEMA_VERSION,
  dailyQuality,
  diffGaps,
  gapFamily,
  gapSubjectKey,
  coverageGapTrendQuerySchema,
  historyRangeQuerySchema,
  resolveHistoryRange,
  readSnapshotView,
  replayGapTrend,
  stableStringify,
  type GapState,
  type ProjectQualityMetrics,
} from './history.contracts.js';

const gap = (over: Partial<GapState> = {}): GapState => ({
  subjectKey: 'uncovered:requirement:r1',
  gapId: 'requirement_uncovered:requirement:r1',
  type: 'requirement_uncovered',
  severity: 'medium',
  reason: 'no_cases',
  entityType: 'requirement',
  entityId: 'r1',
  entityKey: 'R-1',
  entityTitle: 'Login',
  riskLevel: null,
  ...over,
});

describe('gap subjects', () => {
  it('keeps one subject across risk escalations of the same family', () => {
    expect(gapFamily('requirement_uncovered')).toBe('uncovered');
    expect(gapFamily('critical_risk_uncovered')).toBe('uncovered');
    expect(gapFamily('covered_not_executed')).toBe('not_executed');
    expect(gapFamily('high_risk_not_executed')).toBe('not_executed');
    expect(gapFamily('coverage_failing')).toBe('failing');
    expect(gapSubjectKey('high_risk_uncovered', 'requirement', 'r1')).toBe(
      gapSubjectKey('requirement_uncovered', 'requirement', 'r1'),
    );
  });
});

describe('diffGaps', () => {
  it('reports nothing when nothing relevant changed', () => {
    const diff = diffGaps([gap()], [gap({ riskLevel: 'low', entityTitle: 'Renamed' })]);
    expect(diff).toEqual({ opened: [], changed: [], resolved: [] });
  });

  it('detects opened, changed (escalation, reason) and resolved gaps', () => {
    const failing = gap({
      subjectKey: 'failing:requirement:r2',
      gapId: 'coverage_failing:requirement:r2',
      type: 'coverage_failing',
      severity: 'high',
      reason: 'failed',
      entityId: 'r2',
    });
    const escalated = gap({
      gapId: 'high_risk_uncovered:requirement:r1',
      type: 'high_risk_uncovered',
      severity: 'high',
      riskLevel: 'high',
    });
    const reasonChanged = gap({
      subjectKey: 'uncovered:requirement:r3',
      entityId: 'r3',
      reason: 'only_archived',
    });
    const diff = diffGaps(
      [gap(), failing, gap({ subjectKey: 'uncovered:requirement:r3', entityId: 'r3' })],
      [escalated, reasonChanged, gap({ subjectKey: 'uncovered:work_item:w1', entityId: 'w1' })],
    );
    expect(diff.opened.map((g) => g.subjectKey)).toEqual(['uncovered:work_item:w1']);
    expect(diff.changed.map((c) => [c.previous.type, c.current.type])).toEqual([
      ['requirement_uncovered', 'high_risk_uncovered'],
      ['requirement_uncovered', 'requirement_uncovered'],
    ]);
    expect(diff.resolved.map((g) => g.subjectKey)).toEqual(['failing:requirement:r2']);
  });
});

const range = (from: string, to: string) => ({ from, to });

describe('replayGapTrend', () => {
  const event = (
    kind: 'baseline' | 'opened' | 'changed' | 'resolved' | 'accepted' | 'revoked' | 'expired',
    occurredAt: string,
    over: {
      subjectKey?: string;
      gapId?: string;
      severity?: 'low' | 'medium' | 'high' | 'critical';
    } = {},
  ) => ({
    event: kind,
    occurredAt,
    subjectKey: over.subjectKey ?? 'uncovered:requirement:r1',
    gapId: over.gapId ?? 'requirement_uncovered:requirement:r1',
    severity: over.severity ?? ('medium' as const),
  });

  it('has no points before history starts', () => {
    expect(replayGapTrend([], range('2027-07-04', '2027-07-10'))).toEqual([]);
    const points = replayGapTrend(
      [event('baseline', '2027-07-09T08:00:00Z')],
      range('2027-07-04', '2027-07-10'),
    );
    expect(points.map((p) => p.date)).toEqual(['2027-07-09', '2027-07-10']);
  });

  it('counts open gaps per day by severity, accepted, opened and resolved', () => {
    const points = replayGapTrend(
      [
        event('baseline', '2027-07-08T08:00:00Z'),
        event('opened', '2027-07-08T09:00:00Z', {
          subjectKey: 'failing:requirement:r2',
          gapId: 'coverage_failing:requirement:r2',
          severity: 'high',
        }),
        event('accepted', '2027-07-09T09:00:00Z'),
        event('changed', '2027-07-09T10:00:00Z', {
          gapId: 'critical_risk_uncovered:requirement:r1',
          severity: 'critical',
        }),
        event('resolved', '2027-07-10T09:00:00Z', {
          subjectKey: 'failing:requirement:r2',
          gapId: 'coverage_failing:requirement:r2',
          severity: 'high',
        }),
      ],
      range('2027-07-08', '2027-07-10'),
    );
    expect(points).toEqual([
      {
        date: '2027-07-08',
        endDate: '2027-07-08',
        total: 2,
        bySeverity: { low: 0, medium: 1, high: 1, critical: 0 },
        accepted: 0,
        opened: 1,
        resolved: 0,
      },
      {
        date: '2027-07-09',
        endDate: '2027-07-09',
        total: 2,
        bySeverity: { low: 0, medium: 0, high: 1, critical: 1 },
        // The acceptance was of the old gap id; the escalated gap is not accepted.
        accepted: 0,
        opened: 0,
        resolved: 0,
      },
      {
        date: '2027-07-10',
        endDate: '2027-07-10',
        total: 1,
        bySeverity: { low: 0, medium: 0, high: 0, critical: 1 },
        accepted: 0,
        opened: 0,
        resolved: 1,
      },
    ]);
  });

  it('applies revocation and expiry of acceptances', () => {
    const points = replayGapTrend(
      [
        event('baseline', '2027-07-08T08:00:00Z'),
        event('accepted', '2027-07-08T09:00:00Z'),
        event('expired', '2027-07-09T09:00:00Z'),
        event('accepted', '2027-07-10T09:00:00Z'),
      ],
      range('2027-07-08', '2027-07-10'),
    );
    expect(points.map((p) => p.accepted)).toEqual([1, 0, 1]);
    const revoked = replayGapTrend(
      [
        event('baseline', '2027-07-10T08:00:00Z'),
        event('accepted', '2027-07-10T08:30:00Z'),
        event('revoked', '2027-07-10T09:00:00Z'),
      ],
      range('2027-07-10', '2027-07-10'),
    );
    expect(revoked[0]?.accepted).toBe(0);
  });

  it('groups by week, carrying the state from before the range', () => {
    const points = replayGapTrend(
      [
        event('baseline', '2027-06-01T08:00:00Z'),
        event('opened', '2027-07-02T08:00:00Z', { subjectKey: 's2', gapId: 'g2' }),
        event('resolved', '2027-07-09T08:00:00Z', { subjectKey: 's2', gapId: 'g2' }),
      ],
      range('2027-07-01', '2027-07-10'),
      'week',
    );
    expect(points.map((p) => [p.date, p.endDate, p.total, p.opened, p.resolved])).toEqual([
      ['2027-07-01', '2027-07-07', 2, 1, 0],
      ['2027-07-08', '2027-07-10', 1, 0, 1],
    ]);
  });
});

describe('dailyQuality', () => {
  const metrics = (passed: number) =>
    ({ execution: { passed } }) as unknown as ProjectQualityMetrics;

  it('carries the point in force forward and skips days before the first point', () => {
    const days = dailyQuality(
      [
        { recordedAt: '2027-07-08T10:00:00Z', metrics: metrics(1) },
        { recordedAt: '2027-07-08T11:00:00Z', metrics: metrics(2) },
        { recordedAt: '2027-07-10T01:00:00Z', metrics: metrics(3) },
      ],
      range('2027-07-07', '2027-07-10'),
    );
    expect(days.map((d) => [d.date, d.metrics.execution.passed])).toEqual([
      ['2027-07-08', 2],
      ['2027-07-09', 2],
      ['2027-07-10', 3],
    ]);
  });
});

describe('readSnapshotView', () => {
  it('opens a snapshot of another schema with empty defaults', () => {
    const read = readSnapshotView({ decision: 'go' }, READINESS_SNAPSHOT_SCHEMA_VERSION + 1);
    expect(read.compatible).toBe(false);
    expect(read.view.decision).toBe('go');
    expect(read.view.blockers).toEqual([]);
    expect(read.view.warnings).toEqual([]);
    expect(readSnapshotView(null, 1).view.reasons).toEqual([]);
    expect(readSnapshotView({}, 1).compatible).toBe(true);
  });
});

describe('stableStringify and query', () => {
  it('is independent of key order', () => {
    expect(stableStringify({ b: 1, a: [{ d: 2, c: null }] })).toBe(
      stableStringify({ a: [{ c: null, d: 2 }], b: 1 }),
    );
  });

  it('defaults to the last 30 days, caps at today and bounds the window', () => {
    const now = new Date('2027-07-10T12:00:00Z');
    expect(historyRangeQuerySchema.parse({})).toEqual({});
    expect(resolveHistoryRange({}, now)).toEqual({ from: '2027-06-11', to: '2027-07-10' });
    expect(resolveHistoryRange({ to: '2027-08-01' }, now).to).toBe('2027-07-10');
    expect(resolveHistoryRange({ from: '2020-01-01' }, now).from).toBe('2026-07-10');
    expect(
      historyRangeQuerySchema.safeParse({ from: '2027-07-10', to: '2027-07-01' }).success,
    ).toBe(false);
    expect(
      historyRangeQuerySchema.safeParse({ from: '2026-01-01', to: '2027-07-01' }).success,
    ).toBe(false);
    expect(historyRangeQuerySchema.safeParse({ from: '2027-02-30' }).success).toBe(false);
    expect(historyRangeQuerySchema.safeParse({ days: '7' }).success).toBe(false);
    expect(coverageGapTrendQuerySchema.parse({}).granularity).toBe('day');
    expect(coverageGapTrendQuerySchema.safeParse({ granularity: 'month' }).success).toBe(false);
  });
});
