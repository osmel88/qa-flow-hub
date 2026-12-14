import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  DEFAULT_QA_METRICS_SETTINGS,
  COVERAGE_GAP_SEVERITIES,
  CoverageGapEventKind,
  CoverageGapEventView,
  CoverageGapHistoryView,
  CoverageGapTrendQuery,
  CoverageGapTrendView,
  CoverageGapView,
  DEFECT_SEVERITIES,
  DefectSeverity,
  GapState,
  HistoryRangeQuery,
  ProjectQualityMetrics,
  ProjectQualityPointView,
  QualitySettingsInForce,
  QualityTrendView,
  RISK_LEVELS,
  RiskLevel,
  dailyQuality,
  diffGaps,
  parseGapId,
  replayGapTrend,
  resolveHistoryRange,
  stableStringify,
} from '@qa-flow-hub/shared';
import { AppConfigService } from '../../config/app-config.service';
import { PrismaService } from '../../database/prisma.service';
import { TenantContextService } from '../../database/tenant-context.service';
import { NotFoundError, ValidationError } from '../../errors';
import { DomainEventsPublisher } from '../../events/domain-events';
import {
  CoverageGapsService,
  GapEventRow,
  gapEventRow,
  gapStateOf,
} from '../coverage-gaps/coverage-gaps.service';
import { CoverageGapsRepository } from '../coverage-gaps/coverage-gaps.repository';
import { FlakyService } from '../flaky/flaky.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { earliestOf } from '../projections/projection-freshness';
import { QualitySettingsService } from '../quality-settings/quality-settings.service';
import { RiskService } from '../risk/risk.service';
import { TestCaseReviewPolicyService } from '../test-design/test-case-review-policy.service';
import { HistoryRepository } from './history.repository';

const DAY_MS = 86_400_000;
const LEASE_SECONDS = 300;

/** Exclusive end of an inclusive UTC day. */
const dayEnd = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS);

export interface HistoryPassResult {
  /** False when a newer pass of the project already committed. */
  stored: boolean;
  baseline: boolean;
  gapEvents: number;
  riskRows: number;
  qualityPoint: boolean;
}

/**
 * Historical snapshots and trends (S8-F2, ADR 0027). A history pass of a
 * project reads the current coverage gaps, risk and quality metrics and, under
 * a per-project lock, appends what changed since the previous pass: gap
 * events, risk history rows and a quality point. The worker runs a pass when
 * an input changed (an S8-F1 mark), a time window passed, or a day went by;
 * reads never write history.
 */
@Injectable()
export class HistoryService {
  private readonly logger = new Logger(HistoryService.name);

  constructor(
    private readonly history: HistoryRepository,
    private readonly gaps: CoverageGapsService,
    private readonly gapRows: CoverageGapsRepository,
    private readonly risk: RiskService,
    private readonly flaky: FlakyService,
    private readonly reviewPolicy: TestCaseReviewPolicyService,
    private readonly access: ProjectAccessService,
    private readonly prisma: PrismaService,
    private readonly tenant: TenantContextService,
    private readonly config: AppConfigService,
    private readonly quality: QualitySettingsService,
    private readonly events: DomainEventsPublisher,
  ) {}

  /** One worker pass: claim due projects, run their passes under their tenant. */
  async drain(): Promise<{ claimed: number; refreshed: number; failed: number }> {
    const { batch, maxAgeMs } = this.config.history;
    const claimed = await this.history.claimDue(
      batch,
      LEASE_SECONDS,
      Math.max(60, Math.floor(maxAgeMs / 1000)),
    );
    let refreshed = 0;
    let failed = 0;
    for (const row of claimed) {
      const ok = await this.tenant.runForOrganization(row.organizationId, () =>
        this.refreshSafely(row.projectId),
      );
      if (ok) {
        refreshed += 1;
        // After the commit, outside the pass: an alert failure never fails history.
        await this.events.publish('project.history.refreshed', {
          organizationId: row.organizationId,
          projectId: row.projectId,
        });
      } else failed += 1;
    }
    return { claimed: claimed.length, refreshed, failed };
  }

