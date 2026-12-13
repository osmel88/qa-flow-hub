import { describe, expect, it } from 'vitest';
import type { CoverageGapType } from '../coverage-gaps/coverage-gap.contracts.js';
import {
  READINESS_CONFIGURABLE_REASONS,
  READINESS_MAX_FAILED_RATE,
  READINESS_MIN_VERDICTS,
  type ReadinessCoverageGap,
  type ReadinessFacts,
  decideReadiness,
} from './release-readiness.contracts.js';

const link = (kind: 'defect' | 'requirement', id: string) => ({ kind, id, label: id });
const gap = (
  type: CoverageGapType,
  id: string,
  riskLevel: 'high' | 'critical' | null = null,
  accepted = false,
): ReadinessCoverageGap => ({
  link: {
    kind: id.startsWith('TC') ? 'test_case' : 'requirement',
    id,
    label: id,
    gap: {
      id: `${type}:requirement:${id}`,
      type,
      severity: 'high',
      reason: 'no_cases',
      riskLevel,
      priority: null,
      acceptance: accepted
        ? { justification: 'Known', acceptedBy: 'Lead', acceptedAt: '2026-12-01', expiresAt: null }
        : null,
    },
  },
});

function facts(overrides: Partial<ReadinessFacts> = {}): ReadinessFacts {
  return {
    gates: [{ id: 'g1', name: 'Release gate', required: true, result: 'passed' }],
    execution: { verdicts: 10, pending: 0, failed: 0, blocked: 0, failedRate: 0 },
    defects: { critical: [], high: [], reopened: [] },
    cycles: [{ id: 'c1', name: 'Cycle', status: 'completed' }],
    plans: [{ id: 'p1', name: 'Plan', status: 'completed' }],
    coverage: [],
    flaky: [],
    exploratory: { incomplete: [], openFindings: [] },
    ...overrides,
  };
}

