import { z } from 'zod';
import { paginationQuerySchema } from '../common/pagination.js';
import type { ProjectionSource } from '../projections/projection.contracts.js';

/**
 * Coverage gap detection (S7-F11). Gaps are derived on read from
 * traceability, work item links, risk, the review policy and run results;
 * `evaluateCoverage()` holds every rule so it can be tested without a
 * database. Rules: docs/stage-7-roadmap.md § S7-F11.
 */
export const COVERAGE_GAP_TYPES = [
  'requirement_uncovered',
  'work_item_uncovered',
  'covered_not_executed',
  'coverage_failing',
  'high_risk_uncovered',
  'critical_risk_uncovered',
  'high_risk_not_executed',
  'critical_risk_not_executed',
] as const;
export type CoverageGapType = (typeof COVERAGE_GAP_TYPES)[number];

export const COVERAGE_GAP_SEVERITIES = ['low', 'medium', 'high', 'critical'] as const;
export type CoverageGapSeverity = (typeof COVERAGE_GAP_SEVERITIES)[number];

export const COVERAGE_GAP_ENTITY_TYPES = ['requirement', 'work_item', 'test_case'] as const;
export type CoverageGapEntityType = (typeof COVERAGE_GAP_ENTITY_TYPES)[number];

export const COVERAGE_GAP_REASONS = [
  'no_cases',
  'only_archived',
  'only_unapproved',
  'never_executed',
  'stale',
  'failed',
  'blocked',
] as const;
export type CoverageGapReason = (typeof COVERAGE_GAP_REASONS)[number];

export const COVERAGE_GAP_SEVERITY: Record<CoverageGapType, CoverageGapSeverity> = {
  requirement_uncovered: 'medium',
  work_item_uncovered: 'medium',
  covered_not_executed: 'low',
  coverage_failing: 'high',
  high_risk_uncovered: 'high',
  critical_risk_uncovered: 'critical',
  high_risk_not_executed: 'high',
  critical_risk_not_executed: 'critical',
};

export interface CoverageGapSettings {
  recentExecutionDays: number;
  blockedCountsAsEvidence: boolean;
  unapprovedCountsAsCoverage: boolean;
}

export const DEFAULT_COVERAGE_GAP_SETTINGS: CoverageGapSettings = {
  recentExecutionDays: 30,
  blockedCountsAsEvidence: false,
  unapprovedCountsAsCoverage: false,
};

export const coverageGapSettingsSchema = z
  .object({
    recentExecutionDays: z.number().int().min(1).max(365),
    blockedCountsAsEvidence: z.boolean(),
    unapprovedCountsAsCoverage: z.boolean(),
  })
  .strict();
export type CoverageGapSettingsInput = z.infer<typeof coverageGapSettingsSchema>;

export interface CoverageGapSettingsView extends CoverageGapSettings {
  projectId: string;
  customized: boolean;
  defaults: CoverageGapSettings;
  updatedAt: string | null;
}

const RISK_LEVEL_VALUES = ['low', 'medium', 'high', 'critical'] as const;
type GapRiskLevel = (typeof RISK_LEVEL_VALUES)[number];

export const listCoverageGapsQuerySchema = paginationQuerySchema.extend({
  type: z.enum(COVERAGE_GAP_TYPES).optional(),
  severity: z.enum(COVERAGE_GAP_SEVERITIES).optional(),
  entityType: z.enum(COVERAGE_GAP_ENTITY_TYPES).optional(),
  requirementId: z.string().min(1).optional(),
  workItemId: z.string().min(1).optional(),
  /** Minimum effective risk level. */
  riskLevel: z.enum(RISK_LEVEL_VALUES).optional(),
  releaseId: z.string().min(1).optional(),
  testPlanId: z.string().min(1).optional(),
  testCycleId: z.string().min(1).optional(),
  environmentId: z.string().min(1).optional(),
  /** Status of the entity (requirement, work item or test case status). */
  status: z.string().min(1).max(40).optional(),
  /** `accepted` = an active (not revoked, not expired) acceptance. */
  acceptance: z.enum(['accepted', 'unaccepted']).optional(),
});
export type ListCoverageGapsQuery = z.infer<typeof listCoverageGapsQuerySchema>;