  /** A pass for one project of the current tenant (the worker and the tests). */
  async refreshProject(projectId: string, now?: Date): Promise<HistoryPassResult> {
    const { snapshot, takenAt } = await this.history.snapshot();
    const at = now ?? takenAt;

    const [{ gaps, validUntil: gapsValidUntil }, riskRead, riskConfig, settings] =
      await Promise.all([
        this.gaps.projectGaps(projectId, at),
        this.risk.evaluateWithValidity(projectId, at),
        this.risk.configOf(projectId),
        this.settingsInForce(projectId),
      ]);
    const metrics = await this.metrics(
      projectId,
      gaps,
      riskRead.risk.views,
      at,
      settings.quality?.config.qaMetrics.defaultWindowDays ??
        DEFAULT_QA_METRICS_SETTINGS.defaultWindowDays,
    );
    const fingerprint = createHash('sha256')
      .update(stableStringify({ metrics, settings }))
      .digest('hex');
    const expired = await this.expiredEvents(projectId, gaps, at);
    const validUntil = earliestOf(
      gapsValidUntil,
      riskRead.validUntil,
      await this.history.nextExpiry(projectId, at),
    );
    const current = gaps.map(gapStateOf);

    return this.prisma.runInTransaction(async (tx) => {
      await this.history.lock(projectId, tx);
      const state = await this.history.state(projectId, tx);
      if (state?.computedAt != null && state.computedAt.getTime() >= takenAt.getTime()) {
        return { stored: false, baseline: false, gapEvents: 0, riskRows: 0, qualityPoint: false };
      }
      const baseline = state?.computedAt == null;
      const previousRows = await this.history.gapStates(projectId, tx);
      const previous = previousRows.map(toGapState);
      const openedAt = new Map(previousRows.map((row) => [row.subjectKey, row.openedAt]));

      const events: GapEventRow[] = [...expired];
      if (baseline) {
        for (const gap of current) events.push(gapEventRow(projectId, 'baseline', gap, at));
      } else {
        const diff = diffGaps(previous, current);
        for (const gap of diff.resolved) events.push(gapEventRow(projectId, 'resolved', gap, at));
        for (const { previous: old, current: gap } of diff.changed)
          events.push(gapEventRow(projectId, 'changed', gap, at, { previous: old }));
        for (const gap of diff.opened) events.push(gapEventRow(projectId, 'opened', gap, at));
      }
      await this.gapRows.addEvents(events, tx);
      await this.history.replaceGapStates(
        projectId,
        current.map((gap) => ({
          subjectKey: gap.subjectKey,
          gapId: gap.gapId,
          entityType: gap.entityType,
          entityId: gap.entityId,
          entityKey: gap.entityKey,
          entityTitle: gap.entityTitle,
          type: gap.type,
          severity: gap.severity,
          reason: gap.reason,
          riskLevel: gap.riskLevel,
          openedAt: openedAt.get(gap.subjectKey) ?? at,
        })),
        tx,
      );

      const riskRows = await this.risk.recordHistory(
        projectId,
        riskRead.risk.views,
        riskConfig,
        at,
        tx,
      );

      const last = await this.history.latestQualityFingerprint(projectId, tx);
      const qualityPoint = last?.fingerprint !== fingerprint;
      if (qualityPoint) {
        await this.history.addQualityPoint(
          projectId,
          {
            fingerprint,
            metrics: metrics as unknown as Prisma.InputJsonValue,
            settings: settings as unknown as Prisma.InputJsonValue,
            recordedAt: at,
          },
          tx,
        );
      }
      await this.history.storeState(projectId, { snapshot, computedAt: takenAt, validUntil }, tx);
      return { stored: true, baseline, gapEvents: events.length, riskRows, qualityPoint };
    });
  }

  async gapTrend(
    projectIdInput: string,
    query: CoverageGapTrendQuery,
  ): Promise<CoverageGapTrendView> {
    const projectId = await this.requireProject(projectIdInput);
    const range = resolveHistoryRange(query, new Date());
    const rows = await this.history.events(projectId, dayEnd(range.to));
    const events = rows.map((row) => ({
      event: row.event as CoverageGapEventKind,
      subjectKey: row.subjectKey,
      gapId: row.gapId,
      severity: row.severity as CoverageGapView['severity'],
      occurredAt: row.occurredAt.toISOString(),
    }));
    const first = await this.history.firstEvent(projectId);
    return {
      projectId,
      ...range,
      granularity: query.granularity,
      trackedSince: first?.occurredAt.toISOString() ?? null,
      points: replayGapTrend(events, range, query.granularity),
    };
  }

