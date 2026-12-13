import type { ExecutionKpis } from '../analytics/analytics.contracts.js';
import type {
  CoverageGapReason,
  CoverageGapSeverity,
  CoverageGapType,
} from '../coverage-gaps/coverage-gap.contracts.js';
import { acceptanceDegrades } from '../coverage-gaps/coverage-gap.contracts.js';
import type { DefectSeverity } from '../defects/defect.contracts.js';
import type { FlakyStatus } from '../flaky/flaky.contracts.js';
import { QA_METRICS_MIN_VERDICTS, SampledRates } from '../qa-metrics/qa-metrics.contracts.js';
import type { GateResult } from './quality-gate.contracts.js';
import type { ReleaseStatus } from './release.contracts.js';

/**
 * Release readiness report (S7-F8). The decision is derived on every read from
 * the quality gates, the release's runs, plans, cycles, defects, requirement
 * coverage, flaky detection and exploratory sessions; nothing is stored. The
 * rules are documented in docs/stage-7-roadmap.md § S7-F8.
 */
export const READINESS_DECISIONS = ['go', 'go_with_risks', 'no_go', 'insufficient_data'] as const;
export type ReadinessDecision = (typeof READINESS_DECISIONS)[number];

/** Fewer verdicts than this and the report does not issue GO or GO WITH RISKS. */
export const READINESS_MIN_VERDICTS = QA_METRICS_MIN_VERDICTS;
/** A failed rate (failed / verdicts, percent) above this is a NO-GO. */
export const READINESS_MAX_FAILED_RATE = 10;

/**
 * Reasons whose severity a project may raise from warning to blocker (S8-F3).
 * The others are fixed: a failed required gate, an open blocker/critical
 * defect, the failed rate above the threshold, an incomplete required plan or
 * cycle and critical coverage gaps always block; nothing can be lowered.
 */
export const READINESS_CONFIGURABLE_REASONS = [
  'required_gate_pending',
  'optional_gate_failed',
  'high_defects_open',
  'defects_reopened',
  'tests_failed',
  'tests_blocked',
  'executions_pending',
  'flaky_tests',
  'exploratory_incomplete',
  'findings_open',
] as const;
export type ReadinessConfigurableReason = (typeof READINESS_CONFIGURABLE_REASONS)[number];

export const READINESS_RULE_SEVERITIES = ['warning', 'blocker'] as const;
export type ReadinessRuleSeverity = (typeof READINESS_RULE_SEVERITIES)[number];

/** Per-project readiness rules (S8-F3); the defaults reproduce S7-F8. */
export interface ReadinessSettings {
  minVerdicts: number;
  maxFailedRate: number;
  /** Environment whose quality gates readiness evaluates; null = project-wide gates only. */
  gateEnvironmentId: string | null;
  severities: Record<ReadinessConfigurableReason, ReadinessRuleSeverity>;
}

export const DEFAULT_READINESS_SETTINGS: ReadinessSettings = {
  minVerdicts: READINESS_MIN_VERDICTS,
  maxFailedRate: READINESS_MAX_FAILED_RATE,
  gateEnvironmentId: null,
  severities: Object.fromEntries(
    READINESS_CONFIGURABLE_REASONS.map((code) => [code, 'warning']),
  ) as Record<ReadinessConfigurableReason, ReadinessRuleSeverity>,
};

/** The configuration a readiness view was computed with. */
export interface ReadinessConfigurationRef {
  /** Version of the project quality settings; 0 = defaults (never saved). */
  version: number;
  customized: boolean;
  minVerdicts: number;
  maxFailedRate: number;
  gateEnvironment: { id: string; name: string } | null;
  severities: Record<ReadinessConfigurableReason, ReadinessRuleSeverity>;
}

export const READINESS_SOURCES = [
  'quality_gates',
  'execution',
  'defects',
  'test_cycles',
  'test_plans',
  'coverage',
  'flaky',
  'exploratory',
  'risk',
  'review',
] as const;
export type ReadinessSource = (typeof READINESS_SOURCES)[number];

