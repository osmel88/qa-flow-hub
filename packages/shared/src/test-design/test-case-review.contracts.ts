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
}

/** Whether a case has been approved, but not in its current version. */
export function approvalOutdated(currentVersion: number, approvedVersion: number | null): boolean {
  return approvedVersion !== null && approvedVersion < currentVersion;
}

/**
 * Result of a round from its reviewers' decisions: any change request closes
 * it, otherwise it is approved once every active reviewer approved.
 */
export function roundOutcome(
  decisions: readonly TestCaseReviewDecision[],
): 'open' | 'approved' | 'changes_requested' {
  if (decisions.includes('changes_requested')) return 'changes_requested';
  if (decisions.length > 0 && decisions.every((decision) => decision === 'approved')) {
    return 'approved';
  }
  return 'open';
}