describe('decideReadiness', () => {
  it('is GO when every check is clean', () => {
    const outcome = decideReadiness(facts());
    expect(outcome.decision).toBe('go');
    expect(outcome.blockers).toEqual([]);
    expect(outcome.warnings).toEqual([]);
    expect(outcome.reasons.map((r) => r.code)).toEqual(['all_checks_passed']);
  });

  it('is NO-GO with an open critical defect and says how many', () => {
    const outcome = decideReadiness(
      facts({
        defects: {
          critical: [link('defect', 'D-1'), link('defect', 'D-2')],
          high: [],
          reopened: [],
        },
      }),
    );
    expect(outcome.decision).toBe('no_go');
    expect(outcome.blockers[0]).toMatchObject({
      code: 'critical_defects_open',
      source: 'defects',
      severity: 'blocker',
      count: 2,
      message: '2 blocker/critical defects remain open.',
    });
  });

  it('is NO-GO when a required gate fails, but an optional failure is only a warning', () => {
    expect(
      decideReadiness(facts({ gates: [{ id: 'g', name: 'G', required: true, result: 'failed' }] }))
        .blockers[0]?.code,
    ).toBe('required_gate_failed');
    const optional = decideReadiness(
      facts({ gates: [{ id: 'g', name: 'G', required: false, result: 'failed' }] }),
    );
    expect(optional.decision).toBe('go_with_risks');
    expect(optional.warnings[0]?.code).toBe('optional_gate_failed');
  });

  it('is NO-GO with an incomplete cycle', () => {
    const outcome = decideReadiness(facts({ cycles: [{ id: 'c', name: 'C', status: 'active' }] }));
    expect(outcome.decision).toBe('no_go');
    expect(outcome.blockers[0]).toMatchObject({ code: 'cycle_incomplete', source: 'test_cycles' });
  });

  it('blocks above the failed-rate threshold and warns at it', () => {
    const above = decideReadiness(
      facts({
        execution: {
          verdicts: 10,
          pending: 0,
          failed: 2,
          blocked: 0,
          failedRate: READINESS_MAX_FAILED_RATE + 10,
        },
      }),
    );
    expect(above.decision).toBe('no_go');
    expect(above.blockers.map((b) => b.code)).toEqual(['failed_rate_above_threshold']);
    expect(above.warnings.map((w) => w.code)).not.toContain('tests_failed');
    const at = decideReadiness(
      facts({
        execution: {
          verdicts: 10,
          pending: 0,
          failed: 1,
          blocked: 0,
          failedRate: READINESS_MAX_FAILED_RATE,
        },
      }),
    );
    expect(at.decision).toBe('go_with_risks');
    expect(at.warnings.map((w) => w.code)).toEqual(['tests_failed']);
  });

  it('is GO WITH RISKS with flaky cases, missing coverage, majors, pending and findings', () => {
    const outcome = decideReadiness(
      facts({
        execution: { verdicts: 10, pending: 3, failed: 0, blocked: 1, failedRate: 0 },
        defects: { critical: [], high: [link('defect', 'D-3')], reopened: [link('defect', 'D-3')] },
        coverage: [
          gap('requirement_uncovered', 'R-1'),
          gap('covered_not_executed', 'R-2'),
          gap('coverage_failing', 'R-3'),
        ],
        flaky: [{ kind: 'test_case', id: 'tc', label: 'TC-1', status: 'suspect' }],
        plans: [{ id: 'p', name: 'P', status: 'active' }],
        exploratory: {
          incomplete: [{ kind: 'exploratory_session', id: 's', label: 'S' }],
          openFindings: [{ kind: 'exploratory_finding', id: 'f', label: 'F' }],
        },
      }),
    );
    expect(outcome.decision).toBe('go_with_risks');
    expect(outcome.blockers).toEqual([]);
    expect(outcome.reasons).toBe(outcome.warnings);
    expect(outcome.warnings.map((w) => w.code)).toEqual([
      'high_defects_open',
      'defects_reopened',
      'tests_blocked',
      'executions_pending',
      'flaky_tests',
      'plan_incomplete',
      'exploratory_incomplete',
      'findings_open',
      'coverage_failing',
      'requirement_uncovered',
      'covered_not_executed',
    ]);
  });

  it('is INSUFFICIENT DATA below the minimum sample, even with warnings', () => {
    const outcome = decideReadiness(
      facts({
        execution: {
          verdicts: READINESS_MIN_VERDICTS - 1,
          pending: 5,
          failed: 0,
          blocked: 0,
          failedRate: null,
        },
      }),
    );
    expect(outcome.decision).toBe('insufficient_data');
    expect(outcome.reasons[0]).toMatchObject({ code: 'not_enough_verdicts', count: 4 });
    expect(outcome.warnings.map((w) => w.code)).toEqual(['executions_pending']);
  });

  it('treats an empty release as INSUFFICIENT DATA', () => {
    const outcome = decideReadiness(
      facts({
        gates: [],
        cycles: [],
        plans: [],
        execution: { verdicts: 0, pending: 0, failed: 0, blocked: 0, failedRate: null },
      }),
    );
    expect(outcome.decision).toBe('insufficient_data');
  });

  it('lets a blocker win over the sample gap', () => {
    const outcome = decideReadiness(
      facts({
        execution: { verdicts: 0, pending: 0, failed: 0, blocked: 0, failedRate: null },
        defects: { critical: [link('defect', 'D-1')], high: [], reopened: [] },
      }),
    );
    expect(outcome.decision).toBe('no_go');
  });

  describe('coverage gaps (S7-F11 debt)', () => {
    it('blocks on a critical-risk item without coverage', () => {
      const outcome = decideReadiness(
        facts({ coverage: [gap('critical_risk_uncovered', 'REQ-1', 'critical')] }),
      );
      expect(outcome.decision).toBe('no_go');
      expect(outcome.blockers.map((r) => [r.code, r.source])).toEqual([
        ['critical_risk_uncovered', 'coverage'],
      ]);
      expect(outcome.blockers[0]?.items[0]?.gap?.id).toBe(
        'critical_risk_uncovered:requirement:REQ-1',
      );
    });

    it('blocks on a critical-risk case without execution, even with few verdicts', () => {
      const outcome = decideReadiness(
        facts({
          execution: { verdicts: 1, pending: 0, failed: 0, blocked: 0, failedRate: null },
          coverage: [gap('critical_risk_not_executed', 'TC-1', 'critical')],
        }),
      );
      expect(outcome.decision).toBe('no_go');
      expect(outcome.reasons[0]?.code).toBe('critical_risk_not_executed');
    });

    it('warns on high-risk items without coverage or execution', () => {
      const outcome = decideReadiness(
        facts({
          coverage: [
            gap('high_risk_uncovered', 'REQ-2', 'high'),
            gap('high_risk_not_executed', 'TC-2', 'high'),
            gap('high_risk_not_executed', 'TC-3', 'high'),
          ],
        }),
      );
      expect(outcome.decision).toBe('go_with_risks');
      expect(outcome.warnings.map((r) => [r.code, r.count])).toEqual([
        ['high_risk_uncovered', 1],
        ['high_risk_not_executed', 2],
      ]);
    });

    it('escalates failing coverage of a critical-risk item to a blocker', () => {
      const outcome = decideReadiness(
        facts({
          coverage: [
            gap('coverage_failing', 'REQ-3', 'critical'),
            gap('coverage_failing', 'REQ-4', 'high'),
          ],
        }),
      );
      expect(outcome.decision).toBe('no_go');
      expect(outcome.blockers.map((r) => [r.code, r.items.map((i) => i.id)])).toEqual([
        ['coverage_failing', ['REQ-3']],
      ]);
      expect(outcome.warnings.map((r) => [r.code, r.items.map((i) => i.id)])).toEqual([
        ['coverage_failing', ['REQ-4']],
      ]);
    });

    it('degrades only acceptable gaps and keeps critical uncovered or failing blocking', () => {
      const outcome = decideReadiness(
        facts({
          coverage: [
            gap('critical_risk_not_executed', 'TC-4', 'critical', true),
            gap('high_risk_uncovered', 'REQ-5', 'high', true),
            gap('critical_risk_uncovered', 'REQ-6', 'critical', true),
            gap('coverage_failing', 'REQ-7', 'critical', true),
          ],
        }),
      );
      expect(outcome.decision).toBe('no_go');
      expect(outcome.blockers.map((r) => [r.code, r.items.map((i) => i.id)])).toEqual([
        ['critical_risk_uncovered', ['REQ-6']],
        ['coverage_failing', ['REQ-7']],
      ]);
      expect(outcome.blockers[0]?.items[0]?.gap?.acceptance?.justification).toBe('Known');
      expect(outcome.warnings.map((r) => [r.code, r.items.map((i) => i.id)])).toEqual([
        ['coverage_gaps_accepted', ['TC-4', 'REQ-5']],
      ]);
      const onlyDegradable = decideReadiness(
        facts({ coverage: [gap('critical_risk_not_executed', 'TC-4', 'critical', true)] }),
      );
      expect(onlyDegradable.decision).toBe('go_with_risks');
    });
  });

  it('warns, never blocks, about unapproved cases only when review is required', () => {
    const testCase = { kind: 'test_case' as const, id: 'TC-1', label: 'TC-1' };
    expect(decideReadiness(facts()).decision).toBe('go');
    const outcome = decideReadiness(
      facts({ review: { notApproved: [testCase], highRiskNotApproved: [testCase] } }),
    );
    expect(outcome.decision).toBe('go_with_risks');
    expect(outcome.blockers).toEqual([]);
    expect(outcome.warnings.map((w) => [w.code, w.source, w.count])).toEqual([
      ['cases_not_approved', 'review', 1],
      ['high_risk_not_approved', 'review', 1],
    ]);
    expect(
      decideReadiness(facts({ review: { notApproved: [], highRiskNotApproved: [] } })).decision,
    ).toBe('go');
  });
});

