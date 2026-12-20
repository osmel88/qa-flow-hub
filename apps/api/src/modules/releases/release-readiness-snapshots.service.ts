import { Injectable, Logger, Optional } from '@nestjs/common';
import { OperationalMetrics } from '../../observability/operational-metrics';
import { AuditAction, Prisma } from '@prisma/client';
import {
  READINESS_SNAPSHOT_SCHEMA_VERSION,
  RELEASE_TRANSITIONS,
  ReadinessDecision,
  ReadinessSnapshotListView,
  ReadinessSnapshotSettings,
  ReadinessSnapshotSummary,
  ReadinessSnapshotTrigger,
  ReadinessSnapshotView,
  ReleaseReadinessView,
  ReleaseView,
  readSnapshotSettings,
  readSnapshotView,
} from '@qa-flow-hub/shared';
import { PrismaService, PrismaTransaction } from '../../database/prisma.service';
import {
  ConflictError,
  DomainError,
  NotFoundError,
  ReadinessSnapshotFailedError,
} from '../../errors';
import { AuditService } from '../audit/audit.service';
import { CoverageGapsService } from '../coverage-gaps/coverage-gaps.service';
import { QualitySettingsService } from '../quality-settings/quality-settings.service';
import { RiskService } from '../risk/risk.service';
import { TestCaseReviewPolicyService } from '../test-design/test-case-review-policy.service';
import { ReleaseReadinessService } from './release-readiness.service';
import { ReleaseReadinessSnapshotsRepository } from './release-readiness-snapshots.repository';
import { ReleasesService } from './releases.service';

interface Evidence {
  view: ReleaseReadinessView;
  settings: ReadinessSnapshotSettings;
}

type SummaryRow = Awaited<ReturnType<ReleaseReadinessSnapshotsRepository['list']>>[number];

const OPEN_STATUSES = new Set(['planned', 'in_progress']);

/**
 * Release readiness snapshots (S8-F2, ADR 0027): the readiness view frozen,
 * with the settings in force, when a release is published and on demand.
 * Publication and its snapshot commit together; if the snapshot cannot be
 * computed or stored the release stays unpublished.
 */
@Injectable()
export class ReleaseReadinessSnapshotsService {
  private readonly logger = new Logger(ReleaseReadinessSnapshotsService.name);

  constructor(
    private readonly releases: ReleasesService,
    private readonly readiness: ReleaseReadinessService,
    private readonly snapshots: ReleaseReadinessSnapshotsRepository,
    private readonly coverageGaps: CoverageGapsService,
    private readonly risk: RiskService,
    private readonly reviewPolicy: TestCaseReviewPolicyService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly quality: QualitySettingsService,
    @Optional() private readonly operational?: OperationalMetrics,
  ) {}

  /** `POST /releases/:id/release`: publish with its `released` snapshot, atomically. */
  async publish(releaseId: string, userId: string): Promise<ReleaseView> {
    const release = await this.releases.get(releaseId);
    const allowed = RELEASE_TRANSITIONS[release.status];
    if (!allowed.includes('released')) {
      throw new ConflictError(`A release cannot move from ${release.status} to released`, {
        allowed,
      });
    }
    const evidence = await this.evidence(releaseId, release.projectId);
    return this.releases.transition(releaseId, 'released', async (tx, previous) => {
      await this.store(tx, releaseId, release.projectId, 'released', previous, evidence, userId);
    });
  }

  /** On-demand snapshot of an open (planned or in progress) release. */
  async capture(releaseId: string, userId: string): Promise<ReadinessSnapshotView> {
    const release = await this.releases.get(releaseId);
    if (!OPEN_STATUSES.has(release.status)) {
      throw new ConflictError(
        'Only an open release can be captured; a published release keeps its publication snapshot',
        { status: release.status },
      );
    }
    const evidence = await this.evidence(releaseId, release.projectId);
    const id = await this.prisma.runInTransaction((tx) =>
      this.store(tx, releaseId, release.projectId, 'manual', release.status, evidence, userId),
    );
    return this.get(releaseId, id);
  }

  /**
   * S8-F5: stores an `automatic` snapshot when the live decision of an open
   * release differs from its latest snapshot, or it has none yet. Called by
   * the alert scan (system context); returns the new snapshot id, or null when
   * nothing changed. The decision comes from the same `ReleaseReadinessService`
   * as the screen: there is no second readiness rule.
   */
  async observe(releaseId: string): Promise<string | null> {
    const release = await this.releases.get(releaseId);
    if (!OPEN_STATUSES.has(release.status)) return null;
    const evidence = await this.evidence(releaseId, release.projectId);
    return this.prisma.runInTransaction(async (tx) => {
      await this.snapshots.lockRelease(releaseId, tx);
      const latest = await this.snapshots.latestDecision(releaseId, tx);
      if (latest !== null && latest.decision === evidence.view.decision) return null;
      return this.store(
        tx,
        releaseId,
        release.projectId,
        'automatic',
        release.status,
        evidence,
        null,
      );
    });
  }

