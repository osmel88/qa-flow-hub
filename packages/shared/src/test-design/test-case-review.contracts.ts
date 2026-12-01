import { z } from 'zod';

/**
 * Test case review & approval (S7-F10). The review state lives on the case
 * and is separate from `status`; each submission is a round tied to one case
 * version, with reviewers, decisions and comments that are never deleted.
 */
export const TEST_CASE_REVIEW_STATUSES = [
  'draft',
  'in_review',
  'approved',
  'changes_requested',
] as const;
export type TestCaseReviewStatus = (typeof TEST_CASE_REVIEW_STATUSES)[number];

export const TEST_CASE_REVIEW_ROUND_STATUSES = [
  'open',
  'approved',
  'changes_requested',
  'withdrawn',
  'superseded',
] as const;
export type TestCaseReviewRoundStatus = (typeof TEST_CASE_REVIEW_ROUND_STATUSES)[number];

export const TEST_CASE_REVIEW_DECISIONS = ['pending', 'approved', 'changes_requested'] as const;
export type TestCaseReviewDecision = (typeof TEST_CASE_REVIEW_DECISIONS)[number];

export const MAX_TEST_CASE_REVIEWERS = 10;

/**
 * Project review policy (S7-F10 debt). `unanimous`: every active reviewer
 * approves. `minimum`: `requiredApprovals` approvals close the round, so a
 * submission needs at least that many reviewers. Self-approval is an explicit
 * policy with a single value today: the submitter and the author of the
 * submitted version never review it, with no admin bypass.
 */
export const TEST_CASE_APPROVAL_MODES = ['unanimous', 'minimum'] as const;
export type TestCaseApprovalMode = (typeof TEST_CASE_APPROVAL_MODES)[number];
export const SELF_APPROVAL_POLICIES = ['forbidden'] as const;
export type SelfApprovalPolicy = (typeof SELF_APPROVAL_POLICIES)[number];

export interface TestCaseReviewPolicy {
  reviewRequired: boolean;
  approvalMode: TestCaseApprovalMode;
  requiredApprovals: number;
  selfApproval: SelfApprovalPolicy;
}

/** Existing projects keep S7-F10 behaviour: nothing enforced, unanimous rounds. */
export const DEFAULT_TEST_CASE_REVIEW_POLICY: TestCaseReviewPolicy = {
  reviewRequired: false,
  approvalMode: 'unanimous',
  requiredApprovals: 1,
  selfApproval: 'forbidden',
};

export const testCaseReviewSettingsQuerySchema = z.object({ projectId: z.string().min(1) });

export const testCaseReviewSettingsSchema = z.object({
  projectId: z.string().min(1),
  reviewRequired: z.boolean(),
  approvalMode: z.enum(TEST_CASE_APPROVAL_MODES),
  requiredApprovals: z.number().int().min(1).max(MAX_TEST_CASE_REVIEWERS),
  selfApproval: z.enum(SELF_APPROVAL_POLICIES).default('forbidden'),
});
export type TestCaseReviewSettingsInput = z.input<typeof testCaseReviewSettingsSchema>;

export interface TestCaseReviewSettingsView extends TestCaseReviewPolicy {
  projectId: string;
  customized: boolean;
  updatedAt: string | null;
}

/** Approvals a round needs: every reviewer, or the policy minimum. */
export function approvalsNeeded(
  mode: TestCaseApprovalMode,
  requiredApprovals: number,
  activeReviewers: number,
): number {
  return mode === 'unanimous' ? activeReviewers : requiredApprovals;
}

/** A case counts as approved only when its current version is the approved one. */
export function isApprovedVersion(testCase: {
  reviewStatus: TestCaseReviewStatus;
  version: number;
  approvedVersion: number | null;
}): boolean {
  return testCase.reviewStatus === 'approved' && testCase.approvedVersion === testCase.version;
}

