import { describe, expect, it } from 'vitest';
import {
  type CoverageCaseFact,
  DEFAULT_COVERAGE_GAP_SETTINGS,
  coverageGapSettingsSchema,
  evaluateCoverage,
} from './coverage-gap.contracts.js';

const NOW = new Date('2027-06-01T12:00:00Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000);
const fact = (id: string, over: Partial<CoverageCaseFact> = {}): CoverageCaseFact => ({
  id,
  archived: false,
  approved: true,
  latest: null,
  ...over,
});
const run = (
  cases: CoverageCaseFact[],
  over: Partial<Parameters<typeof evaluateCoverage>[0]> = {},
) =>
  evaluateCoverage(
    {
      entityType: 'requirement',
      riskLevel: 'low',
      cases,
      reviewRequired: false,
      settings: DEFAULT_COVERAGE_GAP_SETTINGS,
      ...over,
    },
    NOW,
  ).map((gap) => [gap.type, gap.reason, gap.severity]);

describe('evaluateCoverage', () => {
  it('reports uncovered items with the precise reason', () => {
    expect(run([])).toEqual([['requirement_uncovered', 'no_cases', 'medium']]);
    expect(run([fact('a', { archived: true })])).toEqual([
      ['requirement_uncovered', 'only_archived', 'medium'],
    ]);
    expect(run([fact('a', { approved: false })], { reviewRequired: true })).toEqual([
      ['requirement_uncovered', 'only_unapproved', 'medium'],
    ]);
    expect(run([], { entityType: 'work_item' })).toEqual([
      ['work_item_uncovered', 'no_cases', 'medium'],
    ]);
  });

  it('counts unapproved cases when review is optional or the setting allows it', () => {
    const passed = { status: 'passed' as const, executedAt: daysAgo(1) };
    const unapproved = [fact('a', { approved: false, latest: passed })];
    expect(run(unapproved)).toEqual([]);
    expect(
      run(unapproved, {
        reviewRequired: true,
        settings: { ...DEFAULT_COVERAGE_GAP_SETTINGS, unapprovedCountsAsCoverage: true },
      }),
    ).toEqual([]);
  });

  it('flags never executed and stale coverage against the window', () => {
    expect(run([fact('a')])).toEqual([['covered_not_executed', 'never_executed', 'low']]);
    const old = fact('a', { latest: { status: 'passed', executedAt: daysAgo(31) } });
    expect(run([old])).toEqual([['covered_not_executed', 'stale', 'low']]);
    expect(
      run([old], { settings: { ...DEFAULT_COVERAGE_GAP_SETTINGS, recentExecutionDays: 60 } }),
    ).toEqual([]);
    const skipped = fact('a', { latest: { status: 'skipped', executedAt: daysAgo(1) } });
    expect(run([skipped])).toEqual([['covered_not_executed', 'never_executed', 'low']]);
  });

  it('flags failing coverage and treats blocked per the setting', () => {
    const failed = fact('a', { latest: { status: 'failed', executedAt: daysAgo(2) } });
    expect(run([failed])).toEqual([['coverage_failing', 'failed', 'high']]);
    const blocked = fact('b', { latest: { status: 'blocked', executedAt: daysAgo(2) } });
    expect(run([blocked])).toEqual([
      ['covered_not_executed', 'never_executed', 'low'],
      ['coverage_failing', 'blocked', 'high'],
    ]);
    expect(
      run([blocked], {
        settings: { ...DEFAULT_COVERAGE_GAP_SETTINGS, blockedCountsAsEvidence: true },
      }),
    ).toEqual([]);
  });

  it('escalates gaps of high and critical items instead of duplicating them', () => {
    expect(run([], { riskLevel: 'critical' })).toEqual([
      ['critical_risk_uncovered', 'no_cases', 'critical'],
    ]);
    expect(run([fact('a')], { riskLevel: 'high' })).toEqual([
      ['high_risk_not_executed', 'never_executed', 'high'],
    ]);
    expect(run([fact('a')], { entityType: 'test_case', riskLevel: 'medium' })).toEqual([]);
    expect(run([fact('a')], { entityType: 'test_case', riskLevel: 'critical' })).toEqual([
      ['critical_risk_not_executed', 'never_executed', 'critical'],
    ]);
  });

  it('validates the settings', () => {
    const base = {
      recentExecutionDays: 30,
      blockedCountsAsEvidence: false,
      unapprovedCountsAsCoverage: false,
    };
    expect(coverageGapSettingsSchema.safeParse(base).success).toBe(true);
    expect(coverageGapSettingsSchema.safeParse({ ...base, recentExecutionDays: 0 }).success).toBe(
      false,
    );
    expect(coverageGapSettingsSchema.safeParse({ ...base, recentExecutionDays: 366 }).success).toBe(
      false,
    );
  });
});
