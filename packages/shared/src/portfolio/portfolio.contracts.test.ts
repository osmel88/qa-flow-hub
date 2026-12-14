import { describe, expect, it } from 'vitest';
import type { ProjectQualityMetrics } from '../history/history.contracts.js';
import {
  type PortfolioHealthInput,
  type PortfolioProjectRow,
  portfolioGranularity,
  portfolioHealth,
  portfolioQuerySchema,
  portfolioTrend,
  portfolioTrendBuckets,
  readinessStateOf,
} from './portfolio.contracts.js';

const base: PortfolioHealthInput = {
  defects: { critical: 0, high: 0 },
  gaps: { critical: 0, high: 0 },
  execution: { verdicts: 10, failed: 0 },
  flaky: 0,
  readiness: 'go',
  settings: { minVerdicts: 5, maxFailedRate: 10 },
};

function metrics(overrides: {
  passed?: number;
  failed?: number;
  passRate?: number | null;
  critical?: number;
  high?: number;
  riskHigh?: number;
  flaky?: number;
  blockerDefects?: number;
}): ProjectQualityMetrics {
  return {
    execution: {
      windowDays: 30,
      passed: overrides.passed ?? 9,
      failed: overrides.failed ?? 1,
      blocked: 0,
      skipped: 0,
      passRate: overrides.passRate === undefined ? 90 : overrides.passRate,
    },
    coverage: { requirements: 0, uncoveredRequirements: 0, coverage: null },
    gaps: {
      total: (overrides.critical ?? 0) + (overrides.high ?? 0),
      bySeverity: {
        low: 0,
        medium: 0,
        high: overrides.high ?? 0,
        critical: overrides.critical ?? 0,
      },
      accepted: 0,
      highRiskUncovered: 0,
      criticalRiskUncovered: 0,
    },
    risk: { byLevel: { low: 0, medium: 0, high: overrides.riskHigh ?? 0, critical: 0 } },
    flaky: { flaky: overrides.flaky ?? 0, suspect: 0, failing: 0 },
    defects: {
      open: overrides.blockerDefects ?? 0,
      bySeverity: {
        blocker: overrides.blockerDefects ?? 0,
        critical: 0,
        major: 0,
        minor: 0,
        trivial: 0,
      },
    },
  };
}

describe('portfolioHealth', () => {
  it('is healthy when no rule fires', () => {
    expect(portfolioHealth(base)).toEqual({ status: 'healthy', reasons: [] });
  });

  it('is critical on critical defects, critical gaps or a NO-GO, listing every reason', () => {
    const health = portfolioHealth({
      ...base,
      defects: { critical: 2, high: 1 },
      gaps: { critical: 1, high: 0 },
      readiness: 'no_go',
    });
    expect(health.status).toBe('critical');
    expect(health.reasons.map((r) => r.code)).toEqual([
      'critical_defects_open',
      'readiness_no_go',
      'critical_gaps_open',
      'high_defects_open',
    ]);
    expect(health.reasons[0]).toMatchObject({ count: 2, level: 'critical' });
  });

  it('needs attention on high items, flaky tests, GO WITH RISKS or a failed rate above the project threshold', () => {
    expect(portfolioHealth({ ...base, gaps: { critical: 0, high: 3 } }).status).toBe(
      'needs_attention',
    );
    expect(portfolioHealth({ ...base, flaky: 1 }).status).toBe('needs_attention');
    expect(portfolioHealth({ ...base, readiness: 'go_with_risks' }).status).toBe('needs_attention');
    const failing = portfolioHealth({ ...base, execution: { verdicts: 10, failed: 2 } });
    expect(failing.reasons).toEqual([
      { code: 'failed_rate_above_threshold', level: 'needs_attention', value: 20, threshold: 10 },
    ]);
    // The same numbers are fine for a project that tolerates 25 %.
    expect(
      portfolioHealth({
        ...base,
        execution: { verdicts: 10, failed: 2 },
        settings: { minVerdicts: 5, maxFailedRate: 25 },
      }).status,
    ).toBe('healthy');
  });

  it('reports insufficient data without hiding facts', () => {
    expect(portfolioHealth({ ...base, gaps: null, execution: null, flaky: null }).reasons).toEqual([
      { code: 'not_tracked_yet', level: 'insufficient_data' },
    ]);
    expect(portfolioHealth({ ...base, execution: { verdicts: 3, failed: 3 } })).toEqual({
      status: 'insufficient_data',
      reasons: [{ code: 'few_verdicts', level: 'insufficient_data', value: 3, threshold: 5 }],
    });
    expect(
      portfolioHealth({ ...base, gaps: null, execution: null, defects: { critical: 1, high: 0 } })
        .status,
    ).toBe('critical');
  });
});