/** One case refused by `review_required`, as listed in a TEST_CASE_NOT_APPROVED error. */
export interface NotApprovedCase {
  testCaseId: string;
  key: string;
  reviewStatus: TestCaseReviewStatus;
  currentVersion: number;
  approvedVersion: number | null;
}

const reviewerIds = z
  .array(z.string().min(1))
  .min(1, 'Choose at least one reviewer')
  .max(MAX_TEST_CASE_REVIEWERS)
  .transform((ids) => [...new Set(ids)]);
const comment = z.string().trim().min(1).max(5000);

export const submitTestCaseReviewSchema = z.object({
  reviewerIds,
  note: z.string().trim().max(2000).nullish(),
  /** Optimistic lock: the case version the submitter saw. */
  version: z.number().int().min(1),
});
export type SubmitTestCaseReviewInput = z.infer<typeof submitTestCaseReviewSchema>;

export const setTestCaseReviewersSchema = z.object({ reviewerIds });
export type SetTestCaseReviewersInput = z.infer<typeof setTestCaseReviewersSchema>;

export const decideTestCaseReviewSchema = z
  .object({
    decision: z.enum(['approved', 'changes_requested']),
    comment: comment.nullish(),
    version: z.number().int().min(1),
  })
  .refine((value) => value.decision !== 'changes_requested' || (value.comment ?? '') !== '', {
    message: 'A comment is required to request changes',
    path: ['comment'],
  });
export type DecideTestCaseReviewInput = z.infer<typeof decideTestCaseReviewSchema>;

export const commentTestCaseReviewSchema = z.object({ body: comment });
export type CommentTestCaseReviewInput = z.infer<typeof commentTestCaseReviewSchema>;

export interface ReviewUserRef {
  id: string;
  fullName: string;
  email: string;
}

export interface TestCaseReviewerView {
  user: ReviewUserRef;
  decision: TestCaseReviewDecision;
  comment: string | null;
  decidedAt: string | null;
  removedAt: string | null;
}

export interface TestCaseReviewCommentView {
  id: string;
  author: ReviewUserRef | null;
  body: string;
  createdAt: string;
}

export interface TestCaseReviewRoundView {
  id: string;
  version: number;
  status: TestCaseReviewRoundStatus;
  note: string | null;
  submittedBy: ReviewUserRef | null;
  submittedAt: string;
  closedAt: string | null;
  /** Policy snapshot taken at submission; later setting changes do not alter it. */
  approvalMode: TestCaseApprovalMode;
  requiredApprovals: number;
  reviewers: TestCaseReviewerView[];
  comments: TestCaseReviewCommentView[];
}

export interface TestCaseReviewStateView {
  testCaseId: string;
  reviewStatus: TestCaseReviewStatus;
  currentVersion: number;
  approvedVersion: number | null;
  approvedAt: string | null;
  /** An approval exists but for an older version than the current one. */
  approvalOutdated: boolean;
  current: TestCaseReviewRoundView | null;
  history: TestCaseReviewRoundView[];
  policy: TestCaseReviewPolicy;
}

/** Whether a case has been approved, but not in its current version. */
export function approvalOutdated(currentVersion: number, approvedVersion: number | null): boolean {
  return approvedVersion !== null && approvedVersion < currentVersion;
}

/**
 * Result of a round from its active reviewers' decisions: any change request
 * closes it; otherwise it is approved once the approvals reach what the
 * round's policy needs (all of them when unanimous, N when `minimum`).
 */
export function roundOutcome(
  decisions: readonly TestCaseReviewDecision[],
  policy: { approvalMode: TestCaseApprovalMode; requiredApprovals: number } = {
    approvalMode: 'unanimous',
    requiredApprovals: 1,
  },
): 'open' | 'approved' | 'changes_requested' {
  if (decisions.includes('changes_requested')) return 'changes_requested';
  const approvals = decisions.filter((decision) => decision === 'approved').length;
  const needed = approvalsNeeded(policy.approvalMode, policy.requiredApprovals, decisions.length);
  if (decisions.length > 0 && approvals >= needed) return 'approved';
  return 'open';
}
