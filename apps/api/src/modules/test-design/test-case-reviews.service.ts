import { Injectable } from '@nestjs/common';
import {
  AuditAction,
  Prisma,
  TestCase,
  TestCaseReviewDecision,
  TestCaseReviewRoundStatus,
  TestCaseReviewStatus,
} from '@prisma/client';
import {
  CommentTestCaseReviewInput,
  DecideTestCaseReviewInput,
  ReviewUserRef,
  SetTestCaseReviewersInput,
  SubmitTestCaseReviewInput,
  TestCaseReviewRoundView,
  TestCaseApprovalMode,
  TestCaseReviewStateView,
  approvalOutdated,
  roundOutcome,
} from '@qa-flow-hub/shared';
import { DomainEventsPublisher, TestCaseReviewClosedEvent } from '../../events/domain-events';
import { PrismaService, PrismaTransaction } from '../../database/prisma.service';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../errors';
import { AuditService } from '../audit/audit.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { TestCaseReviewPolicyService } from './test-case-review-policy.service';
import { RoundWithRelations, TestCaseReviewsRepository } from './test-case-reviews.repository';
import { TestDesignRepository } from './test-design.repository';

const ENTITY = 'TestCaseReview';

/**
 * Review & approval of test cases (S7-F10). Rules (docs/stage-7-roadmap.md):
 * reviewers hold `test_design.approve` and are neither the submitter nor the
 * author of the submitted version (self-approval policy `forbidden`, no
 * bypass); a round is approved unanimously or by the project's minimum
 * approvals, snapshotted at submission; any change request closes the round;
 * a new content version supersedes an open round and invalidates an approval
 * without deleting its history.
 */
@Injectable()
export class TestCaseReviewsService {
  constructor(
    private readonly reviews: TestCaseReviewsRepository,
    private readonly cases: TestDesignRepository,
    private readonly access: ProjectAccessService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly policies: TestCaseReviewPolicyService,
    private readonly events: DomainEventsPublisher,
  ) {}

  async state(id: string): Promise<TestCaseReviewStateView> {
    const testCase = await this.requireCase(id);
    const rounds = await this.reviews.rounds(id);
    const views = rounds.map(toRoundView);
    const current = views.find((round) => round.status === 'open') ?? null;
    return {
      testCaseId: testCase.id,
      reviewStatus: testCase.reviewStatus,
      currentVersion: testCase.version,
      approvedVersion: testCase.approvedVersion,
      approvedAt: testCase.approvedAt?.toISOString() ?? null,
      approvalOutdated: approvalOutdated(testCase.version, testCase.approvedVersion),
      current,
      history: views,
      policy: await this.policies.policy(testCase.projectId),
    };
  }

  /** Members who may review the case: approvers other than the caller. */
  async candidates(id: string, userId: string): Promise<ReviewUserRef[]> {
    const testCase = await this.requireCase(id);
    const members = await this.reviews.allMembers();
    const allowed: ReviewUserRef[] = [];
    for (const member of members) {
      if (member.userId === userId) continue;
      if (
        await this.access.memberHasPermission(
          testCase.projectId,
          member.userId,
          member.role,
          'test_design.approve',
        )
      ) {
        allowed.push(member.user);
      }
    }
    return allowed;
  }

  async submit(
    id: string,
    input: SubmitTestCaseReviewInput,
    userId: string,
  ): Promise<TestCaseReviewStateView> {
    const visible = await this.requireCase(id);
    const submitted = await this.prisma.runInTransaction(async (tx) => {
      const locked = await this.lock(id, input.version, tx);
      if (
        locked.reviewStatus !== TestCaseReviewStatus.draft &&
        locked.reviewStatus !== TestCaseReviewStatus.changes_requested
      ) {
        throw new ConflictError(
          `${locked.key} is ${locked.reviewStatus.replace('_', ' ')}; only a draft or a case with requested changes can be submitted`,
        );
      }
      const author = (await this.reviews.versionAuthor(id, locked.version, tx))?.authorId ?? null;
      await this.assertReviewers(visible.projectId, input.reviewerIds, [userId, author]);
      const policy = await this.policies.policy(visible.projectId, tx);
      assertEnoughReviewers(
        policy.approvalMode,
        policy.requiredApprovals,
        input.reviewerIds.length,
      );
      const round = await this.reviews.createRound(
        {
          projectId: locked.projectId,
          testCaseId: id,
          version: locked.version,
          note: input.note ?? null,
          submittedById: userId,
          approvalMode: policy.approvalMode,
          requiredApprovals: policy.requiredApprovals,
        },
        input.reviewerIds,
        tx,
      );
      await this.reviews.setCaseReview(id, { reviewStatus: TestCaseReviewStatus.in_review }, tx);
      await this.record(
        tx,
        round.id,
        `Submitted ${locked.key} version ${locked.version} for review`,
        {
          testCaseId: id,
          version: locked.version,
          reviewerIds: input.reviewerIds,
          reviewStatus: { from: locked.reviewStatus, to: 'in_review' },
          approvalMode: policy.approvalMode,
          requiredApprovals: policy.requiredApprovals,
        },
      );
      return { organizationId: locked.organizationId, reviewId: round.id, version: locked.version };
    });
    await this.events.publish('test_case.review.requested', {
      ...submitted,
      projectId: visible.projectId,
      testCaseId: id,
      reviewerUserIds: input.reviewerIds,
      actorUserId: userId,
    });
    return this.state(id);
  }