export const READINESS_REASON_CODES = [
  'required_gate_failed',
  'critical_defects_open',
  'failed_rate_above_threshold',
  'cycle_incomplete',
  'required_plan_incomplete',
  'optional_cycle_incomplete',
  'gate_environment_unavailable',
  'high_defects_open',
  'defects_reopened',
  'flaky_tests',
  'requirement_uncovered',
  'work_item_uncovered',
  'covered_not_executed',
  'coverage_failing',
  'coverage_gaps_accepted',
  'executions_pending',
  'tests_failed',
  'tests_blocked',
  'optional_gate_failed',
  'required_gate_pending',
  'plan_incomplete',
  'exploratory_incomplete',
  'findings_open',
  'critical_risk_uncovered',
  'critical_risk_not_executed',
  'high_risk_uncovered',
  'high_risk_not_executed',
  'cases_not_approved',
  'high_risk_not_approved',
  'not_enough_verdicts',
  'all_checks_passed',
] as const;
export type ReadinessReasonCode = (typeof READINESS_REASON_CODES)[number];

export type ReadinessLinkKind =
  | 'quality_gate'
  | 'defect'
  | 'test_cycle'
  | 'test_plan'
  | 'requirement'
  | 'test_case'
  | 'work_item'
  | 'exploratory_session'
  | 'exploratory_finding';

export interface ReadinessLink {
  kind: ReadinessLinkKind;
  id: string;
  label: string;
  /** Set when the item comes from a coverage gap (S7-F11): code, reason and priority. */
  gap?: ReadinessGapRef;
}

export interface ReadinessGapRef {
  id: string;
  type: CoverageGapType;
  severity: CoverageGapSeverity;
  reason: CoverageGapReason;
  riskLevel: 'low' | 'medium' | 'high' | 'critical' | null;
  priority: string | null;
  acceptance: {
    justification: string;
    acceptedBy: string | null;
    acceptedAt: string;
    expiresAt: string | null;
  } | null;
}

/** A coverage gap of the release scope as readiness consumes it. */
export interface ReadinessCoverageGap {
  link: ReadinessLink & { gap: ReadinessGapRef };
}

export interface ReadinessReason {
  code: ReadinessReasonCode;
  /** The data set the reason comes from. */
  source: ReadinessSource;
  severity: 'blocker' | 'warning' | 'info';
  /** How many items the reason is about (defects, cases, requirements…). */
  count: number;
  /** English sentence for API consumers; the Web translates from `code`. */
  message: string;
  items: ReadinessLink[];
}

/** What the decision looks at; built by the API from the existing sources. */
export interface ReadinessFacts {
  gates: Array<{ id: string; name: string; required: boolean; result: GateResult }>;
  execution: Pick<ExecutionKpis, 'verdicts' | 'pending'> & {
    failed: number;
    blocked: number;
    /** Sampled failed rate: null below the minimum verdicts in force. */
    failedRate: number | null;
  };
  defects: { critical: ReadinessLink[]; high: ReadinessLink[]; reopened: ReadinessLink[] };
  /** `readinessRequired` (S8-F3): cycles default to required, plans to optional. */
  cycles: Array<{ id: string; name: string; status: string; readinessRequired?: boolean }>;
  plans: Array<{ id: string; name: string; status: string; readinessRequired?: boolean }>;
  /** The configured gate environment no longer exists or is archived (S8-F3). */
  gateEnvironmentUnavailable?: boolean;
  /**
   * Coverage gaps of the release scope (S7-F11), computed by the coverage gap
   * service with the project settings; readiness never re-derives coverage.
   */
  coverage: ReadinessCoverageGap[];
  /** Cases of the release whose effective flaky status is flaky, suspect or failing. */
  flaky: Array<ReadinessLink & { status: FlakyStatus }>;
  exploratory: { incomplete: ReadinessLink[]; openFindings: ReadinessLink[] };
  /**
   * Test case review (S7-F10 debt). Only present when the project requires
   * review: release cases not approved at their current version, and the
   * high/critical-risk ones among them. Both are warnings, never blockers.
   */
  review?: {
    notApproved: ReadinessLink[];
    highRiskNotApproved: ReadinessLink[];
  };
}

