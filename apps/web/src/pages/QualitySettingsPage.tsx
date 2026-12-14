import {
  QUALITY_LIMITS,
  READINESS_CONFIGURABLE_REASONS,
  READINESS_RULE_SEVERITIES,
} from '@qa-flow-hub/shared';
import type {
  ProjectQualityConfig,
  ProjectQualitySettingsView,
  ReadinessRuleSeverity,
} from '@qa-flow-hub/shared';
import { Button, DataState, SelectField, TextField } from '@qa-flow-hub/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { environmentsApi, qualitySettingsApi } from '../api/endpoints';
import { ApiError } from '../api/http-client';
import { PageHeader } from '../components/PageHeader';
import { RiskSettingsCard } from '../components/Risk';
import { ReviewSettingsCard } from '../components/TestCaseReview';
import { useProjectPermissions } from '../components/use-project-permissions';
import { useProject } from '../project/project-context';
import { t } from '../i18n/i18n';
import { formatDateTime } from '../i18n/format';
import type { MessageKey } from '../i18n/messages/en';
import { CoverageGapSettingsCard } from './CoverageGapsPage';
import { NoProject } from './NoProject';

type Range = { min: number; max: number };

function rangeError(value: number, range: Range, integer: boolean): string | undefined {
  if (!Number.isFinite(value) || value < range.min || value > range.max) {
    return t('qualitySettings.range', { min: range.min, max: range.max });
  }
  if (integer && !Number.isInteger(value)) return t('qualitySettings.integer');
  return undefined;
}

/** Field errors of a draft, keyed `section.field`; mirrors `projectQualityConfigSchema`. */
export function qualityErrors(config: ProjectQualityConfig): Record<string, string> {
  const errors: Record<string, string> = {};
  const check = (key: string, value: number, range: Range, integer = true) => {
    const error = rangeError(value, range, integer);
    if (error !== undefined) errors[key] = error;
  };
  const { readiness, flaky, qaMetrics, alerts } = config;
  check('readiness.minVerdicts', readiness.minVerdicts, QUALITY_LIMITS.readiness.minVerdicts);
  check(
    'readiness.maxFailedRate',
    readiness.maxFailedRate,
    QUALITY_LIMITS.readiness.maxFailedRate,
    false,
  );
  check('flaky.window', flaky.window, QUALITY_LIMITS.flaky.window);
  check('flaky.minExecutions', flaky.minExecutions, QUALITY_LIMITS.flaky.minExecutions);
  check('flaky.minFlips', flaky.minFlips, QUALITY_LIMITS.flaky.minFlips);
  check('flaky.minFlipRate', flaky.minFlipRate, QUALITY_LIMITS.flaky.minFlipRate, false);
  check('flaky.failingTail', flaky.failingTail, QUALITY_LIMITS.flaky.failingTail);
  if (errors['flaky.window'] === undefined) {
    const window = flaky.window;
    if (errors['flaky.minExecutions'] === undefined && flaky.minExecutions > window)
      errors['flaky.minExecutions'] = t('qualitySettings.flaky.notAboveWindow', { window });
    if (errors['flaky.failingTail'] === undefined && flaky.failingTail > window)
      errors['flaky.failingTail'] = t('qualitySettings.flaky.notAboveWindow', { window });
    if (errors['flaky.minFlips'] === undefined && flaky.minFlips >= window)
      errors['flaky.minFlips'] = t('qualitySettings.flaky.belowWindow', { window });
  }
  check('qaMetrics.minVerdicts', qaMetrics.minVerdicts, QUALITY_LIMITS.qaMetrics.minVerdicts);
  check(
    'qaMetrics.minExecutedForDensity',
    qaMetrics.minExecutedForDensity,
    QUALITY_LIMITS.qaMetrics.minExecutedForDensity,
  );
  check(
    'qaMetrics.defaultWindowDays',
    qaMetrics.defaultWindowDays,
    QUALITY_LIMITS.qaMetrics.defaultWindowDays,
  );
  check(
    'alerts.acceptanceExpiryNoticeDays',
    alerts.acceptanceExpiryNoticeDays,
    QUALITY_LIMITS.alerts.acceptanceExpiryNoticeDays,
  );
  check('alerts.reviewStaleDays', alerts.reviewStaleDays, QUALITY_LIMITS.alerts.reviewStaleDays);
  return errors;
}

