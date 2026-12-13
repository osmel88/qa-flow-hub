import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { RiskEntityType } from '@qa-flow-hub/shared';
import { PrismaService, PrismaTransaction } from '../../database/prisma.service';
import { TenantAwareRepository } from '../../database/tenant-aware.repository';
import { TenantContextService } from '../../database/tenant-context.service';

export interface RiskEntityRow {
  id: string;
  projectId: string;
  key: string;
  title: string;
  priority: string;
  updatedAt: Date;
  /** Test cases only (S7-F10 review signal). */
  version?: number;
  reviewStatus?: 'draft' | 'in_review' | 'approved' | 'changes_requested';
  approvedVersion?: number | null;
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
          select: { ...ENTITY_SELECT, version: true, reviewStatus: true, approvedVersion: true },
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

  // --- S7-F9 debt fix --------------------------------------------------------

  /** Test cases linked straight to the project's work items. */
  workItemCaseLinks(projectId: string) {
    return this.prisma.workItemTestCase.findMany({
      where: this.scope({ projectId }),
      select: { workItemId: true, testCaseId: true },
    });
  }

  settings(projectId: string) {
    return this.prisma.riskSetting.findFirst({
      where: this.scope({ projectId }),
      include: { updatedBy: { select: { id: true, fullName: true } } },
    });
  }

  upsertSettings(
    projectId: string,
    config: Prisma.InputJsonValue,
    updatedById: string,
    tx: Prisma.TransactionClient,
  ) {
    return tx.riskSetting.upsert({
      where: { projectId },
      create: { projectId, config, updatedById, organizationId: this.organizationId },
      update: { config, updatedById },
      include: { updatedBy: { select: { id: true, fullName: true } } },
    });
  }

  /** Every version of the requirements that got a new version since `since`. */
  requirementVersionsSince(requirementIds: string[], since: Date) {
    if (requirementIds.length === 0) return Promise.resolve([]);
    return this.prisma.requirementVersion.findMany({
      where: this.scope({
        requirementId: { in: requirementIds },
        requirement: { versions: { some: { changedAt: { gte: since }, version: { gt: 1 } } } },
      }),
      select: { requirementId: true, version: true, snapshot: true, changedAt: true },
      orderBy: [{ requirementId: 'asc' }, { version: 'asc' }],
    });
  }

  /** Content versions after the first one (edits and restores) since `since`. */
  testCaseVersionsSince(projectId: string, since: Date) {
    return this.prisma.testCaseVersion.findMany({
      where: this.scope({ projectId, version: { gt: 1 }, createdAt: { gte: since } }),
      select: { testCaseId: true, createdAt: true },
    });
  }

  /** Audited work item updates since `since`; `changes` holds the changed fields. */
  workItemEditsSince(workItemIds: string[], since: Date) {
    if (workItemIds.length === 0) return Promise.resolve([]);
    return this.prisma.auditLog.findMany({
      where: this.scope({
        entityType: 'WorkItem',
        action: 'update' as const,
        entityId: { in: workItemIds },
        createdAt: { gte: since },
      }),
      select: { entityId: true, changes: true, createdAt: true },
    });
  }

  /** Development artifacts (commits, PRs, builds…) linked to the project's work items. */
  workItemDevelopmentSince(projectId: string, since: Date) {
    return this.prisma.workItemDevelopmentLink.findMany({
      where: this.scope({
        projectId,
        OR: [
          { artifact: { occurredAt: { gte: since } } },
          { artifact: { occurredAt: null }, createdAt: { gte: since } },
        ],
      }),
      select: { workItemId: true, createdAt: true, artifact: { select: { occurredAt: true } } },
    });
  }

  /** Latest snapshot per item of a project (model query, so it runs under the tenant context). */
  latestSnapshots(projectId: string, tx?: PrismaTransaction) {
    return (tx ?? this.prisma).riskSnapshot.findMany({
      where: this.scope({ projectId }),
      distinct: ['entityType', 'entityId'],
      select: { entityType: true, entityId: true, score: true, level: true, computedLevel: true },
      orderBy: [{ entityType: 'asc' }, { entityId: 'asc' }, { recordedAt: 'desc' }, { id: 'desc' }],
    });
  }

  async addSnapshots(
    projectId: string,
    rows: Array<{
      entityType: string;
      entityId: string;
      score: number;
      level: string;
      computedLevel: string;
      factors: Prisma.InputJsonValue;
    }>,
    config: Prisma.InputJsonValue,
    recordedAt: Date,
    tx?: PrismaTransaction,
  ): Promise<void> {
    if (rows.length === 0) return;
    await (tx ?? this.prisma).riskSnapshot.createMany({
      data: rows.map((row) => ({
        ...row,
        config,
        projectId,
        recordedAt,
        organizationId: this.organizationId,
      })),
    });
  }

  history(projectId: string, entityType: RiskEntityType, entityId: string, since: Date) {
    return this.prisma.riskSnapshot.findMany({
      where: this.scope({ projectId, entityType, entityId, recordedAt: { gte: since } }),
      select: { recordedAt: true, score: true, level: true, computedLevel: true, factors: true },
      orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }],
    });
  }

  /** Snapshots of a project ordered by time (the trend replays them). */
  snapshots(projectId: string) {
    return this.prisma.riskSnapshot.findMany({
      where: this.scope({ projectId }),
      select: { entityType: true, entityId: true, level: true, recordedAt: true },
      orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }],
    });
  }

  /** Release of a plan or cycle (null when none). */
  async scopeRelease(type: 'test_plan' | 'test_cycle', id: string): Promise<string | null> {
    const row =
      type === 'test_plan'
        ? await this.prisma.testPlan.findFirst({
            where: this.scope({ id }),
            select: { releaseId: true },
          })
        : await this.prisma.testCycle.findFirst({
            where: this.scope({ id }),
            select: { releaseId: true },
          });
    return row?.releaseId ?? null;
  }
}
