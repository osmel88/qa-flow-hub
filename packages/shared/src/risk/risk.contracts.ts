import { z } from 'zod';
import { paginationQuerySchema } from '../common/pagination.js';

/**
 * Risk-based testing (S7-F9). The score is a sum of documented factor points
 * (0–100) computed on read; only the manual inputs (impact, probability,
 * manual level, rationale) are stored. Every rule is in
 * `docs/stage-7-roadmap.md` § S7-F9 and course chapter 78.
 */
export const RISK_LEVELS = ['low', 'medium', 'high', 'critical'] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];
export const HIGH_RISK_LEVELS = ['high', 'critical'] as const satisfies readonly RiskLevel[];

export const RISK_ENTITY_TYPES = ['requirement', 'work_item', 'test_case'] as const;
export type RiskEntityType = (typeof RISK_ENTITY_TYPES)[number];

export const TESTING_PRIORITIES = ['P1', 'P2', 'P3', 'P4'] as const;
export type TestingPriority = (typeof TESTING_PRIORITIES)[number];

export const RISK_FACTOR_CODES = [
  'impact_probability',
  'defect_history',
  'open_defect_severity',
  'coverage',
  'recent_results',
  'flaky',
  'recent_change',
] as const;
export type RiskFactorCode = (typeof RISK_FACTOR_CODES)[number];

/** Maximum points per factor; they add up to 100. */
export const RISK_FACTOR_MAX: Record<RiskFactorCode, number> = {
  impact_probability: 40,
  defect_history: 10,
  open_defect_severity: 15,
  coverage: 10,
  recent_results: 10,
  flaky: 10,
  recent_change: 5,
};

/** Score → computed level: ≥ 70 critical, ≥ 45 high, ≥ 20 medium, else low. */
export const RISK_LEVEL_THRESHOLDS = { critical: 70, high: 45, medium: 20 } as const;
export const RISK_DEFECT_HISTORY_DAYS = 90;
export const RISK_RECENT_CHANGE_DAYS = 14;
export const RISK_DEFAULT_PROBABILITY = 2;
export const RISK_SCALE_MAX = 4;

/** Item priority → default impact when none was set by hand. */
export const PRIORITY_IMPACT: Record<string, number> = { low: 1, medium: 2, high: 3, critical: 4 };

const OPEN_SEVERITY_POINTS: Record<string, number> = {
  blocker: 15,
  critical: 15,
  major: 8,
  minor: 3,
  trivial: 1,
};

export const LEVEL_PRIORITY: Record<RiskLevel, TestingPriority> = {
  critical: 'P1',
  high: 'P2',
  medium: 'P3',
  low: 'P4',
};

/** Facts about one entity, gathered by the API from the existing sources. */
export interface RiskInput {
  entityType: RiskEntityType;
  /** The item's own priority, the default impact. */
  priority: string;
  impact: number | null;
  probability: number | null;
  manualLevel: RiskLevel | null;
  /** Defects raised on the linked cases in the last {@link RISK_DEFECT_HISTORY_DAYS} days. */
  recentDefects: number;
  /** Severities of the open defects on the linked cases. */
  openDefectSeverities: string[];
  /** Linked test cases (the case itself for a test case). */
  linkedCases: number;
  /** Latest result status of each linked case that was executed. */
  latestStatuses: string[];
  /** Effective flaky status of each linked case. */
  flakyStatuses: string[];
  /** Last change of the item, when known. */
  changedAt: Date | null;
}

export interface RiskFactor {
  code: RiskFactorCode;
  points: number;
  max: number;
  /** Values behind the points, for the explanation (counts, scale, status…). */
  values: Record<string, string | number | null>;
  /** English sentence; the Web translates from `code` + `values`. */
  reason: string;
}

export interface RiskEvaluation {
  score: number;
  computedLevel: RiskLevel;
  manualLevel: RiskLevel | null;
  /** manualLevel when set, otherwise computedLevel. */
  level: RiskLevel;
  priority: TestingPriority;
  factors: RiskFactor[];
}

