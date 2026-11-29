import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { RiskEntityType } from '@qa-flow-hub/shared';
import { PrismaService } from '../../database/prisma.service';
import { TenantAwareRepository } from '../../database/tenant-aware.repository';
import { TenantContextService } from '../../database/tenant-context.service';

export interface RiskEntityRow {
  id: string;
  projectId: string;
  key: string;
  title: string;
  priority: string;
  updatedAt: Date;
}

const ENTITY_SELECT = {
  id: true,
  projectId: true,
  key: true,
  title: true,
  priority: true,
  updatedAt: true,
} as const;

const ASSESSMENT_INCLUDE = {
  updatedBy: { select: { id: true, fullName: true } },
} satisfies Prisma.RiskAssessmentInclude;

export type AssessmentRow = Prisma.RiskAssessmentGetPayload<{ include: typeof ASSESSMENT_INCLUDE }>;

/**
 * Reads for risk-based testing (S7-F9). Every query is tenant-scoped and
 * restricted to one project; the derived facts come from existing tables.
 */
@Injectable()
export class RiskRepository extends TenantAwareRepository {
  constructor(db: PrismaService, tenant: TenantContextService) {
    super(db, tenant);
  }

  /** Live items of one type; `id` narrows to one item (any project of the tenant). */
  entities(
    type: RiskEntityType,
    where: { projectId?: string; id?: string },
  ): Promise<RiskEntityRow[]> {
    const base = this.scope({ ...where, deletedAt: null });
    switch (type) {
      case 'requirement':
        return this.prisma.requirement.findMany({
          where: { ...base, status: { not: 'obsolete' } },
          select: ENTITY_SELECT,
          orderBy: { key: 'asc' },
        });
      case 'work_item':
        return this.prisma.workItem.findMany({
          where: base,
          select: ENTITY_SELECT,
          orderBy: { key: 'asc' },
        });
      case 'test_case':
        return this.prisma.testCase.findMany({
          where: { ...base, archivedAt: null },
          select: ENTITY_SELECT,
          orderBy: { key: 'asc' },
        });
    }
  }

  /** Requirement → test case traceability links of the given requirements. */
  requirementCaseLinks(requirementIds: string[]) {
    return this.prisma.traceabilityLink.findMany({
      where: this.scope({
        sourceType: 'requirement' as const,
        sourceId: { in: requirementIds },
        targetType: 'test_case' as const,
      }),
      select: { sourceId: true, targetId: true },
    });
  }

  requirementWorkItemLinks(projectId: string) {
    return this.prisma.requirementWorkItemLink.findMany({
      where: this.scope({ projectId }),
      select: { requirementId: true, workItemId: true },
    });
  }

  defects(projectId: string) {
    return this.prisma.defect.findMany({
      where: this.scope({ projectId, deletedAt: null, testCaseId: { not: null } }),
      select: { testCaseId: true, severity: true, status: true, createdAt: true },
    });
  }

  /** Executed results of the project's cases, newest first (runs not deleted). */
  executedResults(projectId: string) {
    return this.prisma.testResult.findMany({
      where: this.scope({
        status: { not: 'untested' as const },
        testRun: { projectId, deletedAt: null },
      }),
      select: { status: true, executedAt: true, testRunCase: { select: { testCaseId: true } } },
      orderBy: [{ executedAt: 'desc' }, { id: 'desc' }],
    });
  }

  releaseWorkItemIds(projectId: string, releaseId: string) {
    return this.prisma.workItem
      .findMany({
        where: this.scope({ projectId, releaseId, deletedAt: null }),
        select: { id: true },
      })
      .then((rows) => rows.map((row) => row.id));
  }

  assessments(projectId: string, type?: RiskEntityType, entityId?: string) {
    return this.prisma.riskAssessment.findMany({
      where: this.scope({
        projectId,
        ...(type === undefined ? {} : { entityType: type }),
        ...(entityId === undefined ? {} : { entityId }),
      }),
      include: ASSESSMENT_INCLUDE,
    });
  }

  upsert(
    key: { projectId: string; entityType: RiskEntityType; entityId: string },
    data: {
      impact?: number | null;
      probability?: number | null;
      manualLevel?: string | null;
      rationale?: string | null;
      updatedById: string;
    },
    tx: Prisma.TransactionClient,
  ) {
    return tx.riskAssessment.upsert({
      where: { projectId_entityType_entityId: key },
      create: { ...key, ...data, organizationId: this.organizationId },
      update: data,
      include: ASSESSMENT_INCLUDE,
    });
  }
}
