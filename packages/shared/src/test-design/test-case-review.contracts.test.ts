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
