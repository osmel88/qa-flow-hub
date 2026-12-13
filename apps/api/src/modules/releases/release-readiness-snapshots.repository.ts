import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService, PrismaTransaction } from '../../database/prisma.service';
import { TenantAwareRepository } from '../../database/tenant-aware.repository';
import { TenantContextService } from '../../database/tenant-context.service';

const SUMMARY = {
  id: true,
  releaseId: true,
  trigger: true,
  decision: true,
  releaseStatus: true,
  blockers: true,
  warnings: true,
  schemaVersion: true,
  capturedAt: true,
  capturedById: true,
  capturedByName: true,
} as const;

/** Readiness snapshots (S8-F2): insert and read only; the table refuses UPDATE. */
@Injectable()
export class ReleaseReadinessSnapshotsRepository extends TenantAwareRepository {
  constructor(db: PrismaService, tenant: TenantContextService) {
    super(db, tenant);
  }

  create(
    data: Omit<Prisma.ReleaseReadinessSnapshotUncheckedCreateInput, 'organizationId'>,
    tx: PrismaTransaction,
  ) {
    return tx.releaseReadinessSnapshot.create({
      data: { ...data, organizationId: this.organizationId },
      select: { id: true },
    });
  }

  list(releaseId: string) {
    return this.prisma.releaseReadinessSnapshot.findMany({
      where: this.scope({ releaseId }),
      orderBy: [{ capturedAt: 'desc' }, { id: 'desc' }],
      select: SUMMARY,
      take: 200,
    });
  }

  find(releaseId: string, id: string) {
    return this.prisma.releaseReadinessSnapshot.findFirst({
      where: this.scope({ releaseId, id }),
    });
  }

  userName(id: string, tx: PrismaTransaction) {
    return tx.user.findFirst({ where: { id }, select: { fullName: true } });
  }
}
