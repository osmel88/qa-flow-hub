import {
  PORTFOLIO_HEALTH_STATUSES,
  PORTFOLIO_READINESS_STATES,
  PORTFOLIO_RELEASE_STATUSES,
} from '@qa-flow-hub/shared';
import type {
  Measured,
  PortfolioHealthReason,
  PortfolioHealthStatus,
  PortfolioProjectRow,
  PortfolioQuery,
  PortfolioReadiness,
  PortfolioReadinessState,
  PortfolioReleaseRow,
  PortfolioReleaseStatus,
  OrganizationPortfolioView,
  ReadinessDecision,
} from '@qa-flow-hub/shared';
import { Badge, Button, DataState, SelectField, TextField } from '@qa-flow-hub/ui';
import type { BadgeTone } from '@qa-flow-hub/ui';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { portfolioApi } from '../api/endpoints';
import { ExportButton } from '../components/ExportButton';
import { PageHeader } from '../components/PageHeader';
import { Kpi, formatNumber, formatPercent } from '../components/analytics/charts';
import { humanize } from '../components/status';
import { formatDateTime } from '../i18n/format';
import { t } from '../i18n/i18n';
import type { MessageKey } from '../i18n/messages/en';
import { useProject } from '../project/project-context';

const HEALTH_TONE: Record<PortfolioHealthStatus, BadgeTone> = {
  critical: 'danger',
  needs_attention: 'warning',
  insufficient_data: 'neutral',
  healthy: 'success',
};

const DECISION_TONE: Record<ReadinessDecision, BadgeTone> = {
  go: 'success',
  go_with_risks: 'warning',
  no_go: 'danger',
  insufficient_data: 'neutral',
};

function measured<T>(value: Measured<T>, render: (v: T) => React.ReactNode): React.ReactNode {
  if (value.state === 'value') return render(value.value);
  return (
    <span className="muted">
      {value.state === 'insufficient_data'
        ? t('orgAnalytics.insufficient', { sample: value.sample, required: value.required })
        : t(`orgAnalytics.unavailable.${value.reason}` as MessageKey)}
    </span>
  );
}

function reasonText(reason: PortfolioHealthReason): string {
  return t(`orgAnalytics.reason.${reason.code}` as MessageKey, {
    count: reason.count ?? 0,
    value: reason.value ?? 0,
    threshold: reason.threshold ?? 0,
  });
}

function readinessLabel(state: PortfolioReadinessState): string {
  return state === 'not_captured' || state === 'no_release'
    ? t(`orgAnalytics.readinessState.${state}` as MessageKey)
    : t(`releaseReadiness.decision.${state}` as MessageKey);
}

function ReadinessCell({
  readiness,
}: {
  readiness: Measured<PortfolioReadiness>;
}): React.JSX.Element {
  return (
    <>
      {measured(readiness, (value) => (
        <>
          <Badge tone={DECISION_TONE[value.decision]}>
            {t(`releaseReadiness.decision.${value.decision}` as MessageKey)}
          </Badge>
          <div className="muted small">
            {t('orgAnalytics.captured', { date: formatDateTime(value.capturedAt) })}
          </div>
        </>
      ))}
    </>
  );
}

const signed = (value: number | null): string =>
  value === null ? '—' : value > 0 ? `+${formatNumber(value)}` : formatNumber(value);

