import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService, PrismaTransaction } from '../../database/prisma.service';
import { TenantAwareRepository } from '../../database/tenant-aware.repository';
import { TenantContextService } from '../../database/tenant-context.service';

/** Reads for coverage gap detection (S7-F11); every query is tenant-scoped. */
@Injectable()
export class CoverageGapsRepository extends TenantAwareRepository {
  constructor(prisma: PrismaService, tenant: TenantContextService) {
    super(prisma, tenant);
  }

  project(projectId: string) {
    return this.prisma.project.findFirst({
      where: this.scope({ id: projectId }),
      select: { id: true, key: true, name: true },
    });
  }

  requirements(projectId: string) {
    return this.prisma.requirement.findMany({
      where: this.scope({ projectId, deletedAt: null, status: { not: 'obsolete' as const } }),
      select: { id: true, key: true, title: true, status: true },
      orderBy: { key: 'asc' },
    });
  }

  workItems(projectId: string) {
    return this.prisma.workItem.findMany({
      where: this.scope({ projectId, deletedAt: null }),
      select: { id: true, key: true, title: true, status: true, releaseId: true },
      orderBy: { key: 'asc' },
    });
  }

  /** Every case, archived ones included: "only archived cases" is a reason of its own. */
  testCases(projectId: string) {
    return this.prisma.testCase.findMany({
      where: this.scope({ projectId }),
      select: {
        id: true,
        key: true,
        title: true,
        status: true,
        archivedAt: true,
        version: true,
        reviewStatus: true,
        approvedVersion: true,
        suiteId: true,
      },
      orderBy: { key: 'asc' },
    });
  }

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

  workItemCaseLinks(projectId: string) {
    return this.prisma.workItemTestCase.findMany({
      where: this.scope({ projectId }),
      select: { workItemId: true, testCaseId: true },
    });
  }

  /** Executed results, newest first; `runIds` limits them to a scope's runs. */
  results(projectId: string, runIds: string[] | null) {
    return this.prisma.testResult.findMany({
      where: this.scope({
        status: { not: 'untested' as const },
        testRun: {
          projectId,
          deletedAt: null,
          ...(runIds === null ? {} : { id: { in: runIds } }),
        },
      }),
      select: { status: true, executedAt: true, testRunCase: { select: { testCaseId: true } } },
      orderBy: [{ executedAt: 'desc' }, { id: 'desc' }],
    });
  }

  release(projectId: string, id: string) {
    return this.prisma.release.findFirst({
      where: this.scope({ projectId, id }),
      select: { id: true },
    });
  }

  plan(projectId: string, id: string) {
    return this.prisma.testPlan.findFirst({
      where: this.scope({ projectId, id }),
      select: { id: true, frozenAt: true, scopeVersion: true, releaseId: true },
    });
  }

  cycle(projectId: string, id: string) {
    return this.prisma.testCycle.findFirst({
      where: this.scope({ projectId, id }),
      select: { id: true, frozenAt: true, testPlanId: true },
    });
  }

  environment(projectId: string, id: string) {
    return this.prisma.environment.findFirst({
      where: this.scope({ projectId, id }),
      select: { id: true, name: true },
    });
  }

