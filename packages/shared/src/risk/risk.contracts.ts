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

/** Evidence of a significant change: content versions, content edits, linked development. */
export const RISK_CHANGE_SOURCES = [
  'requirement_version',
  'test_case_version',
  'work_item_edit',
  'development',
] as const;
export type RiskChangeSource = (typeof RISK_CHANGE_SOURCES)[number];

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
/** Defects counted by `defect_history` before it saturates. */
export const RISK_DEFECT_HISTORY_CAP = 5;

/** Per-project tuning of the score (S7-F9 debt fix). Defaults = the original rules. */
export interface RiskConfig {
  /** Maximum points per factor; must add up to 100. */
  weights: Record<RiskFactorCode, number>;
  thresholds: { critical: number; high: number; medium: number };
  windows: { defectHistoryDays: number; recentChangeDays: number };
  defaultProbability: number;
}

export const DEFAULT_RISK_CONFIG: RiskConfig = {
  weights: { ...RISK_FACTOR_MAX },
  thresholds: { ...RISK_LEVEL_THRESHOLDS },
  windows: {
    defectHistoryDays: RISK_DEFECT_HISTORY_DAYS,
    recentChangeDays: RISK_RECENT_CHANGE_DAYS,
  },
  defaultProbability: RISK_DEFAULT_PROBABILITY,
};

const weight = z.number().int().min(0).max(100);
const threshold = z.number().int().min(1).max(100);
const windowDays = z.number().int().min(1).max(365);

export const riskConfigSchema = z
  .object({
    weights: z
      .object({
        impact_probability: weight,
        defect_history: weight,
        open_defect_severity: weight,
        coverage: weight,
        recent_results: weight,
        flaky: weight,
        recent_change: weight,
      })
      .strict()
      .refine((w) => Object.values(w).reduce((sum, v) => sum + v, 0) === 100, {
        message: 'Weights must add up to 100',
      }),
    thresholds: z
      .object({ critical: threshold, high: threshold, medium: threshold })
      .strict()
      .refine((t) => t.critical > t.high && t.high > t.medium, {
        message: 'Thresholds must satisfy critical > high > medium',
      }),
    windows: z.object({ defectHistoryDays: windowDays, recentChangeDays: windowDays }).strict(),
    defaultProbability: z.number().int().min(1).max(RISK_SCALE_MAX),
  })
  .strict();
export type UpdateRiskConfigInput = z.infer<typeof riskConfigSchema>;

export const riskSettingsQuerySchema = z.object({ projectId: z.string().min(1) });

export interface RiskSettingsView {
  projectId: string;
  config: RiskConfig;
  /** False while the project still uses the defaults. */
  customized: boolean;
  defaults: RiskConfig;
  updatedAt: string | null;
  updatedBy: { id: string; fullName: string } | null;
}

/** Item priority → default impact when none was set by hand. */
export const PRIORITY_IMPACT: Record<string, number> = { low: 1, medium: 2, high: 3, critical: 4 };