describe('portfolioTrend', () => {
  const range = { from: '2027-01-01', to: '2027-01-30' };

  it('needs two points and says why it has none', () => {
    expect(portfolioTrend([], range)).toEqual({ state: 'unavailable', reason: 'not_tracked_yet' });
    expect(
      portfolioTrend([{ recordedAt: '2027-01-02T00:00:00Z', metrics: metrics({}) }], range),
    ).toEqual({ state: 'insufficient_data', sample: 1, required: 2 });
  });

  it('is worsening with more Critical/High gaps or a pass-rate drop of 5 points', () => {
    const trend = portfolioTrend(
      [
        { recordedAt: '2026-12-20T00:00:00Z', metrics: metrics({ high: 1 }) },
        { recordedAt: '2027-01-10T00:00:00Z', metrics: metrics({ high: 3, riskHigh: 2 }) },
      ],
      range,
    );
    expect(trend).toEqual({
      state: 'value',
      value: {
        since: '2027-01-01',
        passRateDelta: 0,
        gapsDelta: 2,
        riskDelta: 2,
        direction: 'worsening',
      },
    });
    const drop = portfolioTrend(
      [
        { recordedAt: '2027-01-02T00:00:00Z', metrics: metrics({ passRate: 90 }) },
        { recordedAt: '2027-01-03T00:00:00Z', metrics: metrics({ passRate: 85 }) },
      ],
      range,
    );
    expect(drop.state === 'value' && drop.value.direction).toBe('worsening');
  });

  it('is improving or stable otherwise', () => {
    const better = portfolioTrend(
      [
        { recordedAt: '2027-01-02T00:00:00Z', metrics: metrics({ critical: 2 }) },
        { recordedAt: '2027-01-03T00:00:00Z', metrics: metrics({ critical: 0 }) },
      ],
      range,
    );
    expect(better.state === 'value' && better.value.direction).toBe('improving');
    const stable = portfolioTrend(
      [
        { recordedAt: '2027-01-02T00:00:00Z', metrics: metrics({ passRate: 90 }) },
        { recordedAt: '2027-01-03T00:00:00Z', metrics: metrics({ passRate: 93 }) },
      ],
      range,
    );
    expect(stable.state === 'value' && stable.value.direction).toBe('stable');
  });
});

describe('portfolioTrendBuckets', () => {
  it('carries each project forward and weights the pass rate by verdicts', () => {
    const buckets = portfolioTrendBuckets(
      new Map([
        [
          'a',
          [
            {
              recordedAt: '2026-12-31T10:00:00Z',
              metrics: metrics({ passed: 9, failed: 1, high: 1 }),
            },
            {
              recordedAt: '2027-01-02T10:00:00Z',
              metrics: metrics({ passed: 5, failed: 5, high: 2 }),
            },
          ],
        ],
        [
          'b',
          [
            {
              recordedAt: '2027-01-02T12:00:00Z',
              metrics: metrics({ passed: 10, failed: 0, blockerDefects: 1 }),
            },
          ],
        ],
      ]),
      [{ capturedAt: '2027-01-02T13:00:00Z', decision: 'no_go' }],
      { from: '2027-01-01', to: '2027-01-03' },
      'day',
    );
    expect(
      buckets.map((b) => [b.start, b.trackedProjects, b.passRate, b.criticalHighGaps]),
    ).toEqual([
      ['2027-01-01', 1, 90, 1],
      ['2027-01-02', 2, 75, 2],
      ['2027-01-03', 2, 75, 2],
    ]);
    expect(buckets[1]).toMatchObject({ criticalDefects: 1, readiness: { no_go: 1, go: 0 } });
  });
});

describe('query and helpers', () => {
  it('validates filters and the range', () => {
    expect(
      portfolioQuerySchema.safeParse({ health: 'critical', readiness: 'not_captured' }).success,
    ).toBe(true);
    expect(portfolioQuerySchema.safeParse({ health: 'great' }).success).toBe(false);
    expect(portfolioQuerySchema.safeParse({ from: '2027-02-01', to: '2027-01-01' }).success).toBe(
      false,
    );
    expect(portfolioQuerySchema.safeParse({ from: '2025-01-01', to: '2027-01-01' }).success).toBe(
      false,
    );
    expect(portfolioQuerySchema.safeParse({ other: 'x' }).success).toBe(false);
  });

  it('switches to weeks above 62 days', () => {
    expect(portfolioGranularity({ from: '2027-01-01', to: '2027-03-03' })).toBe('day');
    expect(portfolioGranularity({ from: '2027-01-01', to: '2027-03-04' })).toBe('week');
  });

  it('maps readiness to the filter states', () => {
    const row = (readiness: PortfolioProjectRow['readiness']) => readinessStateOf({ readiness });
    expect(row({ state: 'unavailable', reason: 'no_release' })).toBe('no_release');
    expect(row({ state: 'unavailable', reason: 'not_captured' })).toBe('not_captured');
    expect(
      row({
        state: 'value',
        value: {
          decision: 'go',
          trigger: 'manual',
          capturedAt: '',
          blockers: 0,
          warnings: 0,
          reasons: [],
        },
      }),
    ).toBe('go');
  });
});