export function riskLevelForScore(score: number): RiskLevel {
  if (score >= RISK_LEVEL_THRESHOLDS.critical) return 'critical';
  if (score >= RISK_LEVEL_THRESHOLDS.high) return 'high';
  if (score >= RISK_LEVEL_THRESHOLDS.medium) return 'medium';
  return 'low';
}

export function isHighRisk(level: RiskLevel): boolean {
  return (HIGH_RISK_LEVELS as readonly string[]).includes(level);
}

/** Deterministic: the same input always gives the same score, factors and level. */
export function computeRisk(input: RiskInput, now: Date = new Date()): RiskEvaluation {
  const factors: RiskFactor[] = [];
  const add = (
    code: RiskFactorCode,
    points: number,
    values: RiskFactor['values'],
    reason: string,
  ) => {
    factors.push({ code, points, max: RISK_FACTOR_MAX[code], values, reason });
  };

  const impact = input.impact ?? PRIORITY_IMPACT[input.priority] ?? 2;
  const probability = input.probability ?? RISK_DEFAULT_PROBABILITY;
  add(
    'impact_probability',
    Math.round(((impact * probability) / (RISK_SCALE_MAX * RISK_SCALE_MAX)) * 40),
    {
      impact,
      probability,
      impactSource: input.impact === null ? 'priority' : 'manual',
      probabilitySource: input.probability === null ? 'default' : 'manual',
    },
    `Impact ${impact}/4 × probability ${probability}/4.`,
  );

  const recent = Math.min(input.recentDefects, 5);
  add(
    'defect_history',
    recent * 2,
    { defects: input.recentDefects, days: RISK_DEFECT_HISTORY_DAYS },
    `${input.recentDefects} defect(s) raised in the last ${RISK_DEFECT_HISTORY_DAYS} days.`,
  );

  const worst = input.openDefectSeverities.reduce<string | null>(
    (top, severity) =>
      top === null || (OPEN_SEVERITY_POINTS[severity] ?? 0) > (OPEN_SEVERITY_POINTS[top] ?? 0)
        ? severity
        : top,
    null,
  );
  add(
    'open_defect_severity',
    worst === null ? 0 : (OPEN_SEVERITY_POINTS[worst] ?? 0),
    { open: input.openDefectSeverities.length, severity: worst },
    worst === null
      ? 'No open defects.'
      : `${input.openDefectSeverities.length} open defect(s), worst severity ${worst}.`,
  );

  const coverageApplies = input.entityType !== 'test_case';
  add(
    'coverage',
    coverageApplies && input.linkedCases === 0 ? 10 : 0,
    { cases: input.linkedCases, applies: coverageApplies ? 1 : 0 },
    !coverageApplies
      ? 'Coverage does not apply to a test case.'
      : input.linkedCases === 0
        ? 'No test case covers it.'
        : `${input.linkedCases} test case(s) cover it.`,
  );

  const failed = input.latestStatuses.filter((s) => s === 'failed').length;
  const blocked = input.latestStatuses.filter((s) => s === 'blocked').length;
  add(
    'recent_results',
    failed > 0 ? 10 : blocked > 0 ? 5 : 0,
    { failed, blocked, executed: input.latestStatuses.length },
    failed > 0
      ? `${failed} linked case(s) failed in their latest result.`
      : blocked > 0
        ? `${blocked} linked case(s) blocked in their latest result.`
        : 'No failed or blocked latest result.',
  );

  const unstable = input.flakyStatuses.filter((s) => s === 'flaky' || s === 'failing').length;
  const suspect = input.flakyStatuses.filter((s) => s === 'suspect').length;
  add(
    'flaky',
    unstable > 0 ? 10 : suspect > 0 ? 5 : 0,
    { unstable, suspect },
    unstable > 0
      ? `${unstable} linked case(s) flaky or failing repeatedly.`
      : suspect > 0
        ? `${suspect} linked case(s) suspect.`
        : 'No flaky or suspect case.',
  );

  const changedRecently =
    input.changedAt !== null &&
    now.getTime() - input.changedAt.getTime() <= RISK_RECENT_CHANGE_DAYS * 86_400_000;
  add(
    'recent_change',
    changedRecently ? 5 : 0,
    { days: RISK_RECENT_CHANGE_DAYS, changedAt: input.changedAt?.toISOString() ?? null },
    changedRecently
      ? `Changed in the last ${RISK_RECENT_CHANGE_DAYS} days.`
      : `No change recorded in the last ${RISK_RECENT_CHANGE_DAYS} days.`,
  );

  const score = Math.min(
    100,
    factors.reduce((sum, factor) => sum + factor.points, 0),
  );
  const computedLevel = riskLevelForScore(score);
  const level = input.manualLevel ?? computedLevel;
  return {
    score,
    computedLevel,
    manualLevel: input.manualLevel,
    level,
    priority: LEVEL_PRIORITY[level],
    factors,
  };
}

