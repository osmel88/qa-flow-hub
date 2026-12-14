import { Injectable } from '@nestjs/common';
import {
  DEFAULT_PROJECT_QUALITY_CONFIG,
  HIGH_DEFECT_SEVERITIES,
  type Measured,
  type OrganizationPortfolioView,
  PORTFOLIO_RELEASE_LIMIT,
  type PortfolioProjectRow,
  type PortfolioQuery,
  type PortfolioReadiness,
  type PortfolioReleaseRef,
  type PortfolioReleaseRow,
  type ProjectQualityMetrics,
  type QualitySettingsInForce,
  type ReadinessDecision,
  criticalDefects,
  measuredValue,
  portfolioGranularity,
  portfolioHealth,
  portfolioSummary,
  portfolioTrend,
  portfolioTrendBuckets,
  readinessStateOf,
  resolveHistoryRange,
  unavailable,
  verdictsOf,
} from '@qa-flow-hub/shared';
import { ForbiddenError, NotFoundError } from '../../errors';
import { ProjectAccessService } from '../projects/project-access.service';
import { AnalyticsRepository, ProjectRef } from './analytics.repository';
import { PointRow, PortfolioRepository, ReleaseRow, SnapshotRow } from './portfolio.repository';

const DAY_MS = 86_400_000;
const OPEN_RELEASE = new Set(['planned', 'in_progress']);

/**
 * Organization analytics (S8-F4). Authorization first (the projects where the
 * caller holds `analytics.read`, plus `data.export` for the CSV), then a fixed
 * number of batched reads over the S8-F2 quality points and readiness
 * snapshots — never the live per-project computations — and finally the
 * shared pure rules (health, trend, summary).
 */
@Injectable()
export class PortfolioService {
  constructor(
    private readonly portfolioRepository: PortfolioRepository,
    private readonly analytics: AnalyticsRepository,
    private readonly access: ProjectAccessService,
  ) {}

  async portfolio(
    query: PortfolioQuery,
    options: { forExport?: boolean } = {},
  ): Promise<OrganizationPortfolioView> {
    const now = new Date();
    const range = resolveHistoryRange(query, now);
    const since = new Date(`${range.from}T00:00:00Z`);
    const until = new Date(Date.parse(`${range.to}T00:00:00Z`) + DAY_MS);
    const granularity = portfolioGranularity(range);

    const visible = await this.allowedProjects(options.forExport === true);
    const scoped = await this.narrow(visible, query.projectId);
    const ids = scoped.map((project) => project.id);

    const data =
      ids.length === 0
        ? null
        : await this.portfolioRepository.read(async (tx) => ({
            latest: await this.portfolioRepository.latestPoints(tx, ids),
            states: await this.portfolioRepository.historyStates(tx, ids),
            defects: await this.portfolioRepository.openDefects(tx, ids),
            releases: await this.portfolioRepository.releases(tx, ids, since, until),
            activity: await this.portfolioRepository.lastActivity(tx, ids),
          }));

    const snapshots =
      data === null
        ? []
        : await this.portfolioRepository.read((tx) =>
            this.portfolioRepository.latestSnapshots(
              tx,
              data.releases.map((release) => release.id),
            ),
          );
    const snapshotByRelease = new Map(snapshots.map((row) => [row.releaseId, row]));
    const readinessOf = (releaseId: string | undefined): Measured<PortfolioReadiness> => {
      if (releaseId === undefined) return unavailable('no_release');
      const snapshot = snapshotByRelease.get(releaseId);
      return snapshot === undefined
        ? unavailable('not_captured')
        : measuredValue(toReadiness(snapshot));
    };

    const latestByProject = new Map((data?.latest ?? []).map((row) => [row.projectId, row]));
    const trackedAt = new Map((data?.states ?? []).map((row) => [row.projectId, row.computedAt]));
    const releasesByProject = groupBy(data?.releases ?? [], (row) => row.projectId);

    const allRows = scoped.map((project) => {
      const current = currentRelease(releasesByProject.get(project.id) ?? []);
      const defects = defectsOf(data?.defects ?? [], project.id);
      return this.row(
        project,
        latestByProject.get(project.id),
        trackedAt.get(project.id) ?? null,
        current,
        readinessOf(current?.id),
        defects,
        data?.activity.get(project.id) ?? null,
      );
    });

    const rows = allRows.filter(
      (row) =>
        (query.health === undefined || row.health.status === query.health) &&
        (query.readiness === undefined || readinessStateOf(row) === query.readiness),
    );
    const shownIds = rows.map((row) => row.projectId);
    const shown = new Set(shownIds);
    const projectById = new Map(scoped.map((project) => [project.id, project]));

    const releases: PortfolioReleaseRow[] = (data?.releases ?? [])
      .filter((release) => shown.has(release.projectId))
      .filter(
        (release) =>
          OPEN_RELEASE.has(release.status) ||
          (release.releasedAt !== null &&
            release.releasedAt >= since &&
            release.releasedAt < until),
      )
      .filter(
        (release) => query.releaseStatus === undefined || release.status === query.releaseStatus,
      )
      .sort(releaseOrder)
      .slice(0, PORTFOLIO_RELEASE_LIMIT)
      .map((release) => {
        const project = projectById.get(release.projectId)!;
        return {
          ...toReleaseRef(release),
          project: { id: project.id, key: project.key, name: project.name },
          readiness: readinessOf(release.id),
        };
      });

    let trend: OrganizationPortfolioView['trend'] = [];
    if (shownIds.length > 0) {
      const { points, inRange } = await this.portfolioRepository.read(async (tx) => ({
        points: await this.portfolioRepository.rangePoints(tx, shownIds, since, until),
        inRange: await this.portfolioRepository.snapshotsInRange(tx, shownIds, since, until),
      }));
      const byProject = new Map<
        string,
        Array<{ recordedAt: string; metrics: ProjectQualityMetrics }>
      >();
      for (const point of points) {
        const list = byProject.get(point.projectId) ?? [];
        list.push({
          recordedAt: point.recordedAt.toISOString(),
          metrics: point.metrics as ProjectQualityMetrics,
        });
        byProject.set(point.projectId, list);
      }
      for (const row of rows) row.trend = portfolioTrend(byProject.get(row.projectId) ?? [], range);
      trend = portfolioTrendBuckets(
        byProject,
        inRange.map((s) => ({
          capturedAt: s.capturedAt.toISOString(),
          decision: s.decision as ReadinessDecision,
        })),
        range,
        granularity,
      );
    }

    return {
      range,
      granularity,
      filters: {
        projectId: query.projectId ?? null,
        readiness: query.readiness ?? null,
        health: query.health ?? null,
        releaseStatus: query.releaseStatus ?? null,
      },
      computedAt: now.toISOString(),
      summary: portfolioSummary(visible.length, rows, releases, range),
      projects: rows,
      releases,
      trend,
    };
  }

