import { Injectable } from '@nestjs/common';
import { CLOSED_DEFECT_STATUSES } from '@qa-flow-hub/shared';
import { PrismaService, PrismaTransaction } from '../../database/prisma.service';
import { TenantAwareRepository } from '../../database/tenant-aware.repository';
import { TenantContextService } from '../../database/tenant-context.service';

export interface PointRow {
  projectId: string;
  metrics: unknown;
  settings: unknown;
  recordedAt: Date;
}

export interface ReleaseRow {
  id: string;
  projectId: string;
  name: string;
  version: string;
  status: string;
  targetDate: Date | null;
  releasedAt: Date | null;
  createdAt: Date;
}

export interface SnapshotRow {
  releaseId: string;
  decision: string;
  trigger: string;
  capturedAt: Date;
  blockers: number;
  warnings: number;
  blockerCodes: string[] | null;
  warningCodes: string[] | null;
}

/** Upper bound of quality points read for one trend (documented limit). */
export const PORTFOLIO_POINT_LIMIT = 20_000;
const SNAPSHOT_LIMIT = 5_000;

/**
 * Batched reads of the organization portfolio (S8-F4). Every statement takes
 * the full list of authorized project ids (`= ANY(...)`) and is filtered by
 * `organizationId`; none runs per project. They run inside `read()`, a
 * transaction that sets `app.current_organization`, so RLS applies too.
 */
@Injectable()
export class PortfolioRepository extends TenantAwareRepository {
  constructor(
    private readonly database: PrismaService,
    tenant: TenantContextService,
  ) {
    super(database, tenant);
  }

  read<T>(work: (tx: PrismaTransaction) => Promise<T>): Promise<T> {
    return this.database.runInTransaction(work, { timeoutMs: 20_000 });
  }

  /** The latest quality point (S8-F2) of each project. */
  latestPoints(tx: PrismaTransaction, ids: readonly string[]): Promise<PointRow[]> {
    return tx.$queryRaw<PointRow[]>`
      SELECT DISTINCT ON (p."projectId") p."projectId", p.metrics, p.settings, p."recordedAt"
      FROM project_quality_points p
      WHERE p."organizationId" = ${this.organizationId} AND p."projectId" = ANY(${[...ids]}::text[])
      ORDER BY p."projectId", p."recordedAt" DESC, p.id DESC`;
  }

  /** Points inside `[since, until)` plus the one in force at `since`, oldest first. */
  async rangePoints(
    tx: PrismaTransaction,
    ids: readonly string[],
    since: Date,
    until: Date,
  ): Promise<PointRow[]> {
    const org = this.organizationId;
    const list = [...ids];
    const rows = await tx.$queryRaw<PointRow[]>`
      (SELECT DISTINCT ON (p."projectId") p."projectId", p.metrics, NULL::jsonb AS settings, p."recordedAt"
        FROM project_quality_points p
        WHERE p."organizationId" = ${org} AND p."projectId" = ANY(${list}::text[])
          AND p."recordedAt" < ${since}
        ORDER BY p."projectId", p."recordedAt" DESC, p.id DESC)
      UNION ALL
      (SELECT p."projectId", p.metrics, NULL::jsonb AS settings, p."recordedAt"
        FROM project_quality_points p
        WHERE p."organizationId" = ${org} AND p."projectId" = ANY(${list}::text[])
          AND p."recordedAt" >= ${since} AND p."recordedAt" < ${until}
        ORDER BY p."recordedAt" ASC, p.id ASC
        LIMIT ${PORTFOLIO_POINT_LIMIT})`;
    return rows.sort((a, b) => a.recordedAt.getTime() - b.recordedAt.getTime());
  }

  historyStates(tx: PrismaTransaction, ids: readonly string[]) {
    return tx.projectHistoryState.findMany({
      where: this.scope({ projectId: { in: [...ids] } }),
      select: { projectId: true, computedAt: true },
    });
  }

  openDefects(tx: PrismaTransaction, ids: readonly string[]) {
    return tx.defect.groupBy({
      by: ['projectId', 'severity'],
      where: this.scope({
        projectId: { in: [...ids] },
        deletedAt: null,
        status: { notIn: [...CLOSED_DEFECT_STATUSES] },
      }),
      _count: { _all: true },
    });
  }

