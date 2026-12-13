import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService, PrismaTransaction } from '../../database/prisma.service';
import { TenantAwareRepository } from '../../database/tenant-aware.repository';
import { TenantContextService } from '../../database/tenant-context.service';

export interface ClaimedHistory {
  organizationId: string;
  projectId: string;
}

export interface HistoryStateRow {
  computedAt: Date | null;
  trackedSince: Date | null;
}

const OPEN_DEFECT_STATUSES = ['open', 'triaged', 'in_progress', 'reopened'] as const;

/**
 * Storage of the history worker (S8-F2). Raw SQL only where Prisma has no
 * type (`pg_snapshot`) or for the per-project advisory lock; everything else
 * goes through the tenant-scoped client.
 */
@Injectable()
export class HistoryRepository extends TenantAwareRepository {
  constructor(
    private readonly db: PrismaService,
    tenant: TenantContextService,
  ) {
    super(db, tenant);
  }

  async snapshot(): Promise<{ snapshot: string; takenAt: Date }> {
    const rows = await this.db.$queryRaw<Array<{ snapshot: string; takenAt: Date }>>`
      SELECT pg_current_snapshot()::text AS "snapshot",
             date_trunc('milliseconds', statement_timestamp()) AS "takenAt"`;
    const row = rows[0];
    if (row === undefined) throw new Error('pg_current_snapshot() returned no row');
    return row;
  }

  /** Cross-tenant by design (SECURITY DEFINER): only keys come back. */
  claimDue(batch: number, leaseSeconds: number, maxAgeSeconds: number): Promise<ClaimedHistory[]> {
    return this.db.$queryRaw<ClaimedHistory[]>`
      SELECT "organizationId", "projectId"
      FROM claim_history_refreshes(${batch}::int, ${leaseSeconds}::int, ${maxAgeSeconds}::int)`;
  }

