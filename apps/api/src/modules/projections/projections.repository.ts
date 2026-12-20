import { Injectable } from '@nestjs/common';
import { ProjectionKind } from '@qa-flow-hub/shared';
import { PrismaService } from '../../database/prisma.service';
import { TenantAwareRepository } from '../../database/tenant-aware.repository';
import { TenantContextService } from '../../database/tenant-context.service';

export interface StoredProjection {
  computedAt: Date;
  validUntil: Date | null;
  readAt: Date;
  clean: boolean;
}

/** A row's freshness facts without its payload, plus the version that identifies it. */
export interface ProjectionMeta extends StoredProjection {
  version: string;
}

export interface ProjectionPayload {
  version: string;
  json: string;
}

export interface ProjectionWrite {
  projectId: string;
  kind: ProjectionKind;
  scopeKey: string;
  payload: unknown;
  snapshot: string;
  computedAt: Date;
  validUntil: Date | null;
  durationMs: number;
}

export interface ClaimedProjection {
  organizationId: string;
  projectId: string;
  kind: ProjectionKind;
  scopeKey: string;
}

export interface ProjectionStatusRow extends StoredProjection {
  kind: ProjectionKind;
  scopeKey: string;
  durationMs: number;
  lastError: string | null;
  lastErrorAt: Date | null;
}

/**
 * Raw SQL on purpose: snapshots (`pg_snapshot`) and transaction ids (`xid8`)
 * have no Prisma type, and freshness is one visibility test per mark. Raw
 * queries bypass the RLS extension, so tenant reads run in `runInTransaction`,
 * which sets the organization for the database policies.
 */
@Injectable()
export class ProjectionsRepository extends TenantAwareRepository {
  constructor(
    private readonly db: PrismaService,
    tenant: TenantContextService,
  ) {
    super(db, tenant);
  }

  /**
   * The snapshot the next computation will be at least as new as. The time is
   * the statement start, which precedes the snapshot, truncated to the
   * millisecond a `Date` can hold, so comparisons with it are conservative.
   */
  async snapshot(): Promise<{ snapshot: string; takenAt: Date }> {
    const rows = await this.db.$queryRaw<Array<{ snapshot: string; takenAt: Date }>>`
      SELECT pg_current_snapshot()::text AS "snapshot",
             date_trunc('milliseconds', statement_timestamp()) AS "takenAt"`;
    const row = rows[0];
    if (row === undefined) throw new Error('pg_current_snapshot() returned no row');
    return row;
  }

  /** Freshness facts only: the payload stays in the table (it can be megabytes). */
  async find(
    projectId: string,
    kind: ProjectionKind,
    scopeKey: string,
  ): Promise<ProjectionMeta | null> {
    const rows = await this.db.runInTransaction(
      (tx) => tx.$queryRaw<ProjectionMeta[]>`
      SELECT p."computedAt", p."validUntil", p."readAt",
             (floor(extract(epoch FROM p."computedAt") * 1000))::text || '|' || p."snapshot" AS "version",
             NOT EXISTS (
               SELECT 1 FROM "projection_dirty_marks" m
               WHERE m."projectId" = p."projectId"
                 AND NOT pg_visible_in_snapshot(m."xid", p."snapshot"::pg_snapshot)
             ) AS "clean"
      FROM "projections" p
      WHERE p."organizationId" = ${this.organizationId}
        AND p."projectId" = ${projectId} AND p."kind" = ${kind} AND p."scopeKey" = ${scopeKey}`,
    );
    return rows[0] ?? null;
  }

  /**
   * The payload as JSON text and the version it belongs to. A store between
   * `find` and this read only ever replaces a row with a newer computation.
   */
  async payload(
    projectId: string,
    kind: ProjectionKind,
    scopeKey: string,
  ): Promise<ProjectionPayload | null> {
    const rows = await this.db.runInTransaction(
      (tx) => tx.$queryRaw<ProjectionPayload[]>`
      SELECT p."payload"::text AS "json",
             (floor(extract(epoch FROM p."computedAt") * 1000))::text || '|' || p."snapshot" AS "version"
      FROM "projections" p
      WHERE p."organizationId" = ${this.organizationId}
        AND p."projectId" = ${projectId} AND p."kind" = ${kind} AND p."scopeKey" = ${scopeKey}`,
    );
    return rows[0] ?? null;
  }

  /** Keeps a projection the worker should refresh; written at most hourly per row. */
  async touch(projectId: string, kind: ProjectionKind, scopeKey: string): Promise<void> {
    await this.db.runInTransaction(
      (tx) => tx.$executeRaw`
      UPDATE "projections" SET "readAt" = now()
      WHERE "organizationId" = ${this.organizationId}
        AND "projectId" = ${projectId} AND "kind" = ${kind} AND "scopeKey" = ${scopeKey}
        AND "readAt" < now() - interval '1 hour'`,
    );
  }