/**
 * Quality configuration (S8-F3): the project's readiness, flaky and QA
 * metrics settings, and the existing risk, coverage gap and review cards, in
 * one place. The API stays the authority: read with analytics.read, change
 * with risk.manage, stale versions refused with 409.
 */
export function QualitySettingsPage(): React.JSX.Element {
  const { activeProjectId } = useProject();
  if (activeProjectId === null) return <NoProject />;
  return (
    <>
      <PageHeader
        title={t('qualitySettings.title')}
        description={t('qualitySettings.description')}
      />
      <QualitySettingsCard projectId={activeProjectId} />
      <section className="card" aria-labelledby="quality-other">
        <h2 id="quality-other">{t('qualitySettings.section.other')}</h2>
        <p className="muted">{t('qualitySettings.section.otherHelp')}</p>
      </section>
      <RiskSettingsCard projectId={activeProjectId} />
      <CoverageGapSettingsCard projectId={activeProjectId} />
      <ReviewSettingsCard projectId={activeProjectId} />
    </>
  );
}

function QualitySettingsCard({ projectId }: { projectId: string }): React.JSX.Element {
  const [message, setMessage] = useState<string | null>(null);
  const settings = useQuery({
    queryKey: ['quality-settings', projectId],
    queryFn: () => qualitySettingsApi.get(projectId),
  });
  return (
    <DataState isPending={settings.isPending} error={settings.error}>
      {settings.data !== undefined && (
        <QualityForm
          key={settings.data.version}
          projectId={projectId}
          view={settings.data}
          message={message}
          setMessage={setMessage}
        />
      )}
    </DataState>
  );
}