  /** Serializes passes of one project; released at commit. */
  async lock(projectId: string, tx: PrismaTransaction): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`history:${projectId}`}, 0))`;
  }

  state(projectId: string, tx?: PrismaTransaction): Promise<HistoryStateRow | null> {
    return (tx ?? this.prisma).projectHistoryState.findFirst({
      where: this.scope({ projectId }),
      select: { computedAt: true, trackedSince: true },
    });
  }

  async storeState(
    projectId: string,
    write: { snapshot: string; computedAt: Date; validUntil: Date | null },
    tx: PrismaTransaction,
  ): Promise<void> {
    await tx.$executeRaw`
      INSERT INTO "project_history_states" (
        "projectId", "organizationId", "snapshot", "computedAt", "validUntil", "trackedSince"
      )
      VALUES (${projectId}, ${this.organizationId}, ${write.snapshot}, ${write.computedAt},
              ${write.validUntil}, ${write.computedAt})
      ON CONFLICT ("projectId") DO UPDATE SET
        "snapshot" = EXCLUDED."snapshot",
        "computedAt" = EXCLUDED."computedAt",
        "validUntil" = EXCLUDED."validUntil",
        "trackedSince" = COALESCE("project_history_states"."trackedSince", EXCLUDED."trackedSince"),
        "leaseUntil" = NULL,
        "lastError" = NULL,
        "lastErrorAt" = NULL`;
  }

  async recordError(projectId: string, message: string): Promise<void> {
    await this.db.runInTransaction(
      (tx) => tx.$executeRaw`
      UPDATE "project_history_states"
      SET "lastError" = ${message.slice(0, 1_000)}, "lastErrorAt" = now()
      WHERE "organizationId" = ${this.organizationId} AND "projectId" = ${projectId}`,
    );
  }

  gapStates(projectId: string, tx: PrismaTransaction) {
    return tx.coverageGapState.findMany({ where: this.scope({ projectId }) });
  }

  async replaceGapStates(
    projectId: string,
    rows: Array<Omit<Prisma.CoverageGapStateCreateManyInput, 'organizationId' | 'projectId'>>,
    tx: PrismaTransaction,
  ): Promise<void> {
    await tx.coverageGapState.deleteMany({ where: this.scope({ projectId }) });
    if (rows.length === 0) return;
    await tx.coverageGapState.createMany({
      data: rows.map((row) => ({ ...row, projectId, organizationId: this.organizationId })),
    });
  }

  /** Acceptances past their expiry, not revoked and without an `expired` event yet. */
  async expiredAcceptances(projectId: string, now: Date) {
    const rows = await this.prisma.coverageGapAcceptance.findMany({
      where: this.scope({ projectId, revokedAt: null, expiresAt: { lte: now } }),
      select: {
        id: true,
        gapId: true,
        gapType: true,
        entityType: true,
        entityId: true,
        expiresAt: true,
      },
    });
    if (rows.length === 0) return rows;
    const done = await this.prisma.coverageGapEvent.findMany({
      where: this.scope({
        projectId,
        event: 'expired',
        acceptanceId: { in: rows.map((r) => r.id) },
      }),
      select: { acceptanceId: true },
    });
    const seen = new Set(done.map((row) => row.acceptanceId));
    return rows.filter((row) => !seen.has(row.id));
  }

  /** The next instant an active acceptance expires (a history pass is due then). */
  async nextExpiry(projectId: string, now: Date): Promise<Date | null> {
    const row = await this.prisma.coverageGapAcceptance.findFirst({
      where: this.scope({ projectId, revokedAt: null, expiresAt: { gt: now } }),
      orderBy: { expiresAt: 'asc' },
      select: { expiresAt: true },
    });
    return row?.expiresAt ?? null;
  }

  latestQualityFingerprint(projectId: string, tx: PrismaTransaction) {
    return tx.projectQualityPoint.findFirst({
      where: this.scope({ projectId }),
      orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
      select: { fingerprint: true },
    });
  }

  addQualityPoint(
    projectId: string,
    data: {
      fingerprint: string;
      metrics: Prisma.InputJsonValue;
      settings: Prisma.InputJsonValue;
      recordedAt: Date;
    },
    tx: PrismaTransaction,
  ) {
    return tx.projectQualityPoint.createMany({
      data: [{ ...data, projectId, organizationId: this.organizationId }],
    });
  }

  openDefects(projectId: string) {
    return this.prisma.defect.groupBy({
      by: ['severity'],
      where: this.scope({ projectId, deletedAt: null, status: { in: [...OPEN_DEFECT_STATUSES] } }),
      _count: { _all: true },
    });
  }

  results(projectId: string, since: Date) {
    return this.prisma.testResult.groupBy({
      by: ['status'],
      where: this.scope({ executedAt: { gte: since }, testRun: { projectId, deletedAt: null } }),
      _count: { _all: true },
    });
  }

  requirementCount(projectId: string) {
    return this.prisma.requirement.count({
      where: this.scope({ projectId, deletedAt: null, status: { not: 'obsolete' as const } }),
    });
  }

  /** Events before `until`, oldest first: the replay needs the state the range opens with. */
  events(projectId: string, until: Date) {
    return this.prisma.coverageGapEvent.findMany({
      where: this.scope({ projectId, occurredAt: { lt: until } }),
      orderBy: [{ occurredAt: 'asc' }, { recordedAt: 'asc' }, { id: 'asc' }],
      select: { event: true, subjectKey: true, gapId: true, severity: true, occurredAt: true },
    });
  }

  firstEvent(projectId: string) {
    return this.prisma.coverageGapEvent.findFirst({
      where: this.scope({ projectId }),
      orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
      select: { occurredAt: true },
    });
  }

  entityEvents(projectId: string, entityType: string, entityId: string) {
    return this.prisma.coverageGapEvent.findMany({
      where: this.scope({ projectId, entityType, entityId }),
      orderBy: [{ occurredAt: 'asc' }, { recordedAt: 'asc' }, { id: 'asc' }],
      take: 1_000,
    });
  }

  /** Points inside the window plus the one in force when the window opens. */
  async qualityPoints(projectId: string, since: Date, until: Date) {
    const [before, inside] = await Promise.all([
      this.prisma.projectQualityPoint.findFirst({
        where: this.scope({ projectId, recordedAt: { lt: since } }),
        orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
      }),
      this.prisma.projectQualityPoint.findMany({
        where: this.scope({ projectId, recordedAt: { gte: since, lt: until } }),
        orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }],
        take: 2_000,
      }),
    ]);
    return { before, inside };
  }

  firstQualityPoint(projectId: string) {
    return this.prisma.projectQualityPoint.findFirst({
      where: this.scope({ projectId }),
      orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }],
      select: { recordedAt: true },
    });
  }

  readinessSnapshots(projectId: string, since: Date, until: Date) {
    return this.prisma.releaseReadinessSnapshot.findMany({
      where: this.scope({ projectId, capturedAt: { gte: since, lt: until } }),
      orderBy: [{ capturedAt: 'desc' }, { id: 'desc' }],
      take: 200,
      select: {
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
        release: { select: { id: true, name: true, version: true } },
      },
    });
  }

  users(ids: string[]) {
    return ids.length === 0
      ? Promise.resolve([])
      : this.prisma.user.findMany({
          where: { id: { in: ids } },
          select: { id: true, fullName: true },
        });
  }
}
