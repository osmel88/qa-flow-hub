import {
  acceptanceDegrades,
  COVERAGE_GAP_ENTITY_TYPES,
  COVERAGE_GAP_SEVERITIES,
  COVERAGE_GAP_TYPES,
  RISK_LEVELS,
} from '@qa-flow-hub/shared';
import type {
  CoverageGapEntityType,
  CoverageGapSettings,
  CoverageGapSeverity,
  CoverageGapType,
  CoverageGapView,
  RiskLevel,
} from '@qa-flow-hub/shared';
import type { BadgeTone } from '@qa-flow-hub/ui';
import { Badge, Button, DataState, SelectField, TextAreaField, TextField } from '@qa-flow-hub/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { coverageGapsApi, environmentsApi } from '../api/endpoints';
import { ApiError } from '../api/http-client';
import { GapHistory, GapTrendCard } from '../components/History';
import { PageHeader } from '../components/PageHeader';
import { RiskBadge, riskEntityPath, riskLevelLabel } from '../components/Risk';
import { useProjectPermissions } from '../components/use-project-permissions';
import { useProject } from '../project/project-context';
import { NoProject } from './NoProject';
import { t } from '../i18n/i18n';
import { formatDateTime, formatNumber } from '../i18n/format';

const SEVERITY_TONE: Record<CoverageGapSeverity, BadgeTone> = {
  low: 'neutral',
  medium: 'warning',
  high: 'danger',
  critical: 'danger',
};
const SCOPE_PARAMS = ['releaseId', 'testPlanId', 'testCycleId', 'requirementId', 'workItemId'];

/** Localized from the reason code and values; the API's English message stays for API consumers. */
export function gapReason(gap: CoverageGapView): string {
  const v = gap.reason.values;
  switch (gap.reason.code) {
    case 'no_cases':
      return t('coverageGaps.reason.no_cases');
    case 'only_archived':
      return t('coverageGaps.reason.only_archived', { linked: v['linked'] ?? 0 });
    case 'only_unapproved':
      return t('coverageGaps.reason.only_unapproved', { linked: v['linked'] ?? 0 });
    case 'never_executed':
      return t('coverageGaps.reason.never_executed', { effective: v['effective'] ?? 0 });
    case 'stale':
      return t('coverageGaps.reason.stale', {
        days: v['days'] ?? 0,
        last:
          gap.evidence.lastExecutedAt === null ? '—' : formatDateTime(gap.evidence.lastExecutedAt),
      });
    case 'failed':
      return t('coverageGaps.reason.failed', { cases: v['cases'] ?? 0 });
    case 'blocked':
      return t('coverageGaps.reason.blocked', { cases: v['cases'] ?? 0 });
  }
}

/** Coverage gap detection (S7-F11): derived, filterable list plus the project settings. */
function oneOf<T extends string>(values: readonly T[], value: string | null): T | '' {
  return values.find((candidate) => candidate === value) ?? '';
}

