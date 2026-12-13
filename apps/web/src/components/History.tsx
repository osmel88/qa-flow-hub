import type {
  CoverageGapEventKind,
  ReadinessSnapshotSettings,
  ReadinessSnapshotTrigger,
  TrendPoint,
} from '@qa-flow-hub/shared';
import { Badge, Button, DataState } from '@qa-flow-hub/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { coverageGapsApi, qaMetricsApi, releasesApi } from '../api/endpoints';
import { ApiError } from '../api/http-client';
import { t } from '../i18n/i18n';
import { formatDateTime, formatNumber } from '../i18n/format';
import type { MessageKey } from '../i18n/messages/en';
import { READINESS_TONE, decisionLabel } from './ReleaseReadiness';
import { TrendChart, formatPercent } from './analytics/charts';

export function triggerLabel(trigger: ReadinessSnapshotTrigger): string {
  return t(`history.snapshots.trigger.${trigger}` as MessageKey);
}

function eventLabel(event: CoverageGapEventKind): string {
  return t(`history.gapHistory.event.${event}` as MessageKey);
}

const yesNo = (value: boolean) => (value ? t('history.yes') : t('history.no'));

/** Readiness snapshots of a release (S8-F2), with manual capture while it is open. */
export function ReadinessSnapshots({
  releaseId,
  canCapture,
}: {
  releaseId: string;
  canCapture: boolean;
}): React.JSX.Element {
  const client = useQueryClient();
  const [message, setMessage] = useState<string | null>(null);
  const list = useQuery({
    queryKey: ['releases', 'readiness', releaseId, 'snapshots'],
    queryFn: () => releasesApi.snapshots(releaseId),
  });
  const capture = useMutation({
    mutationFn: () => releasesApi.captureSnapshot(releaseId),
    onSuccess: async () => {
      setMessage(t('history.snapshots.captured'));
      await client.invalidateQueries({ queryKey: ['releases', 'readiness', releaseId] });
    },
    onError: (cause) => {
      setMessage(cause instanceof ApiError ? cause.message : t('apiError.unknown'));
    },
  });
  const data = list.data;
  const open = data !== undefined && ['planned', 'in_progress'].includes(data.release.status);
  return (
    <section aria-labelledby="readiness-snapshots" data-testid="readiness-snapshots">
      <h3 id="readiness-snapshots">{t('history.snapshots.title')}</h3>
      <p className="muted">{t('history.snapshots.description')}</p>
      {canCapture && open && (
        <p>
          <Button
            variant="secondary"
            loading={capture.isPending}
            onClick={() => {
              capture.mutate();
            }}
          >
            {t('history.snapshots.capture')}
          </Button>
        </p>
      )}
      {message !== null && <p role="status">{message}</p>}
      <DataState isPending={list.isPending} error={list.error} isEmpty={false}>
        {data !== undefined && (
          <>
            {data.publishedWithoutSnapshot && (
              <p role="note" data-testid="published-without-snapshot">
                <Badge tone="neutral">{t('history.snapshots.publishedWithout')}</Badge>
              </p>
            )}
            {data.snapshots.length === 0 ? (
              <p className="muted">{t('history.snapshots.none')}</p>
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">{t('history.snapshots.capturedAt')}</th>
                    <th scope="col">{t('history.snapshots.trigger')}</th>
                    <th scope="col">{t('history.snapshots.decision')}</th>
                    <th scope="col">{t('history.snapshots.counts')}</th>
                    <th scope="col">{t('history.snapshots.capturedBy')}</th>
                    <th scope="col">
                      <span className="visually-hidden">{t('history.snapshots.open')}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.snapshots.map((snapshot) => (
                    <tr key={snapshot.id} data-testid={`snapshot-${snapshot.trigger}`}>
                      <td>{formatDateTime(snapshot.capturedAt)}</td>
                      <td>{triggerLabel(snapshot.trigger)}</td>
                      <td>
                        <Badge tone={READINESS_TONE[snapshot.decision]}>
                          {decisionLabel(snapshot.decision)}
                        </Badge>
                      </td>
                      <td>
                        {formatNumber(snapshot.blockers)} / {formatNumber(snapshot.warnings)}
                      </td>
                      <td>{snapshot.capturedBy?.name ?? '—'}</td>
                      <td>
                        <Link
                          to={`/print/releases/${releaseId}/readiness?snapshot=${snapshot.id}`}
                          target="_blank"
                          rel="noopener"
                        >
                          {t('history.snapshots.open')}
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </>
        )}
      </DataState>
    </section>
  );
}

/** Open gaps per day, replayed from the gap events (S8-F2). */
export function GapTrendCard({ projectId }: { projectId: string }): React.JSX.Element {
  const trend = useQuery({
    queryKey: ['coverage-gaps', projectId, 'trend'],
    queryFn: () => coverageGapsApi.trend(projectId),
  });
  const points = trend.data?.points ?? [];
  return (
    <section className="card" aria-labelledby="coverage-gap-trend">
      <h2 id="coverage-gap-trend">{t('history.gapTrend.title')}</h2>
      <p className="muted">{t('history.gapTrend.description')}</p>
      <DataState isPending={trend.isPending} error={trend.error} isEmpty={false}>
        {trend.data?.trackedSince != null && (
          <p>{t('history.trackedSince', { date: formatDateTime(trend.data.trackedSince) })}</p>
        )}
        {points.length === 0 ? (
          <p className="muted" data-testid="gap-trend-empty">
            {t('history.gapTrend.none')}
          </p>
        ) : (
          <table className="table" data-testid="gap-trend">
            <thead>
              <tr>
                <th scope="col">{t('history.gapTrend.date')}</th>
                <th scope="col">{t('history.gapTrend.total')}</th>
                <th scope="col">{t('history.gapTrend.critical')}</th>
                <th scope="col">{t('history.gapTrend.high')}</th>
                <th scope="col">{t('history.gapTrend.accepted')}</th>
                <th scope="col">{t('history.gapTrend.opened')}</th>
                <th scope="col">{t('history.gapTrend.resolved')}</th>
              </tr>
            </thead>
            <tbody>
              {[...points].reverse().map((point) => (
                <tr key={point.date}>
                  <td>{point.date}</td>
                  <td>{formatNumber(point.total)}</td>
                  <td>{formatNumber(point.bySeverity.critical)}</td>
                  <td>{formatNumber(point.bySeverity.high)}</td>
                  <td>{formatNumber(point.accepted)}</td>
                  <td>{formatNumber(point.opened)}</td>
                  <td>{formatNumber(point.resolved)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </DataState>
    </section>
  );
}

/** The recorded events of one item's gaps, on demand. */
export function GapHistory({
  projectId,
  gapId,
}: {
  projectId: string;
  gapId: string;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const history = useQuery({
    queryKey: ['coverage-gaps', projectId, 'history', gapId],
    queryFn: () => coverageGapsApi.history(projectId, gapId),
    enabled: open,
  });
  const events = history.data?.events ?? [];
  return (
    <div>
      <Button
        variant="secondary"
        aria-expanded={open}
        onClick={() => {
          setOpen((value) => !value);
        }}
      >
        {open ? t('history.gapHistory.hide') : t('history.gapHistory.show')}
      </Button>
      {open && (
        <DataState isPending={history.isPending} error={history.error} isEmpty={false}>
          {events.length === 0 ? (
            <p className="muted">{t('history.gapHistory.none')}</p>
          ) : (
            <ol data-testid={`gap-history-${gapId}`}>
              {events.map((event) => (
                <li key={event.id}>
                  <strong>{eventLabel(event.event)}</strong> ·{' '}
                  {t(`coverageGaps.type.${event.type}` as MessageKey)}
                  {event.previous !== null &&
                    event.previous.type !== event.type &&
                    ` ${t('history.gapHistory.from', {
                      type: t(`coverageGaps.type.${event.previous.type}` as MessageKey),
                    })}`}{' '}
                  <small className="muted">
                    {formatDateTime(event.occurredAt)}
                    {event.actor !== null && ` · ${event.actor.name}`}
                  </small>
                </li>
              ))}
            </ol>
          )}
        </DataState>
      )}
    </div>
  );
}

/** Project quality points (S8-F2): change points and daily values, never backfilled. */
export function QualityTrendCard({ projectId }: { projectId: string }): React.JSX.Element {
  const trend = useQuery({
    queryKey: ['quality-trend', projectId],
    queryFn: () => qaMetricsApi.qualityTrend(projectId),
  });
  const view = trend.data;
  const chart: TrendPoint[] = (view?.daily ?? []).map((day) => ({
    bucketStart: day.date,
    bucketEnd: day.date,
    results: 0,
    passRate: day.metrics.execution.passRate,
    coverage: day.metrics.coverage.coverage,
    defectsCreated: 0,
    defectsClosed: 0,
    defectsOpen: day.metrics.defects.open,
  }));
  return (
    <section className="card" aria-labelledby="quality-trend">
      <h2 id="quality-trend">{t('history.quality.title')}</h2>
      <p className="muted">{t('history.quality.description')}</p>
      <DataState isPending={trend.isPending} error={trend.error} isEmpty={false}>
        {view !== undefined && (
          <>
            {view.trackedSince === null ? (
              <p className="muted" data-testid="quality-trend-empty">
                {t('history.quality.none')}
              </p>
            ) : (
              <>
                <p>{t('history.trackedSince', { date: formatDateTime(view.trackedSince) })}</p>
                {chart.length > 0 && (
                  <TrendChart
                    title={t('history.quality.chart')}
                    points={chart}
                    series={[
                      { key: 'passRate', label: t('history.quality.passRate'), unit: 'percent' },
                      { key: 'coverage', label: t('history.quality.coverage'), unit: 'percent' },
                    ]}
                  />
                )}
                <table className="table" data-testid="quality-points">
                  <thead>
                    <tr>
                      <th scope="col">{t('history.quality.recordedAt')}</th>
                      <th scope="col">{t('history.quality.passRate')}</th>
                      <th scope="col">{t('history.quality.coverage')}</th>
                      <th scope="col">{t('history.quality.gaps')}</th>
                      <th scope="col">{t('history.quality.criticalUncovered')}</th>
                      <th scope="col">{t('history.quality.openDefects')}</th>
                      <th scope="col">{t('history.quality.flaky')}</th>
                      <th scope="col">{t('history.quality.riskCritical')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...view.points].reverse().map((point) => (
                      <tr key={point.recordedAt}>
                        <td>{formatDateTime(point.recordedAt)}</td>
                        <td>{formatPercent(point.metrics.execution.passRate)}</td>
                        <td>{formatPercent(point.metrics.coverage.coverage)}</td>
                        <td>{formatNumber(point.metrics.gaps.total)}</td>
                        <td>{formatNumber(point.metrics.gaps.criticalRiskUncovered)}</td>
                        <td>{formatNumber(point.metrics.defects.open)}</td>
                        <td>{formatNumber(point.metrics.flaky.flaky)}</td>
                        <td>{formatNumber(point.metrics.risk.byLevel.critical)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
            {view.readiness.length > 0 && (
              <>
                <h3>{t('history.quality.readiness')}</h3>
                <ul>
                  {view.readiness.map((snapshot) => (
                    <li key={snapshot.id}>
                      <Link
                        to={`/print/releases/${snapshot.releaseId}/readiness?snapshot=${snapshot.id}`}
                        target="_blank"
                        rel="noopener"
                      >
                        {snapshot.release.name} · {snapshot.release.version}
                      </Link>{' '}
                      <Badge tone={READINESS_TONE[snapshot.decision]}>
                        {decisionLabel(snapshot.decision)}
                      </Badge>{' '}
                      <small className="muted">
                        {triggerLabel(snapshot.trigger)} · {formatDateTime(snapshot.capturedAt)}
                      </small>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}
      </DataState>
    </section>
  );
}

/** What a snapshot was decided with. */
export function SnapshotSettings({
  settings,
}: {
  settings: ReadinessSnapshotSettings | null;
}): React.JSX.Element | null {
  if (settings === null) return null;
  return (
    <p data-testid="snapshot-settings">
      <strong>{t('history.snapshots.settings')}:</strong>{' '}
      {t('history.snapshots.settingsLine', {
        days: settings.coverageGaps.recentExecutionDays,
        blocked: yesNo(settings.coverageGaps.blockedCountsAsEvidence),
        review: yesNo(settings.review.reviewRequired),
      })}{' '}
      <span data-testid="snapshot-quality">
        {settings.quality === undefined
          ? t('history.snapshots.qualityUnknown')
          : t(
              settings.quality.version === 0
                ? 'history.snapshots.qualityDefaults'
                : 'history.snapshots.quality',
              {
                version: settings.quality.version,
                minVerdicts: settings.quality.config.readiness.minVerdicts,
                maxFailedRate: settings.quality.config.readiness.maxFailedRate,
              },
            )}
      </span>
    </p>
  );
}
