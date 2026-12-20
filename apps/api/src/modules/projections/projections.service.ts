import { Injectable, Logger } from '@nestjs/common';
import { ProjectionKind, ProjectionSource, ProjectionStatusView } from '@qa-flow-hub/shared';
import { AppConfigService } from '../../config/app-config.service';
import { TenantContextService } from '../../database/tenant-context.service';
import { NotFoundError } from '../../errors';
import { ProjectAccessService } from '../projects/project-access.service';
import { ProjectionCache, ProjectionCacheStats } from './projection-cache';
import { isServable, jsonRoundTrip } from './projection-freshness';
import { ProjectionsRepository } from './projections.repository';

/** A live computation and the first instant time alone could change it. */
export interface Computed<T> {
  value: T;
  validUntil: Date | null;
}

export interface ProjectionRead<T> {
  value: T;
  computedAt: Date;
  validUntil: Date | null;
  source: ProjectionSource;
}

/** Recomputes one scope with the module's live logic; the project is already authorized. */
export type ProjectionBuilder = (
  projectId: string,
  scopeKey: string,
  now: Date,
) => Promise<Computed<unknown>>;

const LEASE_SECONDS = 120;
/** A projection nobody read for a week is no longer refreshed and is then dropped. */
const IDLE_SECONDS = 7 * 24 * 3_600;
const PRUNE_PROJECTS = 200;
const TOUCH_AFTER_MS = 3_600_000;

/**
 * Incremental projections (S8-F1, ADR 0026). Each module registers the
 * builder of its kind: the very function that answers when projections are
 * off. This service only decides whether the stored output of that function
 * may answer instead, and stores new outputs. It knows no business rule.
 */
@Injectable()
export class ProjectionsService {
  private readonly logger = new Logger(ProjectionsService.name);
  private readonly builders = new Map<ProjectionKind, ProjectionBuilder>();
  private readonly cache: ProjectionCache;

  constructor(
    private readonly projections: ProjectionsRepository,
    private readonly config: AppConfigService,
    private readonly tenant: TenantContextService,
    private readonly access: ProjectAccessService,
  ) {
    this.cache = new ProjectionCache(config.projections.cacheBytes);
  }

  cacheStats(): ProjectionCacheStats {
    return this.cache.stats();
  }

  get enabled(): boolean {
    return this.config.projections.enabled;
  }

  register(kind: ProjectionKind, builder: ProjectionBuilder): void {
    this.builders.set(kind, builder);
  }

  /**
   * The result of `kind` for one scope. Off: always the live computation, as
   * before S8-F1. On: the stored projection while it is servable, otherwise
   * the live computation, which is then stored. A failure of the projection
   * tables never fails the read: it falls back to the live path.
   */
  async read<T>(
    projectId: string,
    kind: ProjectionKind,
    scopeKey: string,
    now: Date = new Date(),
  ): Promise<ProjectionRead<T>> {
    const builder = this.builder(kind);
    if (!this.enabled) {
      const live = await builder(projectId, scopeKey, now);
      return {
        value: live.value as T,
        computedAt: now,
        validUntil: live.validUntil,
        source: 'live',
      };
    }
    const stored = await this.projections
      .find(projectId, kind, scopeKey)
      .catch((error: unknown) => {
        this.logger.warn(`Projection read failed (${kind} ${scopeKey}): ${message(error)}`);
        return null;
      });
    if (stored !== null && isServable(stored, now, this.config.projections.freshnessMs)) {
      const value = await this.storedValue(projectId, kind, scopeKey, stored.version);
      if (value !== undefined) {
        if (now.getTime() - stored.readAt.getTime() > TOUCH_AFTER_MS) {
          await this.projections.touch(projectId, kind, scopeKey).catch(() => undefined);
        }
        return {
          value: value as T,
          computedAt: stored.computedAt,
          validUntil: stored.validUntil,
          source: 'projection',
        };
      }
    }
    const built = await this.rebuild(projectId, kind, scopeKey, now, builder);
    return {
      value: built.value as T,
      computedAt: now,
      validUntil: built.validUntil,
      source: 'live',
    };
  }

  /** Worker path: recomputes one claimed scope, recording a failure on the row. */
  async refresh(
    projectId: string,
    kind: ProjectionKind,
    scopeKey: string,
    now: Date = new Date(),
  ): Promise<boolean> {
    try {
      await this.rebuild(projectId, kind, scopeKey, now, this.builder(kind));
      return true;
    } catch (error: unknown) {
      await this.projections
        .recordError(projectId, kind, scopeKey, message(error))
        .catch(() => undefined);
      return false;
    }
  }