export function CoverageGapsPage(): React.JSX.Element {
  const { activeProjectId } = useProject();
  const projectId = activeProjectId ?? '';
  const [params, setParams] = useSearchParams();
  // A notification link may preset these (S8-F5); the URL is only read once.
  const [type, setType] = useState<CoverageGapType | ''>(() =>
    oneOf(COVERAGE_GAP_TYPES, params.get('type')),
  );
  const [severity, setSeverity] = useState<CoverageGapSeverity | ''>(() =>
    oneOf(COVERAGE_GAP_SEVERITIES, params.get('severity')),
  );
  const [entityType, setEntityType] = useState<CoverageGapEntityType | ''>('');
  const [riskLevel, setRiskLevel] = useState<RiskLevel | ''>('');
  const [environmentId, setEnvironmentId] = useState('');
  const [acceptance, setAcceptance] = useState<'accepted' | 'unaccepted' | ''>(() =>
    oneOf(['accepted', 'unaccepted'] as const, params.get('acceptance')),
  );
  const { can } = useProjectPermissions(projectId);
  const scope = Object.fromEntries(
    SCOPE_PARAMS.flatMap((key) => {
      const value = params.get(key);
      return value === null || value === '' ? [] : [[key, value]];
    }),
  ) as Record<string, string>;
  const environments = useQuery({
    queryKey: ['environments', 'list', activeProjectId],
    queryFn: () => environmentsApi.list({ projectId }),
    enabled: activeProjectId !== null,
  });
  const gaps = useQuery({
    queryKey: [
      'coverage-gaps',
      activeProjectId,
      type,
      severity,
      entityType,
      riskLevel,
      environmentId,
      acceptance,
      scope,
    ],
    queryFn: () =>
      coverageGapsApi.list(projectId, {
        ...scope,
        ...(type === '' ? {} : { type }),
        ...(severity === '' ? {} : { severity }),
        ...(entityType === '' ? {} : { entityType }),
        ...(riskLevel === '' ? {} : { riskLevel }),
        ...(environmentId === '' ? {} : { environmentId }),
        ...(acceptance === '' ? {} : { acceptance }),
      }),
    enabled: activeProjectId !== null,
  });
  if (activeProjectId === null) return <NoProject />;
  const data = gaps.data?.data ?? [];
  const summary = gaps.data?.summary;
  return (
    <>
      <PageHeader
        title={t('coverageGaps.pageTitle')}
        description={t('coverageGaps.pageDescription')}
      />
      <section className="card" aria-labelledby="coverage-gaps-heading">
        <h2 id="coverage-gaps-heading">{t('coverageGaps.title')}</h2>
        {Object.keys(scope).length > 0 && (
          <p data-testid="coverage-gaps-scope">
            {t('coverageGaps.scoped')}{' '}
            <Button
              variant="secondary"
              onClick={() => {
                setParams({});
              }}
            >
              {t('coverageGaps.clearScope')}
            </Button>
          </p>
        )}
        <div className="filters">
          <SelectField
            label={t('coverageGaps.type')}
            value={type}
            options={[
              { value: '', label: t('coverageGaps.anyType') },
              ...COVERAGE_GAP_TYPES.map((value) => ({
                value,
                label: t(`coverageGaps.type.${value}`),
              })),
            ]}
            onChange={(event) => {
              setType(event.target.value as CoverageGapType | '');
            }}
          />
          <SelectField
            label={t('coverageGaps.severity')}
            value={severity}
            options={[
              { value: '', label: t('coverageGaps.anySeverity') },
              ...COVERAGE_GAP_SEVERITIES.map((value) => ({
                value,
                label: t(`coverageGaps.severity.${value}`),
              })),
            ]}
            onChange={(event) => {
              setSeverity(event.target.value as CoverageGapSeverity | '');
            }}
          />
          <SelectField
            label={t('coverageGaps.entity')}
            value={entityType}
            options={[
              { value: '', label: t('coverageGaps.anyEntity') },
              ...COVERAGE_GAP_ENTITY_TYPES.map((value) => ({
                value,
                label: t(`risk.entity.${value}`),
              })),
            ]}
            onChange={(event) => {
              setEntityType(event.target.value as CoverageGapEntityType | '');
            }}
          />
          <SelectField
            label={t('coverageGaps.minRisk')}
            value={riskLevel}
            options={[
              { value: '', label: t('risk.anyLevel') },
              ...RISK_LEVELS.map((level) => ({ value: level, label: riskLevelLabel(level) })),
            ]}
            onChange={(event) => {
              setRiskLevel(event.target.value as RiskLevel | '');
            }}
          />
          <SelectField
            label={t('coverageGaps.environment')}
            value={environmentId}
            options={[
              { value: '', label: t('coverageGaps.anyEnvironment') },
              ...(environments.data ?? []).map((env) => ({ value: env.id, label: env.name })),
            ]}
            onChange={(event) => {
              setEnvironmentId(event.target.value);
            }}
          />
          <SelectField
            label={t('coverageGaps.acceptanceFilter')}
            value={acceptance}
            options={[
              { value: '', label: t('coverageGaps.anyAcceptance') },
              { value: 'accepted', label: t('coverageGaps.onlyAccepted') },
              { value: 'unaccepted', label: t('coverageGaps.onlyUnaccepted') },
            ]}
            onChange={(event) => {
              setAcceptance(event.target.value as 'accepted' | 'unaccepted' | '');
            }}
          />
        </div>
        {summary !== undefined && (
          <p data-testid="coverage-gaps-summary">
            {t('coverageGaps.summary', { total: summary.total })}{' '}
            {COVERAGE_GAP_SEVERITIES.filter((s) => summary.bySeverity[s] > 0).map((s) => (
              <Badge key={s} tone={SEVERITY_TONE[s]}>
                {t(`coverageGaps.severity.${s}`)}: {formatNumber(summary.bySeverity[s])}
              </Badge>
            ))}{' '}
            {summary.accepted > 0 && (
              <Badge tone="info">
                {t('coverageGaps.acceptedCount', { count: summary.accepted })}
              </Badge>
            )}
          </p>
        )}
        <DataState
          isPending={gaps.isPending}
          error={gaps.error}
          isEmpty={data.length === 0}
          emptyMessage={t('coverageGaps.empty')}
        >
          <table className="table" aria-label={t('coverageGaps.pageTitle')}>
            <thead>
              <tr>
                <th scope="col">{t('coverageGaps.item')}</th>
                <th scope="col">{t('coverageGaps.type')}</th>
                <th scope="col">{t('coverageGaps.severity')}</th>
                <th scope="col">{t('risk.level')}</th>
                <th scope="col">{t('coverageGaps.reason')}</th>
                <th scope="col">{t('coverageGaps.evidence')}</th>
                <th scope="col">{t('coverageGaps.acceptance')}</th>
              </tr>
            </thead>
            <tbody>
              {data.map((gap) => (
                <tr key={gap.id} data-testid={`gap-${gap.type}-${gap.entity.key}`}>
                  <td>
                    <Link to={riskEntityPath({ type: gap.entityType, id: gap.entity.id })}>
                      {gap.entity.key} · {gap.entity.title}
                    </Link>
                    <br />
                    <small>{t(`risk.entity.${gap.entityType}`)}</small>
                    <GapHistory projectId={projectId} gapId={gap.id} />
                  </td>
                  <td>{t(`coverageGaps.type.${gap.type}`)}</td>
                  <td>
                    <Badge tone={SEVERITY_TONE[gap.severity]}>
                      {t(`coverageGaps.severity.${gap.severity}`)}
                    </Badge>
                  </td>
                  <td>{gap.risk === null ? '—' : <RiskBadge level={gap.risk.level} />}</td>
                  <td>{gapReason(gap)}</td>
                  <td>
                    {t('coverageGaps.evidenceLine', {
                      effective: gap.evidence.effectiveCases,
                      linked: gap.evidence.linkedCases,
                      executed: gap.evidence.executedCases,
                    })}
                    {gap.evidence.cases.length > 0 && (
                      <>
                        <br />
                        <small>{gap.evidence.cases.map((c) => c.key).join(', ')}</small>
                      </>
                    )}
                  </td>
                  <td>
                    <GapAcceptance gap={gap} projectId={projectId} editable={can('risk.manage')} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </DataState>
      </section>
      <GapTrendCard projectId={activeProjectId} />
      <CoverageGapSettingsCard projectId={activeProjectId} />
    </>
  );
}

/**
 * Acceptance of a known gap: the gap stays listed, marked as accepted. Critical
 * uncovered (and critical failing) gaps keep blocking readiness when accepted.
 */
export function GapAcceptance({
  gap,
  projectId,
  editable,
}: {
  gap: CoverageGapView;
  projectId: string;
  editable: boolean;
}): React.JSX.Element {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [justification, setJustification] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [error, setError] = useState<string | null>(null);
  const done = async () => {
    setOpen(false);
    setJustification('');
    setExpiresAt('');
    setError(null);
    await client.invalidateQueries({ queryKey: ['coverage-gaps'] });
    await client.invalidateQueries({ queryKey: ['releases'] });
  };
  const onError = (cause: unknown) => {
    setError(cause instanceof ApiError ? cause.message : t('coverageGaps.acceptFailed'));
  };
  const accept = useMutation({
    mutationFn: () =>
      coverageGapsApi.accept(projectId, {
        gapId: gap.id,
        justification: justification.trim(),
        ...(expiresAt === ''
          ? {}
          : { expiresAt: new Date(`${expiresAt}T23:59:59Z`).toISOString() }),
      }),
    onSuccess: done,
    onError,
  });
  const revoke = useMutation({
    mutationFn: (id: string) => coverageGapsApi.revoke(projectId, id),
    onSuccess: done,
    onError,
  });
  const current = gap.acceptance;
  const keepsBlocking = !acceptanceDegrades(gap.type, gap.risk?.level ?? null);
  const tooShort = justification.trim().length < 10;
  return (
    <div data-testid={`acceptance-${gap.id}`}>
      {current !== null && (
        <>
          <Badge tone={current.status === 'active' ? 'info' : 'neutral'}>
            {t(`coverageGaps.acceptance.${current.status === 'active' ? 'active' : 'expired'}`)}
          </Badge>
          <br />
          <small>
            {t('coverageGaps.acceptedBy', {
              user: current.acceptedBy?.name ?? '—',
              date: formatDateTime(current.acceptedAt),
            })}
            {current.expiresAt !== null &&
              ` · ${t('coverageGaps.expires', { date: formatDateTime(current.expiresAt) })}`}
          </small>
          <br />
          <q>{current.justification}</q>
          {current.status === 'active' && keepsBlocking && (
            <>
              <br />
              <small>{t('coverageGaps.stillBlocks')}</small>
            </>
          )}
          {editable && current.status === 'active' && (
            <>
              <br />
              <Button
                variant="secondary"
                disabled={revoke.isPending}
                onClick={() => {
                  revoke.mutate(current.id);
                }}
              >
                {t('coverageGaps.revoke')}
              </Button>
            </>
          )}
        </>
      )}
      {current === null && !editable && '—'}
      {editable && current?.status !== 'active' && !open && (
        <Button
          variant="secondary"
          onClick={() => {
            setOpen(true);
          }}
        >
          {t('coverageGaps.accept')}
        </Button>
      )}
      {open && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            accept.mutate();
          }}
        >
          {keepsBlocking && <p className="muted">{t('coverageGaps.stillBlocks')}</p>}
          <TextAreaField
            label={t('coverageGaps.justification')}
            hint={t('coverageGaps.justificationHint')}
            value={justification}
            onChange={(event) => {
              setJustification(event.target.value);
            }}
          />
          <TextField
            type="date"
            label={t('coverageGaps.expiresAt')}
            value={expiresAt}
            onChange={(event) => {
              setExpiresAt(event.target.value);
            }}
          />
          <Button type="submit" disabled={tooShort || accept.isPending}>
            {t('coverageGaps.confirmAccept')}
          </Button>{' '}
          <Button
            variant="secondary"
            onClick={() => {
              setOpen(false);
            }}
          >
            {t('coverageGaps.cancel')}
          </Button>
        </form>
      )}
      {error !== null && <p role="alert">{error}</p>}
    </div>
  );
}