  /** Active projects where the caller holds `analytics.read` (and `data.export`). */
  private async allowedProjects(forExport: boolean): Promise<ProjectRef[]> {
    const all = await this.analytics.activeProjects();
    let allowed = await this.access.projectsAllowing(
      'analytics.read',
      all.map((project) => project.id),
    );
    if (forExport) allowed = await this.access.projectsAllowing('data.export', allowed);
    const keep = new Set(allowed);
    return all.filter((project) => keep.has(project.id));
  }

  /**
   * The project filter: a project the caller cannot see (or of another
   * organization, or made up) is 404; one they see but may not analyse or
   * export is 403 — the same answers as the project routes.
   */
  private async narrow(
    visible: ProjectRef[],
    projectId: string | undefined,
  ): Promise<ProjectRef[]> {
    if (projectId === undefined) return visible;
    const match = visible.find((project) => project.id === projectId);
    if (match !== undefined) return [match];
    const exists = await this.analytics.activeProjects([projectId]);
    if (exists.length === 0 || !(await this.access.isVisible(projectId))) {
      throw new NotFoundError('Project');
    }
    throw new ForbiddenError('You are not allowed to analyse this project');
  }

  private row(
    project: ProjectRef,
    point: PointRow | undefined,
    trackedAt: Date | null,
    release: ReleaseRow | undefined,
    readiness: Measured<PortfolioReadiness>,
    defects: { open: number; critical: number; high: number },
    lastActivityAt: Date | null,
  ): PortfolioProjectRow {
    const metrics = point?.metrics as ProjectQualityMetrics | undefined;
    const settings = point?.settings as QualitySettingsInForce | undefined;
    const config = settings?.quality?.config ?? DEFAULT_PROJECT_QUALITY_CONFIG;
    const minVerdicts = config.qaMetrics.minVerdicts;
    const verdicts = metrics === undefined ? 0 : verdictsOf(metrics);
    const decision = readiness.state === 'value' ? readiness.value.decision : null;

    return {
      projectId: project.id,
      key: project.key,
      name: project.name,
      health: portfolioHealth({
        defects: { critical: defects.critical, high: defects.high },
        gaps:
          metrics === undefined
            ? null
            : { critical: metrics.gaps.bySeverity.critical, high: metrics.gaps.bySeverity.high },
        execution: metrics === undefined ? null : { verdicts, failed: metrics.execution.failed },
        flaky: metrics === undefined ? null : metrics.flaky.flaky,
        readiness: decision,
        settings: { minVerdicts, maxFailedRate: config.readiness.maxFailedRate },
      }),
      trackedAt: metrics === undefined ? null : (trackedAt ?? point!.recordedAt).toISOString(),
      configurationVersion: metrics === undefined ? null : (settings?.quality?.version ?? 0),
      release: release === undefined ? null : toReleaseRef(release),
      readiness,
      defects,
      risk:
        metrics === undefined
          ? unavailable('not_tracked_yet')
          : measuredValue({
              high: metrics.risk.byLevel.high,
              critical: metrics.risk.byLevel.critical,
            }),
      gaps:
        metrics === undefined
          ? unavailable('not_tracked_yet')
          : measuredValue({
              total: metrics.gaps.total,
              critical: metrics.gaps.bySeverity.critical,
              high: metrics.gaps.bySeverity.high,
              accepted: metrics.gaps.accepted,
            }),
      passRate:
        metrics === undefined
          ? unavailable('not_tracked_yet')
          : verdicts < minVerdicts || metrics.execution.passRate === null
            ? { state: 'insufficient_data', sample: verdicts, required: minVerdicts }
            : measuredValue({
                rate: metrics.execution.passRate,
                verdicts,
                windowDays: metrics.execution.windowDays,
              }),
      flaky:
        metrics === undefined
          ? unavailable('not_tracked_yet')
          : measuredValue({ flaky: metrics.flaky.flaky, suspect: metrics.flaky.suspect }),
      lastActivityAt: lastActivityAt?.toISOString() ?? null,
      trend:
        metrics === undefined
          ? unavailable('not_tracked_yet')
          : { state: 'insufficient_data', sample: 1, required: 2 },
    };
  }
}