export interface ReadinessOutcome {
  decision: ReadinessDecision;
  /** Why the decision is what it is: the blockers, the sample gap, the warnings or "all passed". */
  reasons: ReadinessReason[];
  blockers: ReadinessReason[];
  warnings: ReadinessReason[];
}

export const INCOMPLETE_CYCLE_STATUSES = ['planned', 'active'] as const;
export const INCOMPLETE_PLAN_STATUSES = ['draft', 'active'] as const;
export const INCOMPLETE_SESSION_STATUSES = ['planned', 'active', 'paused'] as const;

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

function reason(
  severity: ReadinessReason['severity'],
  code: ReadinessReasonCode,
  source: ReadinessSource,
  items: ReadinessLink[],
  message: string,
  count = items.length,
): ReadinessReason {
  return { code, source, severity, count, message, items };
}

/**
 * The decision, deterministic over the facts and the project settings:
 * 1. any blocker → NO-GO;
 * 2. otherwise fewer than `settings.minVerdicts` verdicts → INSUFFICIENT DATA;
 * 3. otherwise any warning → GO WITH RISKS;
 * 4. otherwise GO.
 *
 * A configurable reason (see {@link READINESS_CONFIGURABLE_REASONS}) set to
 * `blocker` is reported as a blocker instead of a warning.
 */