/** Organization analytics (S8-F4): portfolio of the projects the caller may analyse. */
export function OrganizationAnalyticsPage(): React.JSX.Element {
  const navigate = useNavigate();
  const { projects, selectProject } = useProject();
  const [projectId, setProjectId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [readiness, setReadiness] = useState('');
  const [health, setHealth] = useState('');
  const [releaseStatus, setReleaseStatus] = useState('');
  const invalidPeriod = from !== '' && to !== '' && from > to;

  const filters: PortfolioQuery = {
    ...(projectId === '' ? {} : { projectId }),
    ...(from === '' ? {} : { from }),
    ...(to === '' ? {} : { to }),
    ...(readiness === '' ? {} : { readiness: readiness as PortfolioReadinessState }),
    ...(health === '' ? {} : { health: health as PortfolioHealthStatus }),
    ...(releaseStatus === '' ? {} : { releaseStatus: releaseStatus as PortfolioReleaseStatus }),
  };
  const view = useQuery({
    queryKey: ['portfolio', filters],
    queryFn: () => portfolioApi.get(filters),
    enabled: !invalidPeriod,
    // History points are written by a worker, not by this user.
    staleTime: 0,
    refetchOnMount: 'always',
  });

  const open = (id: string, path: string) => {
    selectProject(id);
    void navigate(path);
  };
  const any = { value: '', label: t('orgAnalytics.any') };

  return (
    <>
      <PageHeader
        title={t('orgAnalytics.title')}
        description={t('orgAnalytics.description')}
        actions={
          <ExportButton
            label={t('orgAnalytics.export')}
            fallbackName="portfolio.csv"
            download={() => portfolioApi.export(filters)}
          />
        }
      />
      <section className="card" aria-labelledby="org-analytics-filters">
        <h2 id="org-analytics-filters">{t('orgAnalytics.filters')}</h2>
        <div className="filters">
          <SelectField
            label={t('orgAnalytics.project')}
            aria-label={t('orgAnalytics.project')}
            value={projectId}
            options={[
              { value: '', label: t('orgAnalytics.allProjects') },
              ...projects.map((project) => ({
                value: project.id,
                label: `${project.key} · ${project.name}`,
              })),
            ]}
            onChange={(event) => {
              setProjectId(event.target.value);
            }}
          />
          <TextField
            label={t('orgAnalytics.from')}
            type="date"
            value={from}
            onChange={(event) => {
              setFrom(event.target.value);
            }}
          />
          <TextField
            label={t('orgAnalytics.to')}
            type="date"
            value={to}
            error={invalidPeriod ? t('orgAnalytics.invalidPeriod') : undefined}
            onChange={(event) => {
              setTo(event.target.value);
            }}
          />
          <SelectField
            label={t('orgAnalytics.health')}
            aria-label={t('orgAnalytics.health')}
            value={health}
            options={[
              any,
              ...PORTFOLIO_HEALTH_STATUSES.map((status) => ({
                value: status,
                label: t(`orgAnalytics.status.${status}` as MessageKey),
              })),
            ]}
            onChange={(event) => {
              setHealth(event.target.value);
            }}
          />
          <SelectField
            label={t('orgAnalytics.readiness')}
            aria-label={t('orgAnalytics.readiness')}
            value={readiness}
            options={[
              any,
              ...PORTFOLIO_READINESS_STATES.map((state) => ({
                value: state,
                label: readinessLabel(state),
              })),
            ]}
            onChange={(event) => {
              setReadiness(event.target.value);
            }}
          />
          <SelectField
            label={t('orgAnalytics.releaseStatus')}
            aria-label={t('orgAnalytics.releaseStatus')}
            value={releaseStatus}
            options={[
              any,
              ...PORTFOLIO_RELEASE_STATUSES.map((status) => ({
                value: status,
                label: humanize(status),
              })),
            ]}
            onChange={(event) => {
              setReleaseStatus(event.target.value);
            }}
          />
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setProjectId('');
              setFrom('');
              setTo('');
              setReadiness('');
              setHealth('');
              setReleaseStatus('');
            }}
          >
            {t('orgAnalytics.clear')}
          </Button>
        </div>
      </section>
      <DataState isPending={view.isPending && !invalidPeriod} error={view.error}>
        {view.data !== undefined && (
          <Portfolio
            data={view.data}
            onOpenProject={(id) => {
              open(id, '/dashboard');
            }}
            onOpenRelease={(release) => {
              open(release.project.id, `/releases/${release.id}`);
            }}
          />
        )}
      </DataState>
    </>
  );
}