  async setReviewers(
    id: string,
    input: SetTestCaseReviewersInput,
    userId: string,
  ): Promise<TestCaseReviewStateView> {
    const visible = await this.requireCase(id);
    const changed = await this.prisma.runInTransaction(async (tx) => {
      const locked = await this.lock(id, undefined, tx);
      const round = await this.requireOpenRound(id, tx);
      const author = (await this.reviews.versionAuthor(id, round.version, tx))?.authorId ?? null;
      await this.assertReviewers(visible.projectId, input.reviewerIds, [
        round.submittedById,
        author,
      ]);
      assertEnoughReviewers(
        round.approvalMode as TestCaseApprovalMode,
        round.requiredApprovals,
        input.reviewerIds.length,
      );
      const active = round.reviewers.filter((reviewer) => reviewer.removedAt === null);
      const removed = active.filter((reviewer) => !input.reviewerIds.includes(reviewer.userId));
      const added = input.reviewerIds.filter(
        (reviewerId) => !active.some((reviewer) => reviewer.userId === reviewerId),
      );
      for (const reviewer of removed) await this.reviews.removeReviewer(reviewer.id, tx);
      for (const reviewerId of added) await this.reviews.addReviewer(round.id, reviewerId, tx);
      await this.record(tx, round.id, `Changed the reviewers of ${locked.key}`, {
        testCaseId: id,
        added,
        removed: removed.map((reviewer) => reviewer.userId),
        by: userId,
      });
      const closed = await this.settle(locked, round.id, tx, userId, null);
      return {
        requested: {
          organizationId: locked.organizationId,
          reviewId: round.id,
          version: round.version,
          reviewerUserIds: added,
        },
        closed,
      };
    });
    if (changed.requested.reviewerUserIds.length > 0) {
      await this.events.publish('test_case.review.requested', {
        ...changed.requested,
        projectId: visible.projectId,
        testCaseId: id,
        actorUserId: userId,
      });
    }
    if (changed.closed !== null)
      await this.events.publish('test_case.review.closed', changed.closed);
    return this.state(id);
  }

  async withdraw(id: string, userId: string): Promise<TestCaseReviewStateView> {
    await this.requireCase(id);
    await this.prisma.runInTransaction(async (tx) => {
      const locked = await this.lock(id, undefined, tx);
      const round = await this.requireOpenRound(id, tx);
      await this.reviews.closeRound(round.id, TestCaseReviewRoundStatus.withdrawn, tx);
      await this.reviews.setCaseReview(id, { reviewStatus: TestCaseReviewStatus.draft }, tx);
      await this.record(tx, round.id, `Withdrew the review of ${locked.key}`, {
        testCaseId: id,
        by: userId,
        reviewStatus: { from: 'in_review', to: 'draft' },
      });
    });
    return this.state(id);
  }