  /**
   * Stores a computation unless a prune ran after its snapshot (the marks that
   * could make it stale may be gone) or a newer one is already stored. Under
   * the per-project advisory lock `prune_projections()` also takes.
   */
  async store(write: ProjectionWrite): Promise<boolean> {
    return this.db.runInTransaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`projections:${write.projectId}`}, 0))`;
      const stored = await tx.$executeRaw`
        INSERT INTO "projections" (
          "organizationId", "projectId", "kind", "scopeKey", "payload", "snapshot",
          "computedAt", "validUntil", "durationMs", "readAt"
        )
        SELECT ${this.organizationId}, ${write.projectId}, ${write.kind}, ${write.scopeKey},
               ${JSON.stringify(write.payload)}::jsonb, ${write.snapshot},
               ${write.computedAt}, ${write.validUntil}, ${write.durationMs}, now()
        WHERE NOT EXISTS (
          SELECT 1 FROM "projection_states" s
          WHERE s."projectId" = ${write.projectId} AND s."prunedAt" >= ${write.computedAt}
        )
        ON CONFLICT ("projectId", "kind", "scopeKey") DO UPDATE SET
          "payload" = EXCLUDED."payload",
          "snapshot" = EXCLUDED."snapshot",
          "computedAt" = EXCLUDED."computedAt",
          "validUntil" = EXCLUDED."validUntil",
          "durationMs" = EXCLUDED."durationMs",
          "readAt" = EXCLUDED."readAt",
          "leaseUntil" = NULL,
          "lastError" = NULL,
          "lastErrorAt" = NULL
        WHERE "projections"."computedAt" < EXCLUDED."computedAt"`;
      return stored > 0;
    });
  }

  async recordError(
    projectId: string,
    kind: ProjectionKind,
    scopeKey: string,
    message: string,
  ): Promise<void> {
    await this.db.runInTransaction(
      (tx) => tx.$executeRaw`
      UPDATE "projections" SET "lastError" = ${message.slice(0, 1_000)}, "lastErrorAt" = now()
      WHERE "organizationId" = ${this.organizationId}
        AND "projectId" = ${projectId} AND "kind" = ${kind} AND "scopeKey" = ${scopeKey}`,
    );
  }

  async status(projectId: string): Promise<{ rows: ProjectionStatusRow[]; pendingMarks: number }> {
    const [rows, marks] = await this.db.runInTransaction((tx) =>
      Promise.all([
        tx.$queryRaw<ProjectionStatusRow[]>`
        SELECT p."kind", p."scopeKey", p."computedAt", p."validUntil", p."readAt",
               p."durationMs", p."lastError", p."lastErrorAt", NULL::jsonb AS "payload",
               NOT EXISTS (
                 SELECT 1 FROM "projection_dirty_marks" m
                 WHERE m."projectId" = p."projectId"
                   AND NOT pg_visible_in_snapshot(m."xid", p."snapshot"::pg_snapshot)
               ) AS "clean"
        FROM "projections" p
        WHERE p."organizationId" = ${this.organizationId} AND p."projectId" = ${projectId}
        ORDER BY p."kind", p."scopeKey"`,
        tx.$queryRaw<Array<{ count: bigint }>>`
        SELECT count(*) AS "count" FROM "projection_dirty_marks"
        WHERE "organizationId" = ${this.organizationId} AND "projectId" = ${projectId}`,
      ]),
    );
    return { rows, pendingMarks: Number(marks[0]?.count ?? 0) };
  }

  /** Cross-tenant by design (SECURITY DEFINER): only keys come back. */
  claimDue(
    batch: number,
    leaseSeconds: number,
    maxAgeSeconds: number,
    idleSeconds: number,
  ): Promise<ClaimedProjection[]> {
    return this.db.$queryRaw<ClaimedProjection[]>`
      SELECT "organizationId", "projectId", "kind", "scopeKey"
      FROM claim_projection_refreshes(${batch}::int, ${leaseSeconds}::int, ${maxAgeSeconds}::int, ${idleSeconds}::int)`;
  }

  async prune(idleSeconds: number, projects: number): Promise<number> {
    const rows = await this.db.$queryRaw<Array<{ pruned: number }>>`
      SELECT prune_projections(${idleSeconds}::int, ${projects}::int) AS "pruned"`;
    return rows[0]?.pruned ?? 0;
  }
}