// --- API contracts -----------------------------------------------------------

const scale = z.number().int().min(1).max(RISK_SCALE_MAX).nullable();

export const updateRiskAssessmentSchema = z
  .object({
    impact: scale.optional(),
    probability: scale.optional(),
    manualLevel: z.enum(RISK_LEVELS).nullable().optional(),
    rationale: z.string().trim().max(2000).nullable().optional(),
  })
  .strict();
export type UpdateRiskAssessmentInput = z.infer<typeof updateRiskAssessmentSchema>;

export const RISK_SORTS = ['score', 'key'] as const;
export type RiskSort = (typeof RISK_SORTS)[number];

export const listRiskQuerySchema = paginationQuerySchema.extend({
  projectId: z.string().min(1),
  entityType: z.enum(RISK_ENTITY_TYPES).optional(),
  /** Exact effective level. */
  level: z.enum(RISK_LEVELS).optional(),
  /** Effective level at least this one (`high` = high and critical). */
  minLevel: z.enum(RISK_LEVELS).optional(),
  priority: z.enum(TESTING_PRIORITIES).optional(),
  q: z.string().trim().max(200).optional(),
  sort: z.enum(RISK_SORTS).default('score'),
  order: z.enum(['asc', 'desc']).default('desc'),
});
export type ListRiskQuery = z.infer<typeof listRiskQuerySchema>;

export const riskSummaryQuerySchema = z.object({ projectId: z.string().min(1) });
export type RiskSummaryQuery = z.infer<typeof riskSummaryQuerySchema>;

export interface RiskEntityRef {
  type: RiskEntityType;
  id: string;
  key: string;
  title: string;
}

export interface RiskAssessmentView {
  impact: number | null;
  probability: number | null;
  manualLevel: RiskLevel | null;
  rationale: string | null;
  updatedAt: string | null;
  updatedBy: { id: string; fullName: string } | null;
}

export interface RiskView extends RiskEvaluation {
  entity: RiskEntityRef;
  assessment: RiskAssessmentView;
  /** Linked test cases used by the derived factors. */
  linkedCases: number;
}

export interface RiskSummaryView {
  projectId: string;
  byLevel: Record<RiskEntityType, Record<RiskLevel, number>>;
  /** High/critical requirements and work items without any linked case. */
  uncoveredHighRisk: RiskEntityRef[];
  /** High/critical test cases with no executed result yet. */
  unexecutedHighRisk: RiskEntityRef[];
  computedAt: string;
}

export interface ScopeRiskCase {
  testCaseId: string;
  key: string;
  title: string;
  status: string;
  score: number;
  level: RiskLevel;
  priority: TestingPriority;
}

/** Risk view of a test plan or cycle scope. */
export interface ScopeRiskView {
  scope: { type: 'test_plan' | 'test_cycle'; id: string; name: string };
  /** Scope cases, highest score first. */
  cases: ScopeRiskCase[];
  coverage: {
    highRisk: number;
    executed: number;
    /** Executed high/critical cases over all high/critical cases; null when there are none. */
    percent: number | null;
  };
  unexecutedHighRisk: ScopeRiskCase[];
  /** High/critical requirements of the project without any linked case. */
  uncoveredHighRiskRequirements: RiskEntityRef[];
  computedAt: string;
}