  async decide(
    id: string,
    input: DecideTestCaseReviewInput,
    userId: string,
  ): Promise<TestCaseReviewStateView> {
    const visible = await this.requireCase(id);
    await this.access.assertPermission(visible.projectId, 'test_design.approve');
    const closed = await this.prisma.runInTransaction(async (tx) => {
      const locked = await this.lock(id, input.version, tx);
      const round = await this.requireOpenRound(id, tx);
      if (round.version !== locked.version) {
        throw new ConflictError('The review is for an older version; reload and retry');
      }
      const author = (await this.reviews.versionAuthor(id, round.version, tx))?.authorId ?? null;
      if (userId === round.submittedById || userId === author) {
        throw new ForbiddenError('You cannot review a test case you submitted or wrote');
      }
      const reviewer = round.reviewers.find(
        (entry) => entry.userId === userId && entry.removedAt === null,
      );
      if (reviewer === undefined) {
        throw new ForbiddenError('Only an assigned reviewer can decide on this review');
      }
      if (reviewer.decision !== TestCaseReviewDecision.pending) {
        throw new ConflictError('You already decided on this review');
      }
      await this.reviews.setDecision(reviewer.id, input.decision, input.comment ?? null, tx);
      await this.record(
        tx,
        round.id,
        input.decision === 'approved'
          ? `Approved ${locked.key} version ${round.version}`
          : `Requested changes on ${locked.key} version ${round.version}`,
        { testCaseId: id, version: round.version, decision: input.decision },
      );
      return this.settle(locked, round.id, tx, userId, input.comment ?? null);
    });
    if (closed !== null) await this.events.publish('test_case.review.closed', closed);
    return this.state(id);
  }

  async comment(
    id: string,
    input: CommentTestCaseReviewInput,
    userId: string,
  ): Promise<TestCaseReviewStateView> {
    await this.requireCase(id);
    await this.prisma.runInTransaction(async (tx) => {
      await this.lock(id, undefined, tx);
      const round = await this.requireOpenRound(id, tx);
      await this.reviews.addComment(round.id, userId, input.body, tx);
    });
    return this.state(id);
  }

  /**
   * Called by every operation that creates a content version, inside its
   * transaction: an open round is superseded and an approval stops applying.
   */
  async onNewVersion(
    testCase: Pick<TestCase, 'id' | 'key' | 'reviewStatus'>,
    newVersion: number,
    tx: PrismaTransaction,
  ): Promise<void> {
    if (testCase.reviewStatus === TestCaseReviewStatus.in_review) {
      const round = await this.reviews.openRound(testCase.id, tx);
      if (round !== null) {
        await this.reviews.closeRound(round.id, TestCaseReviewRoundStatus.superseded, tx);
      }
      await this.reviews.setCaseReview(
        testCase.id,
        { reviewStatus: TestCaseReviewStatus.draft },
        tx,
      );
      await this.record(
        tx,
        round?.id ?? testCase.id,
        `Version ${newVersion} of ${testCase.key} superseded its open review`,
        {
          testCaseId: testCase.id,
          version: newVersion,
          reviewStatus: { from: 'in_review', to: 'draft' },
        },
      );
    } else if (testCase.reviewStatus === TestCaseReviewStatus.approved) {
      await this.reviews.setCaseReview(
        testCase.id,
        { reviewStatus: TestCaseReviewStatus.draft },
        tx,
      );
      await this.record(
        tx,
        testCase.id,
        `Version ${newVersion} of ${testCase.key} invalidated its approval`,
        {
          testCaseId: testCase.id,
          version: newVersion,
          reviewStatus: { from: 'approved', to: 'draft' },
        },
      );
    }
  }

  /**
   * Closes the round when its decisions settle it and updates the case;
   * returns the notification to publish once the transaction commits.
   */
  private async settle(
    locked: TestCase,
    roundId: string,
    tx: PrismaTransaction,
    actorUserId: string,
    comment: string | null,
  ): Promise<TestCaseReviewClosedEvent | null> {
    const round = await this.reviews.openRound(locked.id, tx);
    if (round === null || round.id !== roundId) return null;
    const outcome = roundOutcome(
      round.reviewers.filter((reviewer) => reviewer.removedAt === null).map((r) => r.decision),
      {
        approvalMode: round.approvalMode as TestCaseApprovalMode,
        requiredApprovals: round.requiredApprovals,
      },
    );
    if (outcome === 'open') return null;
    await this.reviews.closeRound(round.id, outcome, tx);
    if (outcome === 'approved') {
      await this.reviews.setCaseReview(
        locked.id,
        {
          reviewStatus: TestCaseReviewStatus.approved,
          approvedVersion: round.version,
          approvedAt: new Date(),
        },
        tx,
      );
    } else {
      await this.reviews.setCaseReview(
        locked.id,
        { reviewStatus: TestCaseReviewStatus.changes_requested },
        tx,
      );
    }
    await this.record(tx, round.id, `${locked.key} review closed: ${outcome.replace('_', ' ')}`, {
      testCaseId: locked.id,
      version: round.version,
      reviewStatus: { from: 'in_review', to: outcome },
    });
    const author = (await this.reviews.versionAuthor(locked.id, round.version, tx))?.authorId;
    const recipients = [
      ...new Set(
        [round.submittedById, author].filter((id): id is string => typeof id === 'string'),
      ),
    ].filter((id) => id !== actorUserId);
    return {
      organizationId: locked.organizationId,
      projectId: locked.projectId,
      testCaseId: locked.id,
      reviewId: round.id,
      version: round.version,
      outcome,
      recipientUserIds: recipients,
      actorUserId,
      comment,
    };
  }