  /** Drops idle projections and every mark all remaining projections already see. */
  prune(): Promise<number> {
    return this.projections.prune(IDLE_SECONDS, PRUNE_PROJECTS);
  }

  /**
   * One worker pass: prune what every projection already saw, then lease and
   * rebuild stale projections that were read recently, each inside its own
   * organization. Several replicas never rebuild the same row at once.
   */
  async drain(): Promise<{ pruned: number; claimed: number; refreshed: number; failed: number }> {
    const { batch, freshnessMs } = this.config.projections;
    const pruned = await this.prune();
    const claimed = await this.projections.claimDue(
      batch,
      LEASE_SECONDS,
      Math.max(1, Math.floor(freshnessMs / 1000)),
      IDLE_SECONDS,
    );
    let refreshed = 0;
    let failed = 0;
    for (const row of claimed) {
      const ok = await this.tenant.runForOrganization(row.organizationId, () =>
        this.refresh(row.projectId, row.kind, row.scopeKey),
      );
      if (ok) refreshed += 1;
      else failed += 1;
    }
    return { pruned, claimed: claimed.length, refreshed, failed };
  }

  async status(projectIdInput: string, now: Date = new Date()): Promise<ProjectionStatusView> {
    const projectId = await this.access.authorizeProjectScope(projectIdInput);
    if (projectId === null) throw new NotFoundError('Project');
    const { freshnessMs } = this.config.projections;
    const { rows, pendingMarks } = await this.projections.status(projectId);
    return {
      projectId,
      enabled: this.enabled,
      freshnessMs,
      pendingMarks,
      projections: rows.map((row) => ({
        kind: row.kind,
        scopeKey: row.scopeKey,
        computedAt: row.computedAt.toISOString(),
        validUntil: row.validUntil?.toISOString() ?? null,
        readAt: row.readAt.toISOString(),
        durationMs: row.durationMs,
        fresh: isServable(row, now, freshnessMs),
        lastError: row.lastError,
        lastErrorAt: row.lastErrorAt?.toISOString() ?? null,
      })),
    };
  }

  /**
   * Snapshot first, inputs after: any write the computation might miss
   * commits after the snapshot, so its mark stays invisible to the stored
   * row and the row is stale. Storing is best effort.
   */
  private async rebuild(
    projectId: string,
    kind: ProjectionKind,
    scopeKey: string,
    now: Date,
    builder: ProjectionBuilder,
  ): Promise<Computed<unknown>> {
    const { snapshot, takenAt } = await this.projections.snapshot();
    const started = Date.now();
    const live = await builder(projectId, scopeKey, now);
    const value = jsonRoundTrip(live.value);
    await this.projections
      .store({
        projectId,
        kind,
        scopeKey,
        payload: value,
        snapshot,
        computedAt: takenAt,
        validUntil: live.validUntil,
        durationMs: Date.now() - started,
      })
      .catch((error: unknown) => {
        this.logger.warn(`Projection store failed (${kind} ${scopeKey}): ${message(error)}`);
      });
    return { value, validUntil: live.validUntil };
  }

  /**
   * The parsed payload of the version just validated: from the cache, or read
   * and parsed once. A row replaced in between is newer, hence at least as
   * fresh, and is served under its own version. `undefined` if the row vanished.
   */
  private async storedValue(
    projectId: string,
    kind: ProjectionKind,
    scopeKey: string,
    version: string,
  ): Promise<unknown> {
    const key = `${this.tenant.get()?.organizationId ?? ''}:${projectId}:${kind}:${scopeKey}`;
    const cached = this.cache.get(key, version);
    if (cached !== undefined) return cached;
    const row = await this.projections
      .payload(projectId, kind, scopeKey)
      .catch((error: unknown) => {
        this.logger.warn(`Projection read failed (${kind} ${scopeKey}): ${message(error)}`);
        return null;
      });
    return row === null ? undefined : this.cache.put(key, row.version, row.json);
  }

  private builder(kind: ProjectionKind): ProjectionBuilder {
    const builder = this.builders.get(kind);
    if (builder === undefined) throw new Error(`No projection builder registered for ${kind}`);
    return builder;
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
