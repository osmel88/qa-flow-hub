import { describe, expect, it } from 'vitest';
import {
  type RiskInput,
  computeRisk,
  listRiskQuerySchema,
  riskLevelForScore,
  updateRiskAssessmentSchema,
} from './risk.contracts.js';

const now = new Date('2026-11-29T12:00:00Z');

function input(overrides: Partial<RiskInput> = {}): RiskInput {
  return {
    entityType: 'requirement',
    priority: 'medium',
    impact: null,
    probability: null,
    manualLevel: null,
    recentDefects: 0,
    openDefectSeverities: [],
    linkedCases: 1,
    latestStatuses: ['passed'],
    flakyStatuses: ['stable'],
    changedAt: null,
    ...overrides,
  };
}

const points = (risk: ReturnType<typeof computeRisk>, code: string) =>
  risk.factors.find((f) => f.code === code)?.points;

describe('computeRisk', () => {
  it('derives impact from priority and a default probability of 2', () => {
    const risk = computeRisk(input(), now);
    expect(risk.factors[0]).toMatchObject({
      code: 'impact_probability',
      points: 10,
      values: { impact: 2, probability: 2, impactSource: 'priority', probabilitySource: 'default' },
    });
    expect(risk.score).toBe(10);
    expect(risk.level).toBe('low');
    expect(risk.priority).toBe('P4');
  });

  it('uses manual impact and probability', () => {
    const risk = computeRisk(input({ impact: 4, probability: 4 }), now);
    expect(points(risk, 'impact_probability')).toBe(40);
    expect(risk.factors[0]?.values).toMatchObject({
      impactSource: 'manual',
      probabilitySource: 'manual',
    });
  });

  it('adds every derived factor up to its maximum', () => {
    const risk = computeRisk(
      input({
        impact: 4,
        probability: 4,
        recentDefects: 9,
        openDefectSeverities: ['minor', 'critical'],
        linkedCases: 0,
        latestStatuses: ['failed'],
        flakyStatuses: ['flaky'],
        changedAt: new Date('2026-11-20T00:00:00Z'),
      }),
      now,
    );
    expect(risk.factors.map((f) => [f.code, f.points])).toEqual([
      ['impact_probability', 40],
      ['defect_history', 10],
      ['open_defect_severity', 15],
      ['coverage', 10],
      ['recent_results', 10],
      ['flaky', 10],
      ['recent_change', 5],
    ]);
    expect(risk.score).toBe(100);
    expect(risk.level).toBe('critical');
    expect(risk.priority).toBe('P1');
  });

  it('scores missing coverage on requirements and work items, not on test cases', () => {
    expect(points(computeRisk(input({ linkedCases: 0 }), now), 'coverage')).toBe(10);
    expect(
      points(computeRisk(input({ entityType: 'work_item', linkedCases: 0 }), now), 'coverage'),
    ).toBe(10);
    expect(
      points(computeRisk(input({ entityType: 'test_case', linkedCases: 0 }), now), 'coverage'),
    ).toBe(0);
  });

  it('weighs blocked below failed and suspect below flaky', () => {
    expect(points(computeRisk(input({ latestStatuses: ['blocked'] }), now), 'recent_results')).toBe(
      5,
    );
    expect(points(computeRisk(input({ flakyStatuses: ['suspect'] }), now), 'flaky')).toBe(5);
    expect(points(computeRisk(input({ flakyStatuses: ['failing'] }), now), 'flaky')).toBe(10);
    expect(
      points(computeRisk(input({ openDefectSeverities: ['major'] }), now), 'open_defect_severity'),
    ).toBe(8);
  });

  it('counts a change only inside the 14-day window', () => {
    expect(
      points(
        computeRisk(input({ changedAt: new Date('2026-11-10T00:00:00Z') }), now),
        'recent_change',
      ),
    ).toBe(0);
  });

  it('lets a manual level override the computed one, keeping the score', () => {
    const risk = computeRisk(input({ manualLevel: 'critical' }), now);
    expect(risk.computedLevel).toBe('low');
    expect(risk.manualLevel).toBe('critical');
    expect(risk.level).toBe('critical');
    expect(risk.priority).toBe('P1');
    expect(risk.score).toBe(10);
  });

  it('is deterministic', () => {
    const facts = input({ recentDefects: 2, openDefectSeverities: ['major'] });
    expect(computeRisk(facts, now)).toEqual(computeRisk(facts, now));
  });
});

describe('riskLevelForScore', () => {
  it('applies the 20 / 45 / 70 thresholds', () => {
    expect([0, 19, 20, 44, 45, 69, 70, 100].map(riskLevelForScore)).toEqual([
      'low',
      'low',
      'medium',
      'medium',
      'high',
      'high',
      'critical',
      'critical',
    ]);
  });
});

describe('risk schemas', () => {
  it('accepts a partial update and rejects out-of-range scales', () => {
    expect(updateRiskAssessmentSchema.parse({ manualLevel: null })).toEqual({ manualLevel: null });
    expect(updateRiskAssessmentSchema.safeParse({ impact: 5 }).success).toBe(false);
    expect(updateRiskAssessmentSchema.safeParse({ extra: 1 }).success).toBe(false);
  });

  it('parses the level filters with score as the default sort', () => {
    const query = listRiskQuerySchema.parse({
      projectId: 'p',
      minLevel: 'high',
      level: 'critical',
    });
    expect(query).toMatchObject({ minLevel: 'high', level: 'critical' });
    expect(query.sort).toBe('score');
    expect(listRiskQuerySchema.safeParse({ projectId: 'p', level: 'huge' }).success).toBe(false);
  });
});