function Portfolio({
  data,
  onOpenProject,
  onOpenRelease,
}: {
  data: OrganizationPortfolioView;
  onOpenProject: (projectId: string) => void;
  onOpenRelease: (release: PortfolioReleaseRow) => void;
}): React.JSX.Element {
  const { summary } = data;
  return (
    <>
      <section className="dashboard-section" aria-labelledby="org-summary">
        <h2 id="org-summary">{t('orgAnalytics.summary')}</h2>
        <p className="muted small">
          {t('orgAnalytics.range', {
            from: data.range.from,
            to: data.range.to,
            date: formatDateTime(data.computedAt),
          })}{' '}
          {t('orgAnalytics.shown', { shown: summary.projects, visible: summary.visibleProjects })}
        </p>
        <div className="metrics">
          <Kpi label={t('orgAnalytics.kpi.projects')} value={String(summary.projects)} />
          <Kpi label={t('orgAnalytics.kpi.critical')} value={String(summary.byHealth.critical)} />
          <Kpi
            label={t('orgAnalytics.kpi.needsAttention')}
            value={String(summary.byHealth.needs_attention)}
          />
          <Kpi
            label={t('orgAnalytics.kpi.insufficient')}
            value={String(summary.insufficientEvidence)}
            detail={t('orgAnalytics.kpi.notTracked', { count: summary.notTracked })}
          />
          <Kpi
            label={t('orgAnalytics.kpi.criticalDefects')}
            value={String(summary.criticalDefects)}
          />
          <Kpi label={t('orgAnalytics.kpi.criticalGaps')} value={String(summary.criticalGaps)} />
          <Kpi label={t('orgAnalytics.kpi.highRisk')} value={String(summary.highCriticalRisk)} />
          <Kpi
            label={t('orgAnalytics.kpi.flaky')}
            value={String(summary.flaky)}
            detail={t('orgAnalytics.kpi.suspect', { count: summary.suspect })}
          />
          <Kpi
            label={t('orgAnalytics.kpi.openReleases')}
            value={String(summary.releases.open)}
            detail={t('orgAnalytics.kpi.published', { count: summary.releases.publishedInRange })}
          />
          <Kpi label={t('orgAnalytics.kpi.noGo')} value={String(summary.releases.noGo)} />
          <Kpi
            label={t('orgAnalytics.kpi.goWithRisks')}
            value={String(summary.releases.goWithRisks)}
            detail={t('orgAnalytics.kpi.notCaptured', { count: summary.releases.notCaptured })}
          />
        </div>
        <details className="card">
          <summary>{t('orgAnalytics.rules.title')}</summary>
          <p>{t('orgAnalytics.rules.intro')}</p>
          <ul>
            <li>{t('orgAnalytics.rules.critical')}</li>
            <li>{t('orgAnalytics.rules.attention')}</li>
            <li>{t('orgAnalytics.rules.insufficient')}</li>
            <li>{t('orgAnalytics.rules.healthy')}</li>
          </ul>
          <p className="muted small">{t('orgAnalytics.rules.source')}</p>
        </details>
      </section>

      <section className="card" aria-labelledby="org-projects">
        <h2 id="org-projects">{t('orgAnalytics.projects')}</h2>
        {data.projects.length === 0 ? (
          <p className="muted">{t('orgAnalytics.noProjects')}</p>
        ) : (
          <div className="table-scroll">
            <table className="table table--compact">
              <thead>
                <tr>
                  <th>{t('orgAnalytics.col.project')}</th>
                  <th>{t('orgAnalytics.col.status')}</th>
                  <th>{t('orgAnalytics.col.release')}</th>
                  <th>{t('orgAnalytics.col.readiness')}</th>
                  <th>{t('orgAnalytics.col.defects')}</th>
                  <th>{t('orgAnalytics.col.risk')}</th>
                  <th>{t('orgAnalytics.col.gaps')}</th>
                  <th>{t('orgAnalytics.col.passRate')}</th>
                  <th>{t('orgAnalytics.col.flaky')}</th>
                  <th>{t('orgAnalytics.col.trend')}</th>
                  <th>{t('orgAnalytics.col.activity')}</th>
                </tr>
              </thead>
              <tbody>
                {data.projects.map((row) => (
                  <ProjectRow key={row.projectId} row={row} onOpen={onOpenProject} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card" aria-labelledby="org-releases">
        <h2 id="org-releases">{t('orgAnalytics.releases')}</h2>
        <p className="muted small">{t('orgAnalytics.releasesHint')}</p>
        {data.releases.length === 0 ? (
          <p className="muted">{t('orgAnalytics.noReleases')}</p>
        ) : (
          <table className="table table--compact">
            <thead>
              <tr>
                <th>{t('orgAnalytics.col.project')}</th>
                <th>{t('orgAnalytics.col.version')}</th>
                <th>{t('orgAnalytics.col.releaseStatus')}</th>
                <th>{t('orgAnalytics.col.date')}</th>
                <th>{t('orgAnalytics.col.readiness')}</th>
                <th>{t('orgAnalytics.col.findings')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.releases.map((release) => (
                <tr key={release.id}>
                  <td>{release.project.key}</td>
                  <td>
                    {release.name} {release.version}
                  </td>
                  <td>{humanize(release.status)}</td>
                  <td>
                    {release.releasedAt !== null
                      ? formatDateTime(release.releasedAt)
                      : (release.targetDate ?? '—')}
                  </td>
                  <td>
                    <ReadinessCell readiness={release.readiness} />
                  </td>
                  <td>
                    {measured(release.readiness, (value) => (
                      <>
                        {value.blockers} / {value.warnings}
                        {value.reasons.length > 0 && (
                          <div className="muted small">
                            {value.reasons.map(humanize).join(', ')}
                          </div>
                        )}
                      </>
                    ))}
                  </td>
                  <td>
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => {
                        onOpenRelease(release);
                      }}
                    >
                      {t('orgAnalytics.openRelease')}
                      <span className="visually-hidden"> {release.name}</span>
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="card" aria-labelledby="org-trend">
        <h2 id="org-trend">{t('orgAnalytics.trend')}</h2>
        <p className="muted small">
          {t('orgAnalytics.trendHint', {
            granularity: t(`orgAnalytics.granularity.${data.granularity}` as MessageKey),
          })}
        </p>
        {data.trend.every((bucket) => bucket.trackedProjects === 0) ? (
          <p className="muted">{t('orgAnalytics.noTrend')}</p>
        ) : (
          <div className="table-scroll">
            <table className="table table--compact">
              <thead>
                <tr>
                  <th>{t('orgAnalytics.col.interval')}</th>
                  <th>{t('orgAnalytics.col.tracked')}</th>
                  <th>{t('orgAnalytics.col.passRate')}</th>
                  <th>{t('orgAnalytics.col.verdicts')}</th>
                  <th>{t('orgAnalytics.col.criticalHighGaps')}</th>
                  <th>{t('orgAnalytics.col.highCriticalRisk')}</th>
                  <th>{t('orgAnalytics.col.criticalDefects')}</th>
                  <th>{t('orgAnalytics.col.snapshots')}</th>
                </tr>
              </thead>
              <tbody>
                {data.trend
                  .filter((bucket) => bucket.trackedProjects > 0)
                  .map((bucket) => (
                    <tr key={bucket.start}>
                      <td>
                        {bucket.start === bucket.end
                          ? bucket.start
                          : `${bucket.start} – ${bucket.end}`}
                      </td>
                      <td>{bucket.trackedProjects}</td>
                      <td>{formatPercent(bucket.passRate)}</td>
                      <td>{bucket.verdicts}</td>
                      <td>{bucket.criticalHighGaps}</td>
                      <td>{bucket.highCriticalRisk}</td>
                      <td>{bucket.criticalDefects}</td>
                      <td>
                        {bucket.readiness.go} / {bucket.readiness.go_with_risks} /{' '}
                        {bucket.readiness.no_go} / {bucket.readiness.insufficient_data}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

function ProjectRow({
  row,
  onOpen,
}: {
  row: PortfolioProjectRow;
  onOpen: (projectId: string) => void;
}): React.JSX.Element {
  return (
    <tr data-testid={`portfolio-row-${row.key}`}>
      <td>
        <Button
          type="button"
          variant="secondary"
          aria-label={t('orgAnalytics.openProject', { project: row.name })}
          onClick={() => {
            onOpen(row.projectId);
          }}
        >
          {row.key}
        </Button>
        <div>{row.name}</div>
        {row.trackedAt !== null && (
          <div className="muted small">
            {t('orgAnalytics.metricsAsOf', { date: formatDateTime(row.trackedAt) })}
          </div>
        )}
      </td>
      <td>
        <Badge tone={HEALTH_TONE[row.health.status]}>
          {t(`orgAnalytics.status.${row.health.status}` as MessageKey)}
        </Badge>
        {row.health.reasons.length > 0 && (
          <ul className="plain-list small">
            {row.health.reasons.map((reason) => (
              <li key={reason.code}>{reasonText(reason)}</li>
            ))}
          </ul>
        )}
      </td>
      <td>
        {row.release === null ? (
          <span className="muted">{t('orgAnalytics.unavailable.no_release')}</span>
        ) : (
          <>
            {row.release.name} {row.release.version}
            <div className="muted small">{humanize(row.release.status)}</div>
          </>
        )}
      </td>
      <td>
        <ReadinessCell readiness={row.readiness} />
      </td>
      <td>
        {row.defects.open} / {row.defects.critical} / {row.defects.high}
      </td>
      <td>{measured(row.risk, (value) => `${value.high} / ${value.critical}`)}</td>
      <td>{measured(row.gaps, (value) => `${value.total} / ${value.critical} / ${value.high}`)}</td>
      <td>
        {measured(row.passRate, (value) => (
          <>
            {formatPercent(value.rate)}
            <div className="muted small">
              {t('orgAnalytics.passRateDetail', {
                verdicts: value.verdicts,
                days: value.windowDays,
              })}
            </div>
          </>
        ))}
      </td>
      <td>{measured(row.flaky, (value) => `${value.flaky} / ${value.suspect}`)}</td>
      <td>
        {measured(row.trend, (value) => (
          <>
            {t(`orgAnalytics.trend.${value.direction}` as MessageKey)}
            <div className="muted small">
              {t('orgAnalytics.trend.detail', {
                since: value.since,
                gaps: signed(value.gapsDelta),
                risk: signed(value.riskDelta),
                passRate: signed(value.passRateDelta),
              })}
            </div>
          </>
        ))}
      </td>
      <td>{formatDateTime(row.lastActivityAt)}</td>
    </tr>
  );
}