  async list(releaseId: string): Promise<ReadinessSnapshotListView> {
    const release = await this.releases.get(releaseId);
    const rows = await this.snapshots.list(releaseId);
    return {
      release: {
        id: release.id,
        name: release.name,
        version: release.version,
        status: release.status,
        releasedAt: release.releasedAt,
      },
      publishedWithoutSnapshot:
        release.releasedAt !== null && !rows.some((row) => row.trigger === 'released'),
      snapshots: rows.map(summaryOf),
    };
  }

  async get(releaseId: string, snapshotId: string): Promise<ReadinessSnapshotView> {
    await this.releases.get(releaseId);
    const row = await this.snapshots.find(releaseId, snapshotId);
    if (row === null) throw new NotFoundError('Readiness snapshot');
    const { view, compatible } = readSnapshotView(row.view, row.schemaVersion);
    return {
      ...summaryOf(row),
      view,
      settings: readSnapshotSettings(row.settings),
      compatible,
    };
  }

  /** The live readiness view and the settings it was decided with. */
  private async evidence(releaseId: string, projectId: string): Promise<Evidence> {
    try {
      const view = await this.readiness.get(releaseId);
      const [quality, coverageGaps, risk, policy] = await Promise.all([
        this.quality.inForce(projectId),
        this.coverageGaps.settingsInForce(projectId),
        this.risk.configOf(projectId),
        this.reviewPolicy.policy(projectId),
      ]);
      return {
        view,
        settings: {
          thresholds: view.thresholds,
          quality,
          coverageGaps,
          risk,
          review: {
            reviewRequired: policy.reviewRequired,
            approvalMode: policy.approvalMode,
            requiredApprovals: policy.requiredApprovals,
          },
        },
      };
    } catch (error: unknown) {
      if (error instanceof NotFoundError || isAccessError(error)) throw error;
      this.logger.error(`Readiness snapshot of release ${releaseId} failed: ${message(error)}`);
      this.operational?.readinessSnapshotFailed('compute');
      throw new ReadinessSnapshotFailedError(releaseId);
    }
  }

  private async store(
    tx: PrismaTransaction,
    releaseId: string,
    projectId: string,
    trigger: ReadinessSnapshotTrigger,
    releaseStatus: string,
    evidence: Evidence,
    userId: string | null,
  ): Promise<string> {
    const { view, settings } = evidence;
    try {
      const user = userId === null ? null : await this.snapshots.userName(userId, tx);
      const row = await this.snapshots.create(
        {
          projectId,
          releaseId,
          trigger,
          decision: view.decision,
          releaseStatus,
          schemaVersion: READINESS_SNAPSHOT_SCHEMA_VERSION,
          view: json(view),
          settings: json(settings),
          blockers: view.blockers.length,
          warnings: view.warnings.length,
          capturedById: userId,
          capturedByName: user?.fullName ?? null,
        },
        tx,
      );
      await this.audit.record(
        {
          action: AuditAction.create,
          entityType: 'ReleaseReadinessSnapshot',
          entityId: row.id,
          summary: `Captured ${trigger} readiness snapshot of release ${view.release.name} (${view.release.version}): ${view.decision}`,
          changes: {
            after: {
              releaseId,
              trigger,
              decision: view.decision,
              blockers: view.blockers.length,
              warnings: view.warnings.length,
              schemaVersion: READINESS_SNAPSHOT_SCHEMA_VERSION,
            },
          },
        },
        tx,
      );
      return row.id;
    } catch (error: unknown) {
      this.logger.error(`Storing the readiness snapshot of ${releaseId} failed: ${message(error)}`);
      this.operational?.readinessSnapshotFailed('store');
      throw new ReadinessSnapshotFailedError(releaseId);
    }
  }
}

function summaryOf(row: SummaryRow): ReadinessSnapshotSummary {
  return {
    id: row.id,
    releaseId: row.releaseId,
    trigger: row.trigger as ReadinessSnapshotTrigger,
    decision: row.decision as ReadinessDecision,
    releaseStatus: row.releaseStatus,
    blockers: row.blockers,
    warnings: row.warnings,
    schemaVersion: row.schemaVersion,
    capturedAt: row.capturedAt.toISOString(),
    capturedBy:
      row.capturedById === null
        ? null
        : { id: row.capturedById, name: row.capturedByName ?? 'Unknown user' },
  };
}

function json(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

function isAccessError(error: unknown): boolean {
  return error instanceof DomainError && (error.httpStatus === 403 || error.httpStatus === 404);
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