  async gapHistory(projectIdInput: string, gapId: string): Promise<CoverageGapHistoryView> {
    const gap = parseGapId(gapId);
    if (gap === null)
      throw new ValidationError('Invalid gap id', [
        { path: 'gapId', message: 'Expected type:entityType:entityId' },
      ]);
    const projectId = await this.requireProject(projectIdInput);
    const rows = await this.history.entityEvents(projectId, gap.entityType, gap.entityId);
    const users = new Map(
      (
        await this.history.users([
          ...new Set(rows.flatMap((row) => (row.actorId === null ? [] : [row.actorId]))),
        ])
      ).map((user) => [user.id, user.fullName]),
    );
    return {
      projectId,
      gapId,
      entityType: gap.entityType,
      entityId: gap.entityId,
      events: rows.map((row): CoverageGapEventView => ({
        id: row.id,
        event: row.event as CoverageGapEventKind,
        gapId: row.gapId,
        subjectKey: row.subjectKey,
        entityType: row.entityType as CoverageGapEventView['entityType'],
        entity: { id: row.entityId, key: row.entityKey, title: row.entityTitle },
        type: row.type as CoverageGapEventView['type'],
        severity: row.severity as CoverageGapEventView['severity'],
        reason: row.reason,
        riskLevel: row.riskLevel as RiskLevel | null,
        previous:
          row.previousType === null
            ? null
            : {
                type: row.previousType as CoverageGapEventView['type'],
                severity: (row.previousSeverity ??
                  row.severity) as CoverageGapEventView['severity'],
                reason: row.previousReason ?? row.reason,
              },
        acceptanceId: row.acceptanceId,
        actor:
          row.actorId === null
            ? null
            : { id: row.actorId, name: users.get(row.actorId) ?? 'Unknown user' },
        occurredAt: row.occurredAt.toISOString(),
      })),
    };
  }

  async qualityTrend(projectIdInput: string, query: HistoryRangeQuery): Promise<QualityTrendView> {
    const projectId = await this.requireProject(projectIdInput);
    const range = resolveHistoryRange(query, new Date());
    const since = new Date(`${range.from}T00:00:00Z`);
    const until = dayEnd(range.to);
    const [{ before, inside }, first, snapshots] = await Promise.all([
      this.history.qualityPoints(projectId, since, until),
      this.history.firstQualityPoint(projectId),
      this.history.readinessSnapshots(projectId, since, until),
    ]);
    const points: ProjectQualityPointView[] = inside.map((row) => ({
      recordedAt: row.recordedAt.toISOString(),
      metrics: row.metrics as unknown as ProjectQualityMetrics,
      settings: row.settings as unknown as QualitySettingsInForce,
    }));
    const replay = [
      ...(before === null
        ? []
        : [
            {
              recordedAt: before.recordedAt.toISOString(),
              metrics: before.metrics as unknown as ProjectQualityMetrics,
            },
          ]),
      ...points,
    ];
    return {
      projectId,
      ...range,
      trackedSince: first?.recordedAt.toISOString() ?? null,
      points,
      daily: dailyQuality(replay, range),
      readiness: snapshots.map((row) => ({
        id: row.id,
        releaseId: row.releaseId,
        release: row.release,
        trigger: row.trigger as 'released' | 'manual',
        decision: row.decision as QualityTrendView['readiness'][number]['decision'],
        releaseStatus: row.releaseStatus,
        blockers: row.blockers,
        warnings: row.warnings,
        schemaVersion: row.schemaVersion,
        capturedAt: row.capturedAt.toISOString(),
        capturedBy:
          row.capturedById === null
            ? null
            : { id: row.capturedById, name: row.capturedByName ?? 'Unknown user' },
      })),
    };
  }

  private async refreshSafely(projectId: string): Promise<boolean> {
    try {
      await this.refreshProject(projectId);
      return true;
    } catch (error: unknown) {
      const text = error instanceof Error ? error.message : String(error);
      this.logger.warn(`History pass failed (${projectId}): ${text}`);
      await this.history.recordError(projectId, text).catch(() => undefined);
      return false;
    }
  }

  private async settingsInForce(projectId: string): Promise<QualitySettingsInForce> {
    const [quality, coverageGaps, risk, policy] = await Promise.all([
      this.quality.inForce(projectId),
      this.gaps.settingsInForce(projectId),
      this.risk.configOf(projectId),
      this.reviewPolicy.policy(projectId),
    ]);
    return {
      quality,
      coverageGaps,
      risk,
      review: {
        reviewRequired: policy.reviewRequired,
        approvalMode: policy.approvalMode,
        requiredApprovals: policy.requiredApprovals,
      },
    };
  }

