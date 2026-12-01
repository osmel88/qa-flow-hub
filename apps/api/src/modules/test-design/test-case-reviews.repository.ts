import { Injectable } from '@nestjs/common';
import { Prisma, TestCaseReviewDecision, TestCaseReviewRoundStatus } from '@prisma/client';
import { PrismaService, PrismaTransaction } from '../../database/prisma.service';
import { TenantAwareRepository } from '../../database/tenant-aware.repository';
import { TenantContextService } from '../../database/tenant-context.service';

const USER = { select: { id: true, fullName: true, email: true } } as const;

export const ROUND_RELATIONS = {
  submittedBy: USER,
  reviewers: { orderBy: { createdAt: 'asc' }, include: { user: USER } },
  comments: { orderBy: { createdAt: 'asc' }, include: { author: USER } },
} satisfies Prisma.TestCaseReviewInclude;

export type RoundWithRelations = Prisma.TestCaseReviewGetPayload<{
  include: typeof ROUND_RELATIONS;
}>;

/** Review rounds, reviewers and comments of test cases (S7-F10). */
@Injectable()
export class TestCaseReviewsRepository extends TenantAwareRepository {
  constructor(prisma: PrismaService, tenant: TenantContextService) {
    super(prisma, tenant);
  }

  rounds(testCaseId: string, tx?: PrismaTransaction): Promise<RoundWithRelations[]> {
    return (tx ?? this.prisma).testCaseReview.findMany({
      where: this.scope({ testCaseId }),
      include: ROUND_RELATIONS,
      orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
    });
  }

  openRound(testCaseId: string, tx: PrismaTransaction): Promise<RoundWithRelations | null> {
    return tx.testCaseReview.findFirst({
      where: this.scope({ testCaseId, status: TestCaseReviewRoundStatus.open }),
      include: ROUND_RELATIONS,
    });
  }

  createRound(
    data: {
      projectId: string;
      testCaseId: string;
      version: number;
      note: string | null;
      submittedById: string;
      approvalMode: string;
      requiredApprovals: number;
    },
    reviewerIds: readonly string[],
    tx: PrismaTransaction,
  ) {
    return tx.testCaseReview.create({
      data: {
        organizationId: this.organizationId,
        ...data,
        reviewers: {
          create: reviewerIds.map((userId) => ({ organizationId: this.organizationId, userId })),
        },
      },
    });
  }

  closeRound(id: string, status: TestCaseReviewRoundStatus, tx: PrismaTransaction) {
    return tx.testCaseReview.update({ where: { id }, data: { status, closedAt: new Date() } });
  }

  /** Re-activates a removed reviewer or adds a new one; keeps earlier rows. */
  async addReviewer(reviewId: string, userId: string, tx: PrismaTransaction): Promise<void> {
    await tx.testCaseReviewReviewer.upsert({
      where: { reviewId_userId: { reviewId, userId } },
      create: { organizationId: this.organizationId, reviewId, userId },
      update: {
        removedAt: null,
        decision: TestCaseReviewDecision.pending,
        comment: null,
        decidedAt: null,
      },
    });
  }

  removeReviewer(id: string, tx: PrismaTransaction) {
    return tx.testCaseReviewReviewer.update({ where: { id }, data: { removedAt: new Date() } });
  }

  setDecision(
    id: string,
    decision: TestCaseReviewDecision,
    comment: string | null,
    tx: PrismaTransaction,
  ) {
    return tx.testCaseReviewReviewer.update({
      where: { id },
      data: { decision, comment, decidedAt: new Date() },
    });
  }

  addComment(reviewId: string, authorId: string, body: string, tx: PrismaTransaction) {
    return tx.testCaseReviewComment.create({
      data: { organizationId: this.organizationId, reviewId, authorId, body },
    });
  }

  setCaseReview(
    testCaseId: string,
    data: Pick<Prisma.TestCaseUpdateInput, 'reviewStatus' | 'approvedVersion' | 'approvedAt'>,
    tx: PrismaTransaction,
  ) {
    return tx.testCase.update({ where: { id: testCaseId }, data });
  }

  versionAuthor(testCaseId: string, version: number, tx: PrismaTransaction) {
    return tx.testCaseVersion.findFirst({
      where: this.scope({ testCaseId, version }),
      select: { authorId: true },
    });
  }

  members(userIds: readonly string[]) {
    return this.prisma.organizationMember.findMany({
      where: {
        organizationId: this.organizationId,
        userId: { in: [...userIds] },
        status: 'active',
        deletedAt: null,
      },
      select: { userId: true, role: true, user: USER },
    });
  }

  allMembers() {
    return this.prisma.organizationMember.findMany({
      where: { organizationId: this.organizationId, status: 'active', deletedAt: null },
      select: { userId: true, role: true, user: USER },
      orderBy: { user: { fullName: 'asc' } },
    });
  }
}