/** Share of the `open_defect_severity` weight per worst open severity (15/8/3/1 of 15 by default). */
export const OPEN_SEVERITY_SHARE: Record<string, number> = {
  blocker: 1,
  critical: 1,
  major: 8 / 15,
  minor: 3 / 15,
  trivial: 1 / 15,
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
  /** Last significant (content) change of the item, when known. */
  changedAt: Date | null;
  /** Where `changedAt` comes from; see RISK_CHANGE_SOURCES. */
  changeSource?: RiskChangeSource | null;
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

export function riskLevelForScore(
  score: number,
  thresholds: RiskConfig['thresholds'] = RISK_LEVEL_THRESHOLDS,
): RiskLevel {
  if (score >= thresholds.critical) return 'critical';
  if (score >= thresholds.high) return 'high';
  if (score >= thresholds.medium) return 'medium';
  return 'low';
}

export function isHighRisk(level: RiskLevel): boolean {
  return (HIGH_RISK_LEVELS as readonly string[]).includes(level);
}

/** Deterministic: the same input and config always give the same score, factors and level. */
export function computeRisk(
  input: RiskInput,
  now: Date = new Date(),
  config: RiskConfig = DEFAULT_RISK_CONFIG,
): RiskEvaluation {
  const w = config.weights;
  const factors: RiskFactor[] = [];
  const add = (
    code: RiskFactorCode,
    points: number,
    values: RiskFactor['values'],
    reason: string,
  ) => {
    factors.push({ code, points: Math.round(points), max: w[code], values, reason });
  };

  const impact = input.impact ?? PRIORITY_IMPACT[input.priority] ?? 2;
  const probability = input.probability ?? config.defaultProbability;
  add(
    'impact_probability',
    ((impact * probability) / (RISK_SCALE_MAX * RISK_SCALE_MAX)) * w.impact_probability,
    {
      impact,
      probability,
      impactSource: input.impact === null ? 'priority' : 'manual',
      probabilitySource: input.probability === null ? 'default' : 'manual',
    },
    `Impact ${impact}/4 × probability ${probability}/4.`,
  );

  const historyDays = config.windows.defectHistoryDays;
  const recent = Math.min(input.recentDefects, RISK_DEFECT_HISTORY_CAP);
  add(
    'defect_history',
    (recent / RISK_DEFECT_HISTORY_CAP) * w.defect_history,
    { defects: input.recentDefects, days: historyDays },
    `${input.recentDefects} defect(s) raised in the last ${historyDays} days.`,
  );

  const worst = input.openDefectSeverities.reduce<string | null>(
    (top, severity) =>
      top === null || (OPEN_SEVERITY_SHARE[severity] ?? 0) > (OPEN_SEVERITY_SHARE[top] ?? 0)
        ? severity
        : top,
    null,
  );
  add(
    'open_defect_severity',
    worst === null ? 0 : (OPEN_SEVERITY_SHARE[worst] ?? 0) * w.open_defect_severity,
    { open: input.openDefectSeverities.length, severity: worst },
    worst === null
      ? 'No open defects.'
      : `${input.openDefectSeverities.length} open defect(s), worst severity ${worst}.`,
  );

  const coverageApplies = input.entityType !== 'test_case';
  add(
    'coverage',
    coverageApplies && input.linkedCases === 0 ? w.coverage : 0,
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
    failed > 0 ? w.recent_results : blocked > 0 ? w.recent_results / 2 : 0,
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
    unstable > 0 ? w.flaky : suspect > 0 ? w.flaky / 2 : 0,
    { unstable, suspect },
    unstable > 0
      ? `${unstable} linked case(s) flaky or failing repeatedly.`
      : suspect > 0
        ? `${suspect} linked case(s) suspect.`
        : 'No flaky or suspect case.',
  );

  const changeDays = config.windows.recentChangeDays;
  const changedRecently =
    input.changedAt !== null &&
    now.getTime() - input.changedAt.getTime() <= changeDays * 86_400_000;
  add(
    'recent_change',
    changedRecently ? w.recent_change : 0,
    {
      days: changeDays,
      changedAt: input.changedAt?.toISOString() ?? null,
      source: input.changeSource ?? null,
    },
    changedRecently
      ? `Content changed in the last ${changeDays} days (${input.changeSource ?? 'unknown'}).`
      : `No content change recorded in the last ${changeDays} days.`,
  );

  const score = Math.min(
    100,
    factors.reduce((sum, factor) => sum + factor.points, 0),
  );
  const computedLevel = riskLevelForScore(score, config.thresholds);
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

/**
 * Review state of a test case as an informational risk signal (S7-F10 debt).
 * It adds 0 points to the score: `operational` flags a high/critical case
 * that is not approved at its current version, `outdated` a newer version
 * waiting for a new approval.
 */
export interface RiskReviewSignal {
  reviewStatus: 'draft' | 'in_review' | 'approved' | 'changes_requested';
  currentVersion: number;
  approvedVersion: number | null;
  approved: boolean;
  outdated: boolean;
  operational: boolean;
}

export interface RiskView extends RiskEvaluation {
  entity: RiskEntityRef;
  assessment: RiskAssessmentView;
  /** Linked test cases used by the derived factors. */
  linkedCases: number;
  /** Test cases only. */
  review?: RiskReviewSignal;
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

// --- History (S7-F9 debt fix) -------------------------------------------------

export const riskHistoryQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(365).default(90),
});
export type RiskHistoryQuery = z.infer<typeof riskHistoryQuerySchema>;

export const riskTrendQuerySchema = riskHistoryQuerySchema.extend({
  projectId: z.string().min(1),
});
export type RiskTrendQuery = z.infer<typeof riskTrendQuerySchema>;

/** One recorded change of an item's risk (a snapshot is written only when it changes). */
export interface RiskSnapshotPoint {
  recordedAt: string;
  score: number;
  computedLevel: RiskLevel;
  level: RiskLevel;
  /** Factors behind the score (S8-F2); null for points recorded before S8-F2. */
  factors: RiskFactor[] | null;
}

export interface RiskHistoryView {
  entity: RiskEntityRef;
  points: RiskSnapshotPoint[];
}

/** Items per effective level at the end of each day that has snapshots. */
export interface RiskTrendPoint {
  date: string;
  low: number;
  medium: number;
  high: number;
  critical: number;
}

export interface RiskTrendView {
  projectId: string;
  days: number;
  points: RiskTrendPoint[];
}
