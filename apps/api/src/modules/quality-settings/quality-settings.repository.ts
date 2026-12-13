import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService, PrismaTransaction } from '../../database/prisma.service';
import { TenantAwareRepository } from '../../database/tenant-aware.repository';
import { TenantContextService } from '../../database/tenant-context.service';

const INCLUDE = { updatedBy: { select: { id: true, fullName: true } } } as const;

/** The per-project quality settings row (S8-F3); every query is tenant-scoped. */
@Injectable()
export class QualitySettingsRepository extends TenantAwareRepository {
  constructor(prisma: PrismaService, tenant: TenantContextService) {
    super(prisma, tenant);
  }

  find(projectId: string, tx?: PrismaTransaction) {
    return (tx ?? this.prisma).projectQualitySetting.findFirst({
      where: this.scope({ projectId }),
      include: INCLUDE,
    });
  }

  /** First save: version 1. A concurrent first save fails on the unique project. */
  async create(
    projectId: string,
    config: Prisma.InputJsonValue,
    updatedById: string,
    tx: PrismaTransaction,
  ): Promise<void> {
    await tx.projectQualitySetting.create({
      data: { organizationId: this.organizationId, projectId, config, updatedById, version: 1 },
    });
  }

  /** Compare-and-set on `version`; false when somebody saved in between. */
  async update(
    projectId: string,
    expectedVersion: number,
    config: Prisma.InputJsonValue,
    updatedById: string,
    tx: PrismaTransaction,
  ): Promise<boolean> {
    const { count } = await tx.projectQualitySetting.updateMany({
      where: this.scope({ projectId, version: expectedVersion }),
      data: { config, updatedById, version: { increment: 1 } },
    });
    return count === 1;
  }

  /** A live (not archived, not deleted) environment of the project. */
  environment(projectId: string, id: string, tx?: PrismaTransaction) {
    return (tx ?? this.prisma).environment.findFirst({
      where: this.scope({ projectId, id, deletedAt: null, archivedAt: null }),
      select: { id: true, name: true },
    });
  }
}