export function CoverageGapSettingsCard({ projectId }: { projectId: string }): React.JSX.Element {
  const { can } = useProjectPermissions(projectId);
  const client = useQueryClient();
  const [draft, setDraft] = useState<CoverageGapSettings | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const settings = useQuery({
    queryKey: ['coverage-gaps', 'settings', projectId],
    queryFn: () => coverageGapsApi.settings(projectId),
  });
  const save = useMutation({
    mutationFn: (body: CoverageGapSettings) => coverageGapsApi.updateSettings(projectId, body),
    onSuccess: (view) => {
      client.setQueryData(['coverage-gaps', 'settings', projectId], view);
      void client.invalidateQueries({ queryKey: ['coverage-gaps', projectId] });
      setDraft(null);
      setMessage(t('coverageGaps.settings.saved'));
    },
    onError: (cause) => {
      setMessage(cause instanceof ApiError ? cause.message : t('coverageGaps.settings.failed'));
    },
  });
  const editable = can('risk.manage');
  const value: CoverageGapSettings | null =
    draft ??
    (settings.data === undefined
      ? null
      : {
          recentExecutionDays: settings.data.recentExecutionDays,
          blockedCountsAsEvidence: settings.data.blockedCountsAsEvidence,
          unapprovedCountsAsCoverage: settings.data.unapprovedCountsAsCoverage,
        });
  const validWindow =
    value !== null &&
    Number.isInteger(value.recentExecutionDays) &&
    value.recentExecutionDays >= 1 &&
    value.recentExecutionDays <= 365;
  return (
    <section
      className="card"
      aria-labelledby="coverage-gap-settings"
      data-testid="coverage-gap-settings"
    >
      <h2 id="coverage-gap-settings">{t('coverageGaps.settings.heading')}</h2>
      <DataState isPending={settings.isPending} error={settings.error}>
        {value !== null && settings.data !== undefined && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (validWindow) save.mutate(value);
            }}
          >
            <p className="muted">
              {settings.data.customized
                ? t('coverageGaps.settings.custom')
                : t('coverageGaps.settings.defaults')}
            </p>
            <TextField
              label={t('coverageGaps.settings.recentExecutionDays')}
              type="number"
              min={1}
              max={365}
              value={String(value.recentExecutionDays)}
              disabled={!editable}
              error={validWindow ? undefined : t('coverageGaps.settings.windowRange')}
              onChange={(event) => {
                setDraft({ ...value, recentExecutionDays: Number(event.target.value) });
              }}
            />
            <label className="checkbox">
              <input
                type="checkbox"
                checked={value.blockedCountsAsEvidence}
                disabled={!editable}
                onChange={(event) => {
                  setDraft({ ...value, blockedCountsAsEvidence: event.target.checked });
                }}
              />
              {t('coverageGaps.settings.blockedCountsAsEvidence')}
            </label>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={value.unapprovedCountsAsCoverage}
                disabled={!editable}
                onChange={(event) => {
                  setDraft({ ...value, unapprovedCountsAsCoverage: event.target.checked });
                }}
              />
              {t('coverageGaps.settings.unapprovedCountsAsCoverage')}
            </label>
            <p className="muted">{t('coverageGaps.settings.unapprovedHint')}</p>
            {editable ? (
              <Button type="submit" disabled={!validWindow || save.isPending}>
                {t('coverageGaps.settings.save')}
              </Button>
            ) : (
              <p className="muted">{t('coverageGaps.settings.readOnly')}</p>
            )}
            {message !== null && <p role="status">{message}</p>}
          </form>
        )}
      </DataState>
    </section>
  );
}