export function decideReadiness(
  facts: ReadinessFacts,
  settings: Pick<
    ReadinessSettings,
    'minVerdicts' | 'maxFailedRate' | 'severities'
  > = DEFAULT_READINESS_SETTINGS,
): ReadinessOutcome {
  const gateLink = (gate: { id: string; name: string }): ReadinessLink => ({
    kind: 'quality_gate',
    id: gate.id,
    label: gate.name,
  });
  const blockers: ReadinessReason[] = [];
  const warnings: ReadinessReason[] = [];
  const { execution } = facts;

  if (facts.gateEnvironmentUnavailable === true) {
    blockers.push(
      reason(
        'blocker',
        'gate_environment_unavailable',
        'quality_gates',
        [],
        'The environment configured for quality gates is archived or deleted.',
        1,
      ),
    );
  }
  const requiredFailed = facts.gates.filter((g) => g.required && g.result === 'failed');
  if (requiredFailed.length > 0) {
    blockers.push(
      reason(
        'blocker',
        'required_gate_failed',
        'quality_gates',
        requiredFailed.map(gateLink),
        `${plural(requiredFailed.length, 'required quality gate', 'required quality gates')} failed.`,
      ),
    );
  }
  if (facts.defects.critical.length > 0) {
    blockers.push(
      reason(
        'blocker',
        'critical_defects_open',
        'defects',
        facts.defects.critical,
        `${plural(facts.defects.critical.length, 'blocker/critical defect remains', 'blocker/critical defects remain')} open.`,
      ),
    );
  }
  if (execution.failedRate !== null && execution.failedRate > settings.maxFailedRate) {
    blockers.push(
      reason(
        'blocker',
        'failed_rate_above_threshold',
        'execution',
        [],
        `Failed rate ${execution.failedRate}% is above the ${settings.maxFailedRate}% threshold.`,
        execution.failed,
      ),
    );
  }
  const openCycles = facts.cycles.filter(
    (c) =>
      c.readinessRequired !== false &&
      (INCOMPLETE_CYCLE_STATUSES as readonly string[]).includes(c.status),
  );
  if (openCycles.length > 0) {
    blockers.push(
      reason(
        'blocker',
        'cycle_incomplete',
        'test_cycles',
        openCycles.map((c) => ({ kind: 'test_cycle', id: c.id, label: c.name })),
        `${plural(openCycles.length, 'test cycle of the release is', 'test cycles of the release are')} not completed.`,
      ),
    );
  }
  const requiredPlans = facts.plans.filter(
    (p) =>
      p.readinessRequired === true &&
      (INCOMPLETE_PLAN_STATUSES as readonly string[]).includes(p.status),
  );
  if (requiredPlans.length > 0) {
    blockers.push(
      reason(
        'blocker',
        'required_plan_incomplete',
        'test_plans',
        requiredPlans.map((p) => ({ kind: 'test_plan', id: p.id, label: p.name })),
        `${plural(requiredPlans.length, 'required test plan is', 'required test plans are')} not completed.`,
      ),
    );
  }

  const configurable = new Set<string>(READINESS_CONFIGURABLE_REASONS);
  const warn = (
    code: ReadinessReasonCode,
    source: ReadinessSource,
    items: ReadinessLink[],
    message: string,
    count = items.length,
  ) => {
    if (count === 0) return;
    const blocks =
      configurable.has(code) &&
      settings.severities[code as ReadinessConfigurableReason] === 'blocker';
    if (blocks) blockers.push(reason('blocker', code, source, items, message, count));
    else warnings.push(reason('warning', code, source, items, message, count));
  };
  const n = (count: number, one: string, many: string) => plural(count, one, many);

  const requiredPending = facts.gates.filter((g) => g.required && g.result === 'pending');
  warn(
    'required_gate_pending',
    'quality_gates',
    requiredPending.map(gateLink),
    `${n(requiredPending.length, 'required quality gate is', 'required quality gates are')} pending.`,
  );
  const optionalFailed = facts.gates.filter((g) => !g.required && g.result === 'failed');
  warn(
    'optional_gate_failed',
    'quality_gates',
    optionalFailed.map(gateLink),
    `${n(optionalFailed.length, 'optional quality gate', 'optional quality gates')} failed.`,
  );
  warn(
    'high_defects_open',
    'defects',
    facts.defects.high,
    `${n(facts.defects.high.length, 'major defect remains', 'major defects remain')} open.`,
  );
  warn(
    'defects_reopened',
    'defects',
    facts.defects.reopened,
    `${n(facts.defects.reopened.length, 'defect was', 'defects were')} reopened.`,
  );
  if (!blockers.some((b) => b.code === 'failed_rate_above_threshold')) {
    warn(
      'tests_failed',
      'execution',
      [],
      `${n(execution.failed, 'test case failed', 'test cases failed')}.`,
      execution.failed,
    );
  }
  warn(
    'tests_blocked',
    'execution',
    [],
    `${n(execution.blocked, 'test case is', 'test cases are')} blocked.`,
    execution.blocked,
  );
  warn(
    'executions_pending',
    'execution',
    [],
    `${n(execution.pending, 'test case is', 'test cases are')} not executed yet.`,
    execution.pending,
  );
  warn(
    'flaky_tests',
    'flaky',
    facts.flaky.map(({ kind, id, label }) => ({ kind, id, label })),
    `${n(facts.flaky.length, 'test case is', 'test cases are')} flaky, suspect or failing repeatedly.`,
  );
  const openPlans = facts.plans.filter(
    (p) =>
      p.readinessRequired !== true &&
      (INCOMPLETE_PLAN_STATUSES as readonly string[]).includes(p.status),
  );
  warn(
    'plan_incomplete',
    'test_plans',
    openPlans.map((p) => ({ kind: 'test_plan', id: p.id, label: p.name })),
    `${n(openPlans.length, 'test plan is', 'test plans are')} not completed.`,
  );
  const optionalCycles = facts.cycles.filter(
    (c) =>
      c.readinessRequired === false &&
      (INCOMPLETE_CYCLE_STATUSES as readonly string[]).includes(c.status),
  );
  warn(
    'optional_cycle_incomplete',
    'test_cycles',
    optionalCycles.map((c) => ({ kind: 'test_cycle', id: c.id, label: c.name })),
    `${n(optionalCycles.length, 'optional test cycle is', 'optional test cycles are')} not completed.`,
  );
  warn(
    'exploratory_incomplete',
    'exploratory',
    facts.exploratory.incomplete,
    `${n(facts.exploratory.incomplete.length, 'exploratory session is', 'exploratory sessions are')} not finished.`,
  );
  warn(
    'findings_open',
    'exploratory',
    facts.exploratory.openFindings,
    `${n(facts.exploratory.openFindings.length, 'exploratory finding has', 'exploratory findings have')} no defect yet.`,
  );

  coverageReasons(facts.coverage, blockers, warnings);

  if (facts.review !== undefined) {
    warn(
      'cases_not_approved',
      'review',
      facts.review.notApproved,
      `${n(facts.review.notApproved.length, 'release case is', 'release cases are')} not approved at their current version.`,
    );
    warn(
      'high_risk_not_approved',
      'review',
      facts.review.highRiskNotApproved,
      `${n(facts.review.highRiskNotApproved.length, 'high/critical-risk case is', 'high/critical-risk cases are')} not approved.`,
    );
  }

  if (blockers.length > 0) {
    return { decision: 'no_go', reasons: blockers, blockers, warnings };
  }
  if (execution.verdicts < settings.minVerdicts) {
    const gap = reason(
      'info',
      'not_enough_verdicts',
      'execution',
      [],
      `Only ${n(execution.verdicts, 'verdict', 'verdicts')} recorded; at least ${settings.minVerdicts} are needed.`,
      execution.verdicts,
    );
    return { decision: 'insufficient_data', reasons: [gap], blockers, warnings };
  }
  if (warnings.length > 0) {
    return { decision: 'go_with_risks', reasons: warnings, blockers, warnings };
  }
  const passed = reason(
    'info',
    'all_checks_passed',
    'execution',
    [],
    'No blockers or risks: required gates pass and every check is clean.',
    0,
  );
  return { decision: 'go', reasons: [passed], blockers, warnings };
}