function QualityForm({
  projectId,
  view,
  message,
  setMessage,
}: {
  projectId: string;
  view: ProjectQualitySettingsView;
  message: string | null;
  setMessage: (message: string | null) => void;
}): React.JSX.Element {
  const { can } = useProjectPermissions(projectId);
  const editable = can('risk.manage');
  const client = useQueryClient();
  const [draft, setDraft] = useState<ProjectQualityConfig>(view.config);
  const environments = useQuery({
    queryKey: ['environments', projectId, 'quality-settings'],
    queryFn: () => environmentsApi.list({ projectId }),
  });
  const save = useMutation({
    mutationFn: () =>
      qualitySettingsApi.update(projectId, { version: view.version, config: draft }),
    onSuccess: (saved) => {
      client.setQueryData(['quality-settings', projectId], saved);
      void client.invalidateQueries({
        predicate: (query) =>
          ['release-readiness', 'qa-metrics', 'flaky'].includes(String(query.queryKey[0])),
      });
      setMessage(t('qualitySettings.saved', { version: saved.version }));
    },
    onError: (cause) => {
      setMessage(
        cause instanceof ApiError && cause.status === 409
          ? t('qualitySettings.conflict')
          : cause instanceof ApiError
            ? cause.message
            : t('qualitySettings.failed'),
      );
    },
  });
  const errors = qualityErrors(draft);
  const valid = Object.keys(errors).length === 0;

  const number = <S extends 'readiness' | 'flaky' | 'qaMetrics' | 'alerts'>(
    section: S,
    field: keyof ProjectQualityConfig[S] & string,
    step = 1,
  ): React.JSX.Element => {
    const key = `${section}.${field}`;
    const value = (draft[section] as unknown as Record<string, number>)[field] ?? 0;
    const fallback = (view.defaults[section] as unknown as Record<string, number>)[field] ?? 0;
    const range = (QUALITY_LIMITS[section] as Record<string, Range>)[field] ?? { min: 0, max: 0 };
    return (
      <TextField
        key={key}
        label={t(`qualitySettings.${key}` as MessageKey)}
        type="number"
        min={range.min}
        max={range.max}
        step={step}
        value={String(value)}
        disabled={!editable}
        error={errors[key]}
        hint={`${t(`qualitySettings.${key}Help` as MessageKey)} ${t('qualitySettings.default', { value: fallback })} ${t('qualitySettings.range', range)}`}
        onChange={(event) => {
          setMessage(null);
          setDraft({
            ...draft,
            [section]: { ...draft[section], [field]: Number(event.target.value) },
          });
        }}
      />
    );
  };

  const liveEnvironments = (environments.data ?? []).filter((env) => env.archivedAt === null);
  return (
    <form
      className="card"
      aria-labelledby="quality-settings"
      data-testid="quality-settings"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid && editable) save.mutate();
      }}
    >
      <h2 id="quality-settings">{t('qualitySettings.title')}</h2>
      <p className="muted" data-testid="quality-settings-status">
        {view.customized
          ? t('qualitySettings.status.custom', {
              version: view.version,
              date: view.updatedAt === null ? '—' : formatDateTime(view.updatedAt),
              user: view.updatedBy?.fullName ?? '—',
            })
          : t('qualitySettings.status.defaults')}
      </p>
      {!editable && <p className="muted">{t('qualitySettings.readOnly')}</p>}

      <h3>{t('qualitySettings.section.readiness')}</h3>
      <p className="muted">{t('qualitySettings.section.readinessHelp')}</p>
      <div className="form-grid">
        {number('readiness', 'minVerdicts')}
        {number('readiness', 'maxFailedRate', 0.5)}
        <SelectField
          label={t('qualitySettings.readiness.gateEnvironment')}
          hint={t('qualitySettings.readiness.gateEnvironmentHelp')}
          value={draft.readiness.gateEnvironmentId ?? ''}
          disabled={!editable}
          error={
            view.gateEnvironmentUnavailable &&
            draft.readiness.gateEnvironmentId === view.config.readiness.gateEnvironmentId
              ? t('qualitySettings.readiness.gateEnvironmentUnavailable')
              : undefined
          }
          options={[
            { value: '', label: t('qualitySettings.readiness.gateEnvironmentNone') },
            ...liveEnvironments.map((env) => ({ value: env.id, label: env.name })),
          ]}
          onChange={(event) => {
            setMessage(null);
            setDraft({
              ...draft,
              readiness: {
                ...draft.readiness,
                gateEnvironmentId: event.target.value === '' ? null : event.target.value,
              },
            });
          }}
        />
      </div>
      <fieldset>
        <legend>{t('qualitySettings.readiness.severities')}</legend>
        <p className="muted">{t('qualitySettings.readiness.severitiesHelp')}</p>
        <div className="form-grid">
          {READINESS_CONFIGURABLE_REASONS.map((code) => (
            <SelectField
              key={code}
              label={t(`qualitySettings.reason.${code}` as MessageKey)}
              value={draft.readiness.severities[code]}
              disabled={!editable}
              options={READINESS_RULE_SEVERITIES.map((severity) => ({
                value: severity,
                label: t(`qualitySettings.severity.${severity}` as MessageKey),
              }))}
              onChange={(event) => {
                setMessage(null);
                setDraft({
                  ...draft,
                  readiness: {
                    ...draft.readiness,
                    severities: {
                      ...draft.readiness.severities,
                      [code]: event.target.value as ReadinessRuleSeverity,
                    },
                  },
                });
              }}
            />
          ))}
        </div>
      </fieldset>

      <h3>{t('qualitySettings.section.flaky')}</h3>
      <p className="muted">{t('qualitySettings.section.flakyHelp')}</p>
      <div className="form-grid">
        {number('flaky', 'window')}
        {number('flaky', 'minExecutions')}
        {number('flaky', 'minFlips')}
        {number('flaky', 'minFlipRate', 0.05)}
        {number('flaky', 'failingTail')}
      </div>

      <h3>{t('qualitySettings.section.qaMetrics')}</h3>
      <p className="muted">{t('qualitySettings.section.qaMetricsHelp')}</p>
      <div className="form-grid">
        {number('qaMetrics', 'minVerdicts')}
        {number('qaMetrics', 'minExecutedForDensity')}
        {number('qaMetrics', 'defaultWindowDays')}
      </div>

      <h3>{t('qualitySettings.section.alerts')}</h3>
      <p className="muted">{t('qualitySettings.section.alertsHelp')}</p>
      <div className="form-grid">
        {number('alerts', 'acceptanceExpiryNoticeDays')}
        {number('alerts', 'reviewStaleDays')}
      </div>

      {editable && (
        <p>
          <Button type="submit" disabled={!valid || save.isPending}>
            {save.isPending ? t('qualitySettings.saving') : t('qualitySettings.save')}
          </Button>{' '}
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setMessage(null);
              setDraft(structuredClone(view.defaults));
            }}
          >
            {t('qualitySettings.restoreDefaults')}
          </Button>
        </p>
      )}
      {!valid && <p className="ui-field__error">{t('qualitySettings.invalid')}</p>}
      {message !== null && <p role="status">{message}</p>}
    </form>
  );
}
