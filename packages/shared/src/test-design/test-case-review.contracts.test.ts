import { describe, expect, it } from 'vitest';
import {
  approvalOutdated,
  decideTestCaseReviewSchema,
  roundOutcome,
  submitTestCaseReviewSchema,
} from './test-case-review.contracts.js';

describe('test case review contracts', () => {
  it('settles a round only when every reviewer approved or one requested changes', () => {
    expect(roundOutcome(['approved', 'pending'])).toBe('open');
    expect(roundOutcome(['approved', 'approved'])).toBe('approved');
    expect(roundOutcome(['approved', 'changes_requested', 'pending'])).toBe('changes_requested');
    expect(roundOutcome([])).toBe('open');
  });

  it('flags an approval of an older version as outdated', () => {
    expect(approvalOutdated(3, 2)).toBe(true);
    expect(approvalOutdated(2, 2)).toBe(false);
    expect(approvalOutdated(1, null)).toBe(false);
  });

  it('validates submissions and decisions', () => {
    expect(submitTestCaseReviewSchema.safeParse({ reviewerIds: [], version: 1 }).success).toBe(
      false,
    );
    expect(submitTestCaseReviewSchema.safeParse({ reviewerIds: ['u1'], version: 1 }).success).toBe(
      true,
    );
    expect(decideTestCaseReviewSchema.safeParse({ decision: 'pending', version: 1 }).success).toBe(
      false,
    );
    expect(decideTestCaseReviewSchema.safeParse({ decision: 'approved', version: 1 }).success).toBe(
      true,
    );
  });
});

describe('test case review policy', () => {
  it('closes a minimum round at N approvals and keeps unanimity by default', async () => {
    const { roundOutcome: outcome } = await import('./test-case-review.contracts.js');
    const twoOfThree = { approvalMode: 'minimum' as const, requiredApprovals: 2 };
    expect(outcome(['approved', 'pending', 'pending'], twoOfThree)).toBe('open');
    expect(outcome(['approved', 'approved', 'pending'], twoOfThree)).toBe('approved');
    expect(outcome(['approved', 'changes_requested', 'approved'], twoOfThree)).toBe(
      'changes_requested',
    );
    expect(outcome(['approved', 'pending'])).toBe('open');
  });

  it('treats only the approved current version as approved', async () => {
    const { isApprovedVersion } = await import('./test-case-review.contracts.js');
    expect(isApprovedVersion({ reviewStatus: 'approved', version: 2, approvedVersion: 2 })).toBe(
      true,
    );
    expect(isApprovedVersion({ reviewStatus: 'draft', version: 3, approvedVersion: 2 })).toBe(
      false,
    );
    expect(
      isApprovedVersion({ reviewStatus: 'in_review', version: 1, approvedVersion: null }),
    ).toBe(false);
  });

  it('validates the settings and keeps self-approval forbidden', async () => {
    const { testCaseReviewSettingsSchema, DEFAULT_TEST_CASE_REVIEW_POLICY } =
      await import('./test-case-review.contracts.js');
    const base = {
      projectId: 'p',
      reviewRequired: true,
      approvalMode: 'minimum',
      requiredApprovals: 2,
    };
    expect(testCaseReviewSettingsSchema.parse(base).selfApproval).toBe('forbidden');
    expect(testCaseReviewSettingsSchema.safeParse({ ...base, requiredApprovals: 11 }).success).toBe(
      false,
    );
    expect(
      testCaseReviewSettingsSchema.safeParse({ ...base, selfApproval: 'allowed' }).success,
    ).toBe(false);
    expect(DEFAULT_TEST_CASE_REVIEW_POLICY).toEqual({
      reviewRequired: false,
      approvalMode: 'unanimous',
      requiredApprovals: 1,
      selfApproval: 'forbidden',
    });
  });
});