/** Readiness reason per gap type; the code is the gap type itself. */
const GAP_MESSAGES: Record<CoverageGapType, [string, string, string]> = {
  requirement_uncovered: ['requirement has', 'requirements have', 'no effective test case.'],
  work_item_uncovered: ['work item has', 'work items have', 'no effective test case.'],
  covered_not_executed: ['covered item has', 'covered items have', 'no recent valid execution.'],
  coverage_failing: ['item has', 'items have', 'failing or blocked coverage.'],
  high_risk_uncovered: ['high-risk item has', 'high-risk items have', 'no test case.'],
  critical_risk_uncovered: ['critical-risk item has', 'critical-risk items have', 'no test case.'],
  high_risk_not_executed: ['high-risk item was', 'high-risk items were', 'not executed recently.'],
  critical_risk_not_executed: [
    'critical-risk item was',
    'critical-risk items were',
    'not executed recently.',
  ],
};
const GAP_ORDER: CoverageGapType[] = [
  'critical_risk_uncovered',
  'critical_risk_not_executed',
  'coverage_failing',
  'high_risk_uncovered',
  'high_risk_not_executed',
  'requirement_uncovered',
  'work_item_uncovered',
  'covered_not_executed',
];

/**
 * Coverage gap → readiness (S7-F11 debt):
 * - `critical_risk_uncovered`, `critical_risk_not_executed` and `coverage_failing`
 *   of a critical-risk item are blockers (NO-GO);
 * - every other gap is a warning (GO WITH RISKS);
 * - an active acceptance moves a gap to the `coverage_gaps_accepted` warning
 *   only when {@link acceptanceDegrades} allows it; otherwise it stays where it
 *   was, with the acceptance attached to the item.
 */