  async runIds(where: Prisma.TestRunWhereInput): Promise<string[]> {
    const rows = await this.prisma.testRun.findMany({
      where: this.scope({ ...where, deletedAt: null }),
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  async planRunIds(planId: string): Promise<string[]> {
    const rows = await this.prisma.testPlanRun.findMany({
      where: this.scope({ planId }),
      select: { testRunId: true },
    });
    return rows.map((row) => row.testRunId);
  }

  async cycleRunIds(where: Prisma.TestCycleRunWhereInput): Promise<string[]> {
    const rows = await this.prisma.testCycleRun.findMany({
      where: this.scope(where),
      select: { testRunId: true },
    });
    return rows.map((row) => row.testRunId);
  }

  /** Cases of a plan: its frozen scope once started, otherwise its live links. */
  async planCaseIds(plan: { id: string; frozenAt: Date | null; scopeVersion: number }) {
    if (plan.frozenAt !== null) {
      const rows = await this.prisma.testPlanScopeItem.findMany({
        where: this.scope({ planId: plan.id, scopeVersion: plan.scopeVersion }),
        select: { testCaseId: true },
      });
      return rows.map((row) => row.testCaseId);
    }
    const [direct, suites] = await Promise.all([
      this.prisma.testPlanCase.findMany({
        where: this.scope({ planId: plan.id }),
        select: { testCaseId: true },
      }),
      this.prisma.testPlanSuite.findMany({
        where: this.scope({ planId: plan.id }),
        select: { suiteId: true },
      }),
    ]);
    const suiteCases = await this.prisma.testCase.findMany({
      where: this.scope({ suiteId: { in: suites.map((row) => row.suiteId) }, archivedAt: null }),
      select: { id: true },
    });
    return [...direct.map((row) => row.testCaseId), ...suiteCases.map((row) => row.id)];
  }

  async runCaseIds(runIds: string[]): Promise<string[]> {
    const rows = await this.prisma.testRunCase.findMany({
      where: this.scope({ testRunId: { in: runIds } }),
      select: { testCaseId: true },
    });
    return rows.map((row) => row.testCaseId);
  }

  async cycleCaseIds(cycleId: string) {
    const rows = await this.prisma.testCycleScopeItem.findMany({
      where: this.scope({ cycleId }),
      select: { testCaseId: true },
    });
    return rows.map((row) => row.testCaseId);
  }

  setting(projectId: string, tx?: PrismaTransaction) {
    return (tx ?? this.prisma).coverageGapSetting.findFirst({ where: this.scope({ projectId }) });
  }

  async upsertSetting(
    projectId: string,
    data: {
      recentExecutionDays: number;
      blockedCountsAsEvidence: boolean;
      unapprovedCountsAsCoverage: boolean;
    },
    userId: string,
    tx: PrismaTransaction,
  ): Promise<void> {
    await tx.coverageGapSetting.upsert({
      where: { projectId },
      create: { organizationId: this.organizationId, projectId, ...data, updatedById: userId },
      update: { ...data, updatedById: userId },
    });
  }

  /** Non-revoked acceptances of a project, newest first (active and expired). */
  acceptances(projectId: string, tx?: PrismaTransaction) {
    return (tx ?? this.prisma).coverageGapAcceptance.findMany({
      where: this.scope({ projectId, revokedAt: null }),
      orderBy: { acceptedAt: 'desc' },
    });
  }

  acceptanceHistory(projectId: string, gapId?: string) {
    return this.prisma.coverageGapAcceptance.findMany({
      where: this.scope({ projectId, ...(gapId === undefined ? {} : { gapId }) }),
      orderBy: { acceptedAt: 'desc' },
      take: 500,
    });
  }

  acceptance(projectId: string, id: string, tx?: PrismaTransaction) {
    return (tx ?? this.prisma).coverageGapAcceptance.findFirst({
      where: this.scope({ projectId, id }),
    });
  }

  createAcceptance(
    data: {
      projectId: string;
      gapId: string;
      gapType: string;
      entityType: string;
      entityId: string;
      justification: string;
      acceptedById: string;
      expiresAt: Date | null;
    },
    tx: PrismaTransaction,
  ) {
    return tx.coverageGapAcceptance.create({
      data: { ...data, organizationId: this.organizationId },
    });
  }

  revokeAcceptance(id: string, userId: string, at: Date, tx: PrismaTransaction) {
    return tx.coverageGapAcceptance.updateMany({
      where: this.scope({ id, revokedAt: null }),
      data: { revokedAt: at, revokedById: userId },
    });
  }

  /** Gap history (S8-F2): append-only; an `expired` event is written once per acceptance. */
  async addEvents(
    rows: Array<Omit<Prisma.CoverageGapEventCreateManyInput, 'organizationId'>>,
    tx?: PrismaTransaction,
  ): Promise<void> {
    if (rows.length === 0) return;
    await (tx ?? this.prisma).coverageGapEvent.createMany({
      data: rows.map((row) => ({ ...row, organizationId: this.organizationId })),
      skipDuplicates: true,
    });
  }

  latestEvent(projectId: string, gapId: string) {
    return this.prisma.coverageGapEvent.findFirst({
      where: this.scope({ projectId, gapId }),
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
    });
  }

  users(ids: string[]) {
    return this.prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, fullName: true },
    });
  }
}