  private async metrics(
    projectId: string,
    gaps: readonly CoverageGapView[],
    riskViews: ReadonlyArray<{ level: RiskLevel }>,
    now: Date,
    windowDays: number,
  ): Promise<ProjectQualityMetrics> {
    const since = new Date(now.getTime() - windowDays * DAY_MS);
    const [defects, results, requirements, flakyViews] = await Promise.all([
      this.history.openDefects(projectId),
      this.history.results(projectId, since),
      this.history.requirementCount(projectId),
      this.flaky.views(projectId),
    ]);
    const count = (status: string) =>
      results.find((row) => row.status === status)?._count._all ?? 0;
    const passed = count('passed');
    const failed = count('failed');
    const bySeverity = Object.fromEntries(COVERAGE_GAP_SEVERITIES.map((s) => [s, 0])) as Record<
      CoverageGapView['severity'],
      number
    >;
    let accepted = 0;
    const uncoveredRequirements = new Set<string>();
    for (const gap of gaps) {
      bySeverity[gap.severity] += 1;
      if (gap.acceptance?.status === 'active') accepted += 1;
      if (
        gap.entityType === 'requirement' &&
        (gap.type === 'requirement_uncovered' || gap.type.endsWith('_risk_uncovered'))
      )
        uncoveredRequirements.add(gap.entity.id);
    }
    const byLevel = Object.fromEntries(RISK_LEVELS.map((l) => [l, 0])) as Record<RiskLevel, number>;
    for (const view of riskViews) byLevel[view.level] += 1;
    const defectSeverities = Object.fromEntries(DEFECT_SEVERITIES.map((s) => [s, 0])) as Record<
      DefectSeverity,
      number
    >;
    for (const row of defects) defectSeverities[row.severity] = row._count._all;
    const flakyCount = (status: string) => flakyViews.filter((v) => v.status === status).length;
    return {
      execution: {
        windowDays,
        passed,
        failed,
        blocked: count('blocked'),
        skipped: count('skipped'),
        passRate:
          passed + failed === 0 ? null : Math.round((passed / (passed + failed)) * 1000) / 10,
      },
      coverage: {
        requirements,
        uncoveredRequirements: uncoveredRequirements.size,
        coverage:
          requirements === 0
            ? null
            : Math.round(((requirements - uncoveredRequirements.size) / requirements) * 1000) / 10,
      },
      gaps: {
        total: gaps.length,
        bySeverity,
        accepted,
        highRiskUncovered: gaps.filter((g) => g.type === 'high_risk_uncovered').length,
        criticalRiskUncovered: gaps.filter((g) => g.type === 'critical_risk_uncovered').length,
      },
      risk: { byLevel },
      flaky: {
        flaky: flakyCount('flaky'),
        suspect: flakyCount('suspect'),
        failing: flakyCount('failing'),
      },
      defects: {
        open: Object.values(defectSeverities).reduce((sum, n) => sum + n, 0),
        bySeverity: defectSeverities,
      },
    };
  }

  /** `expired` events for acceptances that expired without anybody writing. */
  private async expiredEvents(
    projectId: string,
    gaps: readonly CoverageGapView[],
    now: Date,
  ): Promise<GapEventRow[]> {
    const rows = await this.history.expiredAcceptances(projectId, now);
    const events: GapEventRow[] = [];
    for (const row of rows) {
      const state = await this.gaps.stateOfGap(projectId, row, now, gaps);
      events.push(
        gapEventRow(projectId, 'expired', state, row.expiresAt ?? now, { acceptanceId: row.id }),
      );
    }
    return events;
  }

  private async requireProject(projectIdInput: string): Promise<string> {
    const projectId = await this.access.authorizeProjectScope(projectIdInput);
    if (projectId === null) throw new NotFoundError('Project');
    return projectId;
  }
}

function toGapState(row: {
  subjectKey: string;
  gapId: string;
  type: string;
  severity: string;
  reason: string;
  entityType: string;
  entityId: string;
  entityKey: string;
  entityTitle: string;
  riskLevel: string | null;
}): GapState {
  return {
    subjectKey: row.subjectKey,
    gapId: row.gapId,
    type: row.type as GapState['type'],
    severity: row.severity as GapState['severity'],
    reason: row.reason,
    entityType: row.entityType as GapState['entityType'],
    entityId: row.entityId,
    entityKey: row.entityKey,
    entityTitle: row.entityTitle,
    riskLevel: row.riskLevel as GapState['riskLevel'],
  };
}