  private async assertReviewers(
    projectId: string,
    reviewerIds: readonly string[],
    excluded: ReadonlyArray<string | null>,
  ): Promise<void> {
    if (reviewerIds.some((reviewerId) => excluded.includes(reviewerId))) {
      throw new ValidationError('The submitter or author of a version cannot review it');
    }
    const members = await this.reviews.members(reviewerIds);
    for (const reviewerId of reviewerIds) {
      const member = members.find((entry) => entry.userId === reviewerId);
      if (
        member === undefined ||
        !(await this.access.memberHasPermission(
          projectId,
          reviewerId,
          member.role,
          'test_design.approve',
        ))
      ) {
        throw new ValidationError(
          'Every reviewer must have access to the project and may approve test cases',
        );
      }
    }
  }

  private async requireCase(id: string): Promise<TestCase> {
    const testCase = await this.cases.findCaseById(id);
    if (testCase === null) {
      throw new NotFoundError('Test case');
    }
    await this.access.assertRouteAccess(testCase.projectId, 'Test case');
    return testCase;
  }

  private async lock(
    id: string,
    expectedVersion: number | undefined,
    tx: PrismaTransaction,
  ): Promise<TestCase> {
    const locked = await this.cases.lockCase(id, tx);
    if (locked === null) {
      throw new NotFoundError('Test case');
    }
    if (locked.archivedAt !== null) {
      throw new ConflictError('An archived test case is read-only. Restore it first.');
    }
    if (expectedVersion !== undefined && expectedVersion !== locked.version) {
      throw new ConflictError(
        `Test case ${locked.key} changed (version ${locked.version}); reload and retry`,
      );
    }
    return locked;
  }

  private async requireOpenRound(id: string, tx: PrismaTransaction): Promise<RoundWithRelations> {
    const round = await this.reviews.openRound(id, tx);
    if (round === null) {
      throw new ConflictError('This test case has no open review');
    }
    return round;
  }

  private record(
    tx: PrismaTransaction,
    entityId: string,
    summary: string,
    changes: Prisma.InputJsonObject,
  ): Promise<unknown> {
    return this.audit.record(
      { action: AuditAction.update, entityType: ENTITY, entityId, summary, changes },
      tx,
    );
  }
}

function toRoundView(round: RoundWithRelations): TestCaseReviewRoundView {
  return {
    id: round.id,
    version: round.version,
    status: round.status,
    note: round.note,
    submittedBy: round.submittedBy,
    submittedAt: round.submittedAt.toISOString(),
    closedAt: round.closedAt?.toISOString() ?? null,
    approvalMode: round.approvalMode as TestCaseApprovalMode,
    requiredApprovals: round.requiredApprovals,
    reviewers: round.reviewers.map((reviewer) => ({
      user: reviewer.user,
      decision: reviewer.decision,
      comment: reviewer.comment,
      decidedAt: reviewer.decidedAt?.toISOString() ?? null,
      removedAt: reviewer.removedAt?.toISOString() ?? null,
    })),
    comments: round.comments.map((comment) => ({
      id: comment.id,
      author: comment.author,
      body: comment.body,
      createdAt: comment.createdAt.toISOString(),
    })),
  };
}

/** A minimum-approvals round needs at least that many reviewers to be closable. */
function assertEnoughReviewers(
  mode: TestCaseApprovalMode,
  requiredApprovals: number,
  reviewers: number,
): void {
  if (mode === 'minimum' && reviewers < requiredApprovals) {
    throw new ValidationError(
      `This project needs ${requiredApprovals} approvals: choose at least ${requiredApprovals} reviewers`,
    );
  }
}