/** One linked case as `evaluateCoverage()` sees it. */
export interface CoverageCaseFact {
  id: string;
  archived: boolean;
  /** Approved at its current version. */
  approved: boolean;
  /** Latest executed result inside the scope's runs, if any. */
  latest: { status: 'passed' | 'failed' | 'blocked' | 'skipped'; executedAt: Date } | null;
}

export interface CoverageInput {
  entityType: CoverageGapEntityType;
  riskLevel: GapRiskLevel | null;
  cases: readonly CoverageCaseFact[];
  reviewRequired: boolean;
  settings: CoverageGapSettings;
}

export interface CoverageEvaluation {
  type: CoverageGapType;
  severity: CoverageGapSeverity;
  reason: CoverageGapReason;
  linkedCases: number;
  effectiveCases: number;
  executedCases: number;
  lastExecutedAt: Date | null;
  lastStatus: string | null;
  /** Ids of the cases that explain the gap (effective ones, or all linked when uncovered). */
  caseIds: string[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

function escalate(
  base: 'uncovered' | 'not_executed',
  entityType: CoverageGapEntityType,
  riskLevel: GapRiskLevel | null,
): CoverageGapType | null {
  if (riskLevel === 'critical' || riskLevel === 'high') {
    return `${riskLevel}_risk_${base}` as CoverageGapType;
  }
  if (entityType === 'test_case') return null;
  if (base === 'not_executed') return 'covered_not_executed';
  return entityType === 'requirement' ? 'requirement_uncovered' : 'work_item_uncovered';
}

/**
 * Gaps of one requirement, work item or (high/critical) test case. At most
 * one "coverage" gap (uncovered or not executed) plus one failing gap; a
 * high/critical risk replaces the base type instead of adding a second gap.
 */
export function evaluateCoverage(input: CoverageInput, now: Date): CoverageEvaluation[] {
  const { cases, settings } = input;
  const live = cases.filter((c) => !c.archived);
  const countsUnapproved = !input.reviewRequired || settings.unapprovedCountsAsCoverage;
  const effective = live.filter((c) => countsUnapproved || c.approved);
  const evidenceStatuses = new Set<string>(
    settings.blockedCountsAsEvidence ? ['passed', 'failed', 'blocked'] : ['passed', 'failed'],
  );
  const since = now.getTime() - settings.recentExecutionDays * DAY_MS;
  const valid = effective.filter((c) => c.latest !== null && evidenceStatuses.has(c.latest.status));
  const recent = valid.filter((c) => (c.latest?.executedAt.getTime() ?? 0) >= since);
  const newest = [...effective]
    .filter((c) => c.latest !== null)
    .sort(
      (a, b) => (b.latest?.executedAt.getTime() ?? 0) - (a.latest?.executedAt.getTime() ?? 0),
    )[0];
  const base = {
    linkedCases: cases.length,
    effectiveCases: effective.length,
    executedCases: recent.length,
    lastExecutedAt: newest?.latest?.executedAt ?? null,
    lastStatus: newest?.latest?.status ?? null,
  };
  const gaps: CoverageEvaluation[] = [];
  const push = (type: CoverageGapType | null, reason: CoverageGapReason, caseIds: string[]) => {
    if (type !== null)
      gaps.push({ ...base, type, severity: COVERAGE_GAP_SEVERITY[type], reason, caseIds });
  };

  if (input.entityType !== 'test_case' && effective.length === 0) {
    const reason: CoverageGapReason =
      cases.length === 0 ? 'no_cases' : live.length === 0 ? 'only_archived' : 'only_unapproved';
    push(
      escalate('uncovered', input.entityType, input.riskLevel),
      reason,
      cases.map((c) => c.id),
    );
    return gaps;
  }
  if (effective.length === 0) return gaps;
  if (recent.length === 0) {
    push(
      escalate('not_executed', input.entityType, input.riskLevel),
      valid.length === 0 ? 'never_executed' : 'stale',
      effective.map((c) => c.id),
    );
  }
  if (input.entityType !== 'test_case') {
    const recentLatest = effective.filter(
      (c) => c.latest !== null && c.latest.executedAt.getTime() >= since,
    );
    const failed = recentLatest.filter((c) => c.latest?.status === 'failed');
    const blocked = settings.blockedCountsAsEvidence
      ? []
      : recentLatest.filter((c) => c.latest?.status === 'blocked');
    if (failed.length > 0)
      push(
        'coverage_failing',
        'failed',
        failed.map((c) => c.id),
      );
    else if (blocked.length > 0)
      push(
        'coverage_failing',
        'blocked',
        blocked.map((c) => c.id),
      );
  }
  return gaps;
}

export interface CoverageGapView {
  id: string;
  type: CoverageGapType;
  severity: CoverageGapSeverity;
  entityType: CoverageGapEntityType;
  entity: { id: string; key: string; title: string; status: string };
  project: { id: string; key: string; name: string };
  risk: { level: GapRiskLevel; score: number; priority: string } | null;
  reason: { code: CoverageGapReason; values: Record<string, number | string>; message: string };
  evidence: {
    linkedCases: number;
    effectiveCases: number;
    executedCases: number;
    lastExecutedAt: string | null;
    lastStatus: string | null;
    cases: Array<{ id: string; key: string; title: string }>;
  };
  /** Latest non-revoked acceptance of this exact gap id (S7-F11 debt), active or expired. */
  acceptance: CoverageGapAcceptanceView | null;
  detectedAt: string;
}

export interface CoverageGapListView {
  data: CoverageGapView[];
  meta: { page: number; pageSize: number; total: number; totalPages: number };
  summary: {
    total: number;
    byType: Record<CoverageGapType, number>;
    bySeverity: Record<CoverageGapSeverity, number>;
    /** Gaps with an active acceptance. */
    accepted: number;
  };
  settings: CoverageGapSettings & { reviewRequired: boolean };
  /** When the gaps were computed: now, or when the served projection was (S8-F1). */
  computedAt: string;
  source?: ProjectionSource;
}

/**
 * Acceptance of a known gap (S7-F11 debt). It never hides the gap; it records
 * who accepted it, why and until when. In Release Readiness only
 * {@link ACCEPTANCE_DEGRADABLE} gaps leave their blocker/warning and are listed
 * as `coverage_gaps_accepted` warnings; the rest keep blocking.
 */
export const COVERAGE_GAP_ACCEPTANCE_STATUSES = ['active', 'expired'] as const;
export type CoverageGapAcceptanceStatus = (typeof COVERAGE_GAP_ACCEPTANCE_STATUSES)[number];
export const COVERAGE_GAP_ACCEPTANCE_MAX_DAYS = 365;
const GAP_ID = /^[a-z_]+:(requirement|work_item|test_case):[A-Za-z0-9_-]+$/;

export const acceptCoverageGapSchema = z
  .object({
    gapId: z.string().regex(GAP_ID, 'Use the stable gap id: type:entityType:entityId'),
    justification: z.string().trim().min(10).max(2000),
    /** Optional; must be in the future and at most 365 days away. */
    expiresAt: z.string().datetime({ offset: true }).nullish(),
  })
  .strict();
export type AcceptCoverageGapInput = z.infer<typeof acceptCoverageGapSchema>;

export interface CoverageGapAcceptanceView {
  id: string;
  gapId: string;
  gapType: CoverageGapType;
  entityType: CoverageGapEntityType;
  entityId: string;
  justification: string;
  acceptedBy: { id: string; name: string } | null;
  acceptedAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  revokedBy: { id: string; name: string } | null;
  status: CoverageGapAcceptanceStatus | 'revoked';
}

/**
 * Gaps whose readiness blocker/warning an active acceptance may turn into a
 * `coverage_gaps_accepted` warning. `critical_risk_uncovered` and a failing
 * coverage of a critical-risk item are not here: they keep blocking (NO-GO)
 * even when accepted, and the acceptance is shown next to them.
 */
export function acceptanceDegrades(type: CoverageGapType, riskLevel: GapRiskLevel | null): boolean {
  if (type === 'critical_risk_uncovered') return false;
  if (type === 'coverage_failing' && riskLevel === 'critical') return false;
  return true;
}

export function parseGapId(
  gapId: string,
): { type: CoverageGapType; entityType: CoverageGapEntityType; entityId: string } | null {
  if (!GAP_ID.test(gapId)) return null;
  const [type, entityType, entityId] = gapId.split(':') as [string, string, string];
  if (!(COVERAGE_GAP_TYPES as readonly string[]).includes(type)) return null;
  return {
    type: type as CoverageGapType,
    entityType: entityType as CoverageGapEntityType,
    entityId,
  };
}
