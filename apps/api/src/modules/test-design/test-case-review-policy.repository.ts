import { Injectable } from '@nestjs/common';
import { PrismaService, PrismaTransaction } from '../../database/prisma.service';
import { TenantAwareRepository } from '../../database/tenant-aware.repository';
import { TenantContextService } from '../../database/tenant-context.service';

/** Review policy rows and the review state of cases checked against it (S7-F10 debt). */
@Injectable()
export class TestCaseReviewPolicyRepository extends TenantAwareRepository {
  constructor(prisma: PrismaService, tenant: TenantContextService) {
    super(prisma, tenant);
  }

  setting(projectId: string, tx?: PrismaTransaction) {
    return (tx ?? this.prisma).testCaseReviewSetting.findFirst({
      where: this.scope({ projectId }),
    });
  }

  async upsertSetting(
    projectId: string,
    data: {
      reviewRequired: boolean;
      approvalMode: string;
      requiredApprovals: number;
      selfApproval: string;
    },
    userId: string,
    tx: PrismaTransaction,
  ): Promise<void> {
    await tx.testCaseReviewSetting.upsert({
      where: { projectId },
      create: { organizationId: this.organizationId, projectId, ...data, updatedById: userId },
      update: { ...data, updatedById: userId },
    });
  }

  reviewStates(projectId: string, testCaseIds: readonly string[], tx?: PrismaTransaction) {
    return (tx ?? this.prisma).testCase.findMany({
      where: this.scope({ projectId, id: { in: [...testCaseIds] } }),
      select: { id: true, key: true, version: true, reviewStatus: true, approvedVersion: true },
      orderBy: { key: 'asc' },
    });
  }

  runCaseIds(testRunId: string, tx: PrismaTransaction) {
    return tx.testRunCase.findMany({
      where: this.scope({ testRunId }),
      select: { testCaseId: true },
      distinct: ['testCaseId'],
    });
  }

  /** Whether a run belongs to a plan (cycle runs always do): that makes it controlled. */
  async runIsControlled(testRunId: string, tx: PrismaTransaction): Promise<boolean> {
    return (await tx.testPlanRun.count({ where: this.scope({ testRunId }) })) > 0;
  }
}
