import { Injectable } from '@nestjs/common';
import { CLOSED_DEFECT_STATUSES } from '@qa-flow-hub/shared';
import {
  Requirement,
  RequirementLinkType,
  RequirementWorkItemLink,
  WorkItem,
} from '@prisma/client';
import { PrismaService, PrismaTransaction } from '../../database/prisma.service';
import { TenantAwareRepository } from '../../database/tenant-aware.repository';
import { TenantContextService } from '../../database/tenant-context.service';

export type LinkWithWorkItem = RequirementWorkItemLink & { workItem: WorkItem };
export type LinkWithRequirement = RequirementWorkItemLink & { requirement: Requirement };

interface LockedRow {
  id: string;
  projectId: string;
  key: string;
}

/** Requirement ↔ work item links (S4-F4). Deleted ends are never returned. */
@Injectable()
export class RequirementLinksRepository extends TenantAwareRepository {
  constructor(prisma: PrismaService, tenant: TenantContextService) {
    super(prisma, tenant);
  }

  /**
   * Share-locks a live requirement until the caller commits, so a concurrent
   * soft delete waits for the link (or the link sees the delete and fails).
   */
  async lockRequirement(id: string, tx: PrismaTransaction): Promise<LockedRow | null> {
    const rows = await tx.$queryRaw<LockedRow[]>`
      SELECT "id", "projectId", "key" FROM "requirements"
      WHERE "id" = ${id} AND "organizationId" = ${this.organizationId} AND "deletedAt" IS NULL
      FOR SHARE
    `;
    return rows[0] ?? null;
  }

  async lockWorkItem(id: string, tx: PrismaTransaction): Promise<LockedRow | null> {
    const rows = await tx.$queryRaw<LockedRow[]>`
      SELECT "id", "projectId", "key" FROM "work_items"
      WHERE "id" = ${id} AND "organizationId" = ${this.organizationId} AND "deletedAt" IS NULL
      FOR SHARE
    `;
    return rows[0] ?? null;
  }

  /** Inserts unless the link exists; true when a row was created. */
  async insert(
    data: {
      projectId: string;
      requirementId: string;
      workItemId: string;
      linkType: RequirementLinkType;
      createdById: string;
    },
    tx: PrismaTransaction,
  ): Promise<boolean> {
    const { count } = await tx.requirementWorkItemLink.createMany({
      data: [{ ...data, organizationId: this.organizationId }],
      skipDuplicates: true,
    });
    return count === 1;
  }

  find(
    requirementId: string,
    workItemId: string,
    linkType: RequirementLinkType,
    tx: PrismaTransaction,
  ): Promise<RequirementWorkItemLink | null> {
    return tx.requirementWorkItemLink.findFirst({
      where: { organizationId: this.organizationId, requirementId, workItemId, linkType },
    });
  }

  async remove(
    requirementId: string,
    workItemId: string,
    linkType: RequirementLinkType,
    tx: PrismaTransaction,
  ): Promise<string | null> {
    const existing = await this.find(requirementId, workItemId, linkType, tx);
    if (existing === null) {
      return null;
    }
    const { count } = await tx.requirementWorkItemLink.deleteMany({
      where: { organizationId: this.organizationId, id: existing.id },
    });
    return count === 1 ? existing.id : null;
  }

  /** Links of these requirements to live work items, in backlog order. */
  forRequirements(requirementIds: readonly string[]): Promise<LinkWithWorkItem[]> {
    if (requirementIds.length === 0) {
      return Promise.resolve([]);
    }
    return this.prisma.requirementWorkItemLink.findMany({
      where: {
        organizationId: this.organizationId,
        requirementId: { in: [...requirementIds] },
        workItem: { deletedAt: null },
      },
      include: { workItem: true },
      orderBy: [{ workItem: { rank: 'asc' } }, { id: 'asc' }],
    });
  }