  /**
   * Open releases, releases published inside the range, and the latest
   * published release of each project (the "current" one when nothing is open).
   */
  releases(
    tx: PrismaTransaction,
    ids: readonly string[],
    since: Date,
    until: Date,
  ): Promise<ReleaseRow[]> {
    const org = this.organizationId;
    const list = [...ids];
    return tx.$queryRaw<ReleaseRow[]>`
      SELECT r.id, r."projectId", r.name, r.version, r.status::text AS status,
             r."targetDate", r."releasedAt", r."createdAt"
      FROM releases r
      WHERE r."organizationId" = ${org} AND r."projectId" = ANY(${list}::text[])
        AND r."archivedAt" IS NULL
        AND (r.status IN ('planned', 'in_progress')
             OR (r.status = 'released' AND r."releasedAt" >= ${since} AND r."releasedAt" < ${until}))
      UNION
      SELECT * FROM (
        SELECT DISTINCT ON (r."projectId") r.id, r."projectId", r.name, r.version,
               r.status::text AS status, r."targetDate", r."releasedAt", r."createdAt"
        FROM releases r
        WHERE r."organizationId" = ${org} AND r."projectId" = ANY(${list}::text[])
          AND r."archivedAt" IS NULL AND r.status = 'released'
        ORDER BY r."projectId", r."releasedAt" DESC NULLS LAST, r."createdAt" DESC
      ) latest`;
  }

  /**
   * The latest manual or publication snapshot of each release, with its reason
   * codes only. `automatic` snapshots (S8-F5 alert scan) stay out of the
   * portfolio, so its readiness keeps the S8-F4 meaning.
   */
  latestSnapshots(tx: PrismaTransaction, releaseIds: readonly string[]): Promise<SnapshotRow[]> {
    if (releaseIds.length === 0) return Promise.resolve([]);
    const org = this.organizationId;
    return tx.$queryRaw<SnapshotRow[]>`
      SELECT s."releaseId", s.decision, s.trigger, s."capturedAt", s.blockers, s.warnings,
        ARRAY(SELECT x->>'code' FROM jsonb_array_elements(COALESCE(s.view->'blockers', '[]'::jsonb)) x) AS "blockerCodes",
        ARRAY(SELECT x->>'code' FROM jsonb_array_elements(COALESCE(s.view->'warnings', '[]'::jsonb)) x) AS "warningCodes"
      FROM release_readiness_snapshots s
      JOIN (
        SELECT DISTINCT ON (l."releaseId") l.id
        FROM release_readiness_snapshots l
        WHERE l."organizationId" = ${org} AND l."releaseId" = ANY(${[...releaseIds]}::text[])
          AND l.trigger <> 'automatic'
        ORDER BY l."releaseId", l."capturedAt" DESC, l.id DESC
      ) latest ON latest.id = s.id
      WHERE s."organizationId" = ${org}`;
  }

  snapshotsInRange(tx: PrismaTransaction, ids: readonly string[], since: Date, until: Date) {
    return tx.releaseReadinessSnapshot.findMany({
      where: this.scope({
        projectId: { in: [...ids] },
        capturedAt: { gte: since, lt: until },
        trigger: { not: 'automatic' },
      }),
      select: { capturedAt: true, decision: true },
      orderBy: { capturedAt: 'asc' },
      take: SNAPSHOT_LIMIT,
    });
  }

  /** Last result, run, defect or release change of each project. */
  async lastActivity(tx: PrismaTransaction, ids: readonly string[]): Promise<Map<string, Date>> {
    const org = this.organizationId;
    const list = [...ids];
    const rows = await tx.$queryRaw<Array<{ projectId: string; at: Date | null }>>`
      SELECT a."projectId", MAX(a.at) AS at FROM (
        SELECT r."projectId", MAX(t."executedAt") AS at
          FROM test_results t JOIN test_runs r ON r.id = t."testRunId"
          WHERE t."organizationId" = ${org} AND r."organizationId" = ${org}
            AND r."projectId" = ANY(${list}::text[]) AND r."deletedAt" IS NULL
          GROUP BY 1
        UNION ALL
        SELECT r."projectId", MAX(r."updatedAt") FROM test_runs r
          WHERE r."organizationId" = ${org} AND r."projectId" = ANY(${list}::text[])
            AND r."deletedAt" IS NULL
          GROUP BY 1
        UNION ALL
        SELECT d."projectId", MAX(d."updatedAt") FROM defects d
          WHERE d."organizationId" = ${org} AND d."projectId" = ANY(${list}::text[])
            AND d."deletedAt" IS NULL
          GROUP BY 1
        UNION ALL
        SELECT x."projectId", MAX(x."updatedAt") FROM releases x
          WHERE x."organizationId" = ${org} AND x."projectId" = ANY(${list}::text[])
          GROUP BY 1
      ) a GROUP BY 1`;
    return new Map(
      rows.filter((row) => row.at !== null).map((row) => [row.projectId, row.at as Date]),
    );
  }
}