export function coverageReasons(
  gaps: readonly ReadinessCoverageGap[],
  blockers: ReadinessReason[],
  warnings: ReadinessReason[],
): void {
  const accepted: ReadinessLink[] = [];
  for (const type of GAP_ORDER) {
    const items: ReadinessLink[] = [];
    const critical: ReadinessLink[] = [];
    for (const { link } of gaps) {
      if (link.gap.type !== type) continue;
      if (link.gap.acceptance !== null && acceptanceDegrades(type, link.gap.riskLevel)) {
        accepted.push(link);
        continue;
      }
      const blocks =
        type === 'critical_risk_uncovered' ||
        type === 'critical_risk_not_executed' ||
        (type === 'coverage_failing' && link.gap.riskLevel === 'critical');
      (blocks ? critical : items).push(link);
    }
    const [one, many, tail] = GAP_MESSAGES[type];
    if (critical.length > 0) {
      blockers.push(
        reason(
          'blocker',
          type,
          'coverage',
          critical,
          `${plural(critical.length, one, many)} ${tail}`,
        ),
      );
    }
    if (items.length > 0) {
      warnings.push(
        reason('warning', type, 'coverage', items, `${plural(items.length, one, many)} ${tail}`),
      );
    }
  }
  if (accepted.length > 0) {
    warnings.push(
      reason(
        'warning',
        'coverage_gaps_accepted',
        'coverage',
        accepted,
        `${plural(accepted.length, 'coverage gap is', 'coverage gaps are')} accepted with a justification.`,
      ),
    );
  }
}

export interface ReadinessProgressRow {
  id: string;
  name: string;
  status: string;
  /** Absent in snapshots captured before S8-F3. */
  readinessRequired?: boolean;
  completion: number;
  passRate: number | null;
}

export interface ReleaseReadinessView {
  release: { id: string; name: string; version: string; status: ReleaseStatus };
  project: { id: string; key: string; name: string };
  decision: ReadinessDecision;
  reasons: ReadinessReason[];
  blockers: ReadinessReason[];
  warnings: ReadinessReason[];
  metrics: {
    qualityGates: {
      required: { result: GateResult; gateCount: number };
      gates: Array<{ id: string; name: string; required: boolean; result: GateResult }>;
      failed: number;
      pending: number;
    };
    execution: {
      runs: Array<{ id: string; name: string; status: string }>;
      kpis: ExecutionKpis;
      rates: SampledRates;
    };
    plans: ReadinessProgressRow[];
    cycles: ReadinessProgressRow[];
    defects: {
      open: number;
      bySeverity: Record<DefectSeverity, number>;
      reopened: number;
      critical: ReadinessLink[];
      high: ReadinessLink[];
    };
    /** Requirement counts derived from the release's coverage gaps. */
    requirements: {
      total: number;
      covered: number;
      uncovered: number;
      coveredNotExecuted: number;
      failing: number;
      /** covered / total in percent, one decimal; null without requirements. */
      coverage: number | null;
    };
    flaky: {
      flaky: number;
      suspect: number;
      failing: number;
      confirmed: number;
      dismissed: number;
    };
    exploratory: {
      sessions: number;
      incomplete: number;
      findings: number;
      openFindings: number;
      convertedFindings: number;
    };
    risk: {
      /** Release items (requirements, work items, cases) by effective risk level. */
      high: number;
      critical: number;
      uncovered: number;
      notExecuted: number;
    };
    /** Coverage gaps of the release scope by type, and how many are accepted. */
    coverage: { gaps: number; byType: Record<CoverageGapType, number>; accepted: number };
    /** Null when the project does not require review. */
    review: { approved: number; notApproved: number; highRiskNotApproved: number } | null;
  };
  thresholds: { minVerdicts: number; maxFailedRate: number };
  /** Project quality settings used (S8-F3); null in snapshots captured before it. */
  configuration: ReadinessConfigurationRef | null;
  computedAt: string;
}