  /** Every link of a project to live work items and live requirements. */
  forProject(projectId: string): Promise<LinkWithWorkItem[]> {
    return this.prisma.requirementWorkItemLink.findMany({
      where: {
        organizationId: this.organizationId,
        projectId,
        workItem: { deletedAt: null },
        requirement: { deletedAt: null },
      },
      include: { workItem: true },
      orderBy: [{ workItem: { rank: 'asc' } }, { id: 'asc' }],
    });
  }

  forWorkItem(workItemId: string): Promise<LinkWithRequirement[]> {
    return this.prisma.requirementWorkItemLink.findMany({
      where: {
        organizationId: this.organizationId,
        workItemId,
        requirement: { deletedAt: null },
      },
      include: { requirement: true },
      orderBy: [{ requirement: { key: 'asc' } }],
    });
  }

  async lockTestCase(id: string, tx: PrismaTransaction): Promise<LockedRow | null> {
    const rows = await tx.$queryRaw<LockedRow[]>`
      SELECT "id", "projectId", "key" FROM "test_cases"
      WHERE "id" = ${id} AND "organizationId" = ${this.organizationId}
        AND "deletedAt" IS NULL AND "archivedAt" IS NULL
      FOR SHARE
    `;
    return rows[0] ?? null;
  }

  /** Inserts unless the work item ↔ test case link exists; true when a row was created. */
  async insertTestCase(
    data: { projectId: string; workItemId: string; testCaseId: string; createdById: string },
    tx: PrismaTransaction,
  ): Promise<boolean> {
    const { count } = await tx.workItemTestCase.createMany({
      data: [{ ...data, organizationId: this.organizationId }],
      skipDuplicates: true,
    });
    return count === 1;
  }

  findTestCaseLink(workItemId: string, testCaseId: string, tx: PrismaTransaction) {
    return tx.workItemTestCase.findFirst({
      where: { organizationId: this.organizationId, workItemId, testCaseId },
    });
  }

  async removeTestCase(
    workItemId: string,
    testCaseId: string,
    tx: PrismaTransaction,
  ): Promise<string | null> {
    const existing = await this.findTestCaseLink(workItemId, testCaseId, tx);
    if (existing === null) {
      return null;
    }
    const { count } = await tx.workItemTestCase.deleteMany({
      where: { organizationId: this.organizationId, id: existing.id },
    });
    return count === 1 ? existing.id : null;
  }

  /** Live test cases linked directly to a work item, by key. */
  testCasesOf(workItemId: string) {
    return this.prisma.workItemTestCase.findMany({
      where: {
        organizationId: this.organizationId,
        workItemId,
        testCase: { deletedAt: null, archivedAt: null },
      },
      include: { testCase: { select: { id: true, key: true, title: true, priority: true } } },
      orderBy: { testCase: { key: 'asc' } },
    });
  }

  /** Newest executed result of each run case of `testCaseIds` in live runs of the project. */
  latestResultsOf(projectId: string, testCaseIds: readonly string[]) {
    return this.prisma.testRunCase.findMany({
      where: this.scope({
        testCaseId: { in: [...testCaseIds] },
        testRun: { projectId, deletedAt: null },
      }),
      select: {
        testCaseId: true,
        testRun: { select: { id: true, name: true } },
        results: {
          where: { status: { not: 'untested' as const } },
          select: { id: true, status: true, executedAt: true },
          orderBy: [{ executedAt: 'desc' }, { id: 'desc' }],
          take: 1,
        },
      },
    });
  }

  /** Outstanding defects raised against `testCaseIds`, oldest first. */
  openDefectsOf(projectId: string, testCaseIds: readonly string[]) {
    return this.prisma.defect.findMany({
      where: this.scope({
        projectId,
        deletedAt: null,
        testCaseId: { in: [...testCaseIds] },
        status: { notIn: [...CLOSED_DEFECT_STATUSES] },
      }),
      select: { id: true, key: true, title: true, status: true, severity: true, testCaseId: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }
}