function groupBy<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const list = out.get(key(row)) ?? [];
    list.push(row);
    out.set(key(row), list);
  }
  return out;
}

function defectsOf(
  groups: ReadonlyArray<{ projectId: string; severity: string; _count: { _all: number } }>,
  projectId: string,
): { open: number; critical: number; high: number } {
  const bySeverity: Record<string, number> = {};
  let open = 0;
  for (const group of groups) {
    if (group.projectId !== projectId) continue;
    bySeverity[group.severity] = (bySeverity[group.severity] ?? 0) + group._count._all;
    open += group._count._all;
  }
  return {
    open,
    critical: criticalDefects(bySeverity),
    high: HIGH_DEFECT_SEVERITIES.reduce((sum, s) => sum + (bySeverity[s] ?? 0), 0),
  };
}

/** Open releases by target date (undated last), then the most recently published. */
function releaseOrder(a: ReleaseRow, b: ReleaseRow): number {
  const openA = OPEN_RELEASE.has(a.status);
  const openB = OPEN_RELEASE.has(b.status);
  if (openA !== openB) return openA ? -1 : 1;
  if (openA) {
    const ta = a.targetDate?.getTime() ?? Number.POSITIVE_INFINITY;
    const tb = b.targetDate?.getTime() ?? Number.POSITIVE_INFINITY;
    return ta - tb || a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id);
  }
  return (
    (b.releasedAt?.getTime() ?? 0) - (a.releasedAt?.getTime() ?? 0) || a.id.localeCompare(b.id)
  );
}

/** The next open release; without one, the last published one. */
function currentRelease(releases: readonly ReleaseRow[]): ReleaseRow | undefined {
  return [...releases].sort(releaseOrder)[0];
}

function toReleaseRef(release: ReleaseRow): PortfolioReleaseRef {
  return {
    id: release.id,
    name: release.name,
    version: release.version,
    status: release.status,
    targetDate: release.targetDate?.toISOString().slice(0, 10) ?? null,
    releasedAt: release.releasedAt?.toISOString() ?? null,
  };
}

function toReadiness(snapshot: SnapshotRow): PortfolioReadiness {
  return {
    decision: snapshot.decision as ReadinessDecision,
    trigger: snapshot.trigger === 'released' ? 'released' : 'manual',
    capturedAt: snapshot.capturedAt.toISOString(),
    blockers: snapshot.blockers,
    warnings: snapshot.warnings,
    reasons: [...(snapshot.blockerCodes ?? []), ...(snapshot.warningCodes ?? [])].slice(0, 3),
  };
}