describe('decideReadiness with project settings (S8-F3)', () => {
  const defaults = {
    minVerdicts: READINESS_MIN_VERDICTS,
    maxFailedRate: READINESS_MAX_FAILED_RATE,
    severities: Object.fromEntries(
      READINESS_CONFIGURABLE_REASONS.map((code) => [code, 'warning' as const]),
    ) as Record<(typeof READINESS_CONFIGURABLE_REASONS)[number], 'warning' | 'blocker'>,
  };

  it('uses the configured thresholds', () => {
    const failing = facts({
      execution: { verdicts: 10, pending: 0, failed: 2, blocked: 0, failedRate: 20 },
    });
    expect(decideReadiness(failing).decision).toBe('no_go');
    const tolerant = decideReadiness(failing, { ...defaults, maxFailedRate: 25 });
    expect(tolerant.decision).toBe('go_with_risks');
    expect(tolerant.warnings.map((w) => w.code)).toEqual(['tests_failed']);

    const few = facts({
      execution: { verdicts: 6, pending: 0, failed: 0, blocked: 0, failedRate: 0 },
    });
    expect(decideReadiness(few).decision).toBe('go');
    const strict = decideReadiness(few, { ...defaults, minVerdicts: 8 });
    expect(strict.decision).toBe('insufficient_data');
    expect(strict.reasons[0]?.message).toContain('at least 8');
  });

  it('turns a configurable warning into a blocker, never the other way round', () => {
    const blocked = facts({
      execution: { verdicts: 10, pending: 0, failed: 0, blocked: 2, failedRate: 0 },
    });
    expect(decideReadiness(blocked).decision).toBe('go_with_risks');
    const outcome = decideReadiness(blocked, {
      ...defaults,
      severities: { ...defaults.severities, tests_blocked: 'blocker' },
    });
    expect(outcome.decision).toBe('no_go');
    expect(outcome.blockers).toEqual([
      expect.objectContaining({ code: 'tests_blocked', severity: 'blocker', count: 2 }),
    ]);
    expect(outcome.warnings).toEqual([]);
  });

  it('blocks on required plans and cycles, warns on optional ones', () => {
    const open = facts({
      plans: [
        { id: 'p1', name: 'Required plan', status: 'active', readinessRequired: true },
        { id: 'p2', name: 'Optional plan', status: 'active', readinessRequired: false },
      ],
      cycles: [
        { id: 'c1', name: 'Required cycle', status: 'active', readinessRequired: true },
        { id: 'c2', name: 'Optional cycle', status: 'active', readinessRequired: false },
      ],
    });
    const outcome = decideReadiness(open);
    expect(outcome.decision).toBe('no_go');
    expect(outcome.blockers.map((b) => [b.code, b.count])).toEqual([
      ['cycle_incomplete', 1],
      ['required_plan_incomplete', 1],
    ]);
    expect(outcome.warnings.map((w) => [w.code, w.count])).toEqual([
      ['plan_incomplete', 1],
      ['optional_cycle_incomplete', 1],
    ]);
    // Without the flag (rows read before S8-F3): plans warn, cycles block, as before.
    const legacy = decideReadiness(
      facts({
        plans: [{ id: 'p1', name: 'Plan', status: 'active' }],
        cycles: [{ id: 'c1', name: 'Cycle', status: 'active' }],
      }),
    );
    expect(legacy.blockers.map((b) => b.code)).toEqual(['cycle_incomplete']);
    expect(legacy.warnings.map((w) => w.code)).toEqual(['plan_incomplete']);
  });

  it('blocks when the configured gate environment is gone', () => {
    const outcome = decideReadiness(facts({ gateEnvironmentUnavailable: true }));
    expect(outcome.decision).toBe('no_go');
    expect(outcome.blockers.map((b) => b.code)).toEqual(['gate_environment_unavailable']);
  });
});
