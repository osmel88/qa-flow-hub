import { RISK_FACTOR_CODES, RISK_LEVELS } from '@qa-flow-hub/shared';
import type {
  RiskConfig,
  RiskEntityRef,
  RiskEntityType,
  RiskFactor,
  RiskLevel,
  RiskView,
  UpdateRiskAssessmentInput,
} from '@qa-flow-hub/shared';
import type { BadgeTone } from '@qa-flow-hub/ui';
import { Badge, Button, DataState, SelectField, TextAreaField, TextField } from '@qa-flow-hub/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { riskApi } from '../api/endpoints';
import { ApiError } from '../api/http-client';
import { t, valueLabel } from '../i18n/i18n';
import { formatDateTime, formatNumber } from '../i18n/format';
import type { MessageKey } from '../i18n/messages/en';
import { useProjectPermissions } from './use-project-permissions';

export const RISK_TONE: Record<RiskLevel, BadgeTone> = {
  critical: 'danger',
  high: 'warning',
  medium: 'info',
  low: 'neutral',
};

export function riskLevelLabel(level: RiskLevel): string {
  return t(`risk.level.${level}` as MessageKey);
}

export function RiskBadge({ level }: { level: RiskLevel }): React.JSX.Element {
  return <Badge tone={RISK_TONE[level]}>{riskLevelLabel(level)}</Badge>;
}

export function riskEntityPath(entity: { type: RiskEntityType; id: string }): string {
  if (entity.type === 'requirement') return `/requirements/${entity.id}`;
  if (entity.type === 'work_item') return `/work-items/${entity.id}`;
  return `/test-cases/${entity.id}`;
}

/** Localized from `code` + `values`; the API's English `reason` stays for API consumers. */
export function factorDetail(factor: RiskFactor): string {
  const v = factor.values;
  switch (factor.code) {
    case 'impact_probability':
      return t('risk.detail.impact_probability', {
        impact: Number(v['impact']),
        probability: Number(v['probability']),
        impactSource: t(`risk.source.${String(v['impactSource'])}` as MessageKey),
        probabilitySource: t(`risk.source.${String(v['probabilitySource'])}` as MessageKey),
      });
    case 'defect_history':
      return t('risk.detail.defect_history', {
        count: Number(v['defects']),
        days: Number(v['days']),
      });
    case 'open_defect_severity':
      return v['severity'] === null
        ? t('risk.detail.no_open_defects')
        : t('risk.detail.open_defect_severity', {
            count: Number(v['open']),
            severity: valueLabel(String(v['severity'])),
          });
    case 'coverage':
      return Number(v['applies']) === 0
        ? t('risk.detail.coverage_na')
        : Number(v['cases']) === 0
          ? t('risk.detail.uncovered')
          : t('risk.detail.covered', { count: Number(v['cases']) });
    case 'recent_results':
      return Number(v['failed']) > 0
        ? t('risk.detail.failed', { count: Number(v['failed']) })
        : Number(v['blocked']) > 0
          ? t('risk.detail.blocked', { count: Number(v['blocked']) })
          : t('risk.detail.no_failures');
    case 'flaky':
      return Number(v['unstable']) > 0
        ? t('risk.detail.unstable', { count: Number(v['unstable']) })
        : Number(v['suspect']) > 0
          ? t('risk.detail.suspect', { count: Number(v['suspect']) })
          : t('risk.detail.stable');
    case 'recent_change':
      return factor.points > 0
        ? t('risk.detail.changed', {
            days: Number(v['days']),
            source:
              typeof v['source'] === 'string'
                ? t(`risk.change.${v['source']}` as MessageKey)
                : t('risk.change.unknown'),
          })
        : t('risk.detail.unchanged', { days: Number(v['days']) });
  }
}

function FactorTable({ view }: { view: RiskView }): React.JSX.Element {
  return (
    <table className="table">
      <thead>
        <tr>
          <th scope="col">{t('risk.factor')}</th>
          <th scope="col">{t('risk.points')}</th>
          <th scope="col">{t('risk.why')}</th>
        </tr>
      </thead>
      <tbody>
        {view.factors.map((factor) => (
          <tr key={factor.code}>
            <td>{t(`risk.factor.${factor.code}` as MessageKey)}</td>
            <td>
              {formatNumber(factor.points)} / {formatNumber(factor.max)}
            </td>
            <td>{factorDetail(factor)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const SCALE = ['', '1', '2', '3', '4'];
const scaleValue = (value: string): number | null => (value === '' ? null : Number(value));

function AssessmentForm({
  view,
  onSave,
  saving,
  error,
}: {
  view: RiskView;
  onSave: (input: UpdateRiskAssessmentInput) => void;
  saving: boolean;
  error: string | null;
}): React.JSX.Element {
  const [impact, setImpact] = useState(String(view.assessment.impact ?? ''));
  const [probability, setProbability] = useState(String(view.assessment.probability ?? ''));
  const [manualLevel, setManualLevel] = useState<RiskLevel | ''>(view.assessment.manualLevel ?? '');
  const [rationale, setRationale] = useState(view.assessment.rationale ?? '');
  const scaleOptions = (auto: string) =>
    SCALE.map((value) => ({ value, label: value === '' ? auto : value }));
  return (
    <form
      className="filters"
      aria-label={t('risk.editAssessment')}
      onSubmit={(event) => {
        event.preventDefault();
        onSave({
          impact: scaleValue(impact),
          probability: scaleValue(probability),
          manualLevel: manualLevel === '' ? null : manualLevel,
          rationale: rationale.trim() === '' ? null : rationale.trim(),
        });
      }}
    >
      <SelectField
        label={t('risk.impact')}
        value={impact}
        options={scaleOptions(t('risk.fromPriority'))}
        onChange={(event) => {
          setImpact(event.target.value);
        }}
      />
      <SelectField
        label={t('risk.probability')}
        value={probability}
        options={scaleOptions(t('risk.defaultProbability'))}
        onChange={(event) => {
          setProbability(event.target.value);
        }}
      />
      <SelectField
        label={t('risk.manualLevel')}
        value={manualLevel}
        options={[
          { value: '', label: t('risk.computed') },
          ...RISK_LEVELS.map((level) => ({ value: level, label: riskLevelLabel(level) })),
        ]}
        onChange={(event) => {
          setManualLevel(event.target.value as RiskLevel | '');
        }}
      />
      <TextAreaField
        label={t('risk.rationale')}
        value={rationale}
        maxLength={2000}
        onChange={(event) => {
          setRationale(event.target.value);
        }}
      />
      <Button type="submit" disabled={saving}>
        {t('risk.save')}
      </Button>
      {error !== null && <p role="alert">{error}</p>}
    </form>
  );
}

/** Risk of one requirement, work item or test case: score, level, factors and manual inputs. */
export function RiskPanel({
  type,
  id,
  projectId,
}: {
  type: RiskEntityType;
  id: string;
  projectId: string;
}): React.JSX.Element | null {
  const { can } = useProjectPermissions(projectId);
  const client = useQueryClient();
  const risk = useQuery({
    queryKey: ['risk', type, id],
    queryFn: () => riskApi.get(type, id),
    enabled: can('analytics.read'),
  });
  const save = useMutation({
    mutationFn: (input: UpdateRiskAssessmentInput) => riskApi.update(type, id, input),
    onSuccess: (view) => {
      client.setQueryData(['risk', type, id], view);
      void client.invalidateQueries({ queryKey: ['risk', 'list'] });
    },
  });
  if (!can('analytics.read')) return null;
  return (
    <section className="card" aria-labelledby={`risk-${id}`}>
      <h2 id={`risk-${id}`}>{t('risk.title')}</h2>
      <DataState isPending={risk.isPending} error={risk.error}>
        {risk.data !== undefined && (
          <>
            <p>
              <RiskBadge level={risk.data.level} />{' '}
              {t('risk.scoreLine', {
                score: risk.data.score,
                priority: risk.data.priority,
                computed: riskLevelLabel(risk.data.computedLevel),
              })}
            </p>
            {risk.data.manualLevel !== null && (
              <p>
                {t('risk.overridden', { level: riskLevelLabel(risk.data.manualLevel) })}
                {risk.data.assessment.rationale !== null && ` — ${risk.data.assessment.rationale}`}
              </p>
            )}
            {risk.data.review !== undefined && (
              <p data-testid="risk-review-signal">
                {risk.data.review.approved
                  ? t('risk.review.approved', { version: risk.data.review.currentVersion })
                  : risk.data.review.outdated && risk.data.review.approvedVersion !== null
                    ? t('risk.review.outdated', {
                        version: risk.data.review.currentVersion,
                        approved: risk.data.review.approvedVersion,
                      })
                    : t('risk.review.notApproved', { version: risk.data.review.currentVersion })}
                {risk.data.review.operational && (
                  <>
                    {' '}
                    <strong>{t('risk.review.operational')}</strong>
                  </>
                )}
              </p>
            )}
            <FactorTable view={risk.data} />
            <RiskHistory type={type} id={id} />
            {can('risk.manage') && (
              <AssessmentForm
                key={risk.data.assessment.updatedAt ?? 'new'}
                view={risk.data}
                saving={save.isPending}
                error={save.error instanceof ApiError ? save.error.message : null}
                onSave={(input) => {
                  save.mutate(input);
                }}
              />
            )}
          </>
        )}
      </DataState>
    </section>
  );
}

function RefList({ items }: { items: RiskEntityRef[] }): React.JSX.Element {
  if (items.length === 0) return <p>{t('risk.none')}</p>;
  return (
    <ul>
      {items.map((item) => (
        <li key={item.id}>
          <Link to={riskEntityPath(item)}>
            {item.key}: {item.title}
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** Risk coverage of a test plan or cycle scope (S7-F9). */
export function ScopeRiskSection({
  kind,
  id,
  projectId,
}: {
  kind: 'plan' | 'cycle';
  id: string;
  projectId: string;
}): React.JSX.Element | null {
  const { can } = useProjectPermissions(projectId);
  const risk = useQuery({
    queryKey: ['risk', kind, id],
    queryFn: () => (kind === 'plan' ? riskApi.plan(id) : riskApi.cycle(id)),
    enabled: can('analytics.read'),
  });
  if (!can('analytics.read')) return null;
  const high = (risk.data?.cases ?? []).filter((c) => c.level === 'high' || c.level === 'critical');
  return (
    <section className="card" aria-labelledby={`scope-risk-${id}`}>
      <h2 id={`scope-risk-${id}`}>{t('risk.scopeTitle')}</h2>
      <DataState isPending={risk.isPending} error={risk.error}>
        {risk.data !== undefined && (
          <>
            <p>
              {risk.data.coverage.percent === null
                ? t('risk.noHighRisk')
                : t('risk.coverageLine', {
                    executed: risk.data.coverage.executed,
                    total: risk.data.coverage.highRisk,
                    percent: formatNumber(risk.data.coverage.percent),
                  })}
            </p>
            <h3>{t('risk.highRiskCases')}</h3>
            {high.length === 0 ? (
              <p>{t('risk.none')}</p>
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">{t('risk.case')}</th>
                    <th scope="col">{t('risk.level')}</th>
                    <th scope="col">{t('risk.score')}</th>
                    <th scope="col">{t('risk.status')}</th>
                  </tr>
                </thead>
                <tbody>
                  {high.map((row) => (
                    <tr key={row.testCaseId}>
                      <td>
                        <Link to={`/test-cases/${row.testCaseId}`}>
                          {row.key}: {row.title}
                        </Link>
                      </td>
                      <td>
                        <RiskBadge level={row.level} />
                      </td>
                      <td>{formatNumber(row.score)}</td>
                      <td>
                        {t(
                          `risk.caseStatus.${row.status === 'untested' ? 'untested' : 'executed'}` as MessageKey,
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <h3>{t('risk.unexecutedHighRisk')}</h3>
            <RefList
              items={risk.data.unexecutedHighRisk.map((c) => ({
                type: 'test_case',
                id: c.testCaseId,
                key: c.key,
                title: c.title,
              }))}
            />
            <h3>{t('risk.uncoveredRequirements')}</h3>
            <RefList items={risk.data.uncoveredHighRiskRequirements} />
          </>
        )}
      </DataState>
    </section>
  );
}

/** Project risk summary for the QA metrics dashboard. */
export function RiskSummaryCard({ projectId }: { projectId: string }): React.JSX.Element | null {
  const summary = useQuery({
    queryKey: ['risk', 'summary', projectId],
    queryFn: () => riskApi.summary(projectId),
  });
  return (
    <section className="card" aria-labelledby="risk-summary">
      <h2 id="risk-summary">{t('risk.summaryTitle')}</h2>
      <DataState isPending={summary.isPending} error={summary.error}>
        {summary.data !== undefined && (
          <>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{t('risk.entity')}</th>
                  {RISK_LEVELS.map((level) => (
                    <th scope="col" key={level}>
                      {riskLevelLabel(level)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(['requirement', 'work_item', 'test_case'] as const).map((type) => (
                  <tr key={type}>
                    <td>{t(`risk.entity.${type}` as MessageKey)}</td>
                    {RISK_LEVELS.map((level) => (
                      <td key={level}>{formatNumber(summary.data.byLevel[type][level])}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            <RiskTrend projectId={projectId} />
            <h3>{t('risk.uncoveredHighRisk')}</h3>
            <RefList items={summary.data.uncoveredHighRisk} />
            <h3>{t('risk.unexecutedHighRisk')}</h3>
            <RefList items={summary.data.unexecutedHighRisk} />
            <p>
              <Link to="/risk">{t('risk.openRiskPage')}</Link>
            </p>
          </>
        )}
      </DataState>
    </section>
  );
}

/** Recorded changes of one item's risk (a point is stored only when it changes). */
function RiskHistory({ type, id }: { type: RiskEntityType; id: string }): React.JSX.Element {
  const history = useQuery({
    queryKey: ['risk', type, id, 'history'],
    queryFn: () => riskApi.history(type, id),
    // Written by the history worker, not by the edits on this page.
    staleTime: 0,
    refetchOnMount: 'always',
  });
  const points = history.data?.points ?? [];
  return (
    <>
      <h3>{t('risk.history')}</h3>
      {points.length === 0 ? (
        <p className="muted">{t('risk.historyEmpty')}</p>
      ) : (
        <ol className="link-list" aria-label={t('risk.history')}>
          {points.map((point) => (
            <li key={point.recordedAt}>
              {formatDateTime(point.recordedAt)} · <RiskBadge level={point.level} />{' '}
              {t('risk.historyPoint', { score: point.score })}
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

/** Items per level at the end of each day with recorded risk. */
function RiskTrend({ projectId }: { projectId: string }): React.JSX.Element {
  const trend = useQuery({
    queryKey: ['risk', 'trend', projectId],
    queryFn: () => riskApi.trend(projectId),
  });
  const points = trend.data?.points ?? [];
  return (
    <>
      <h3>{t('risk.trend')}</h3>
      {points.length === 0 ? (
        <p className="muted">{t('risk.trendEmpty')}</p>
      ) : (
        <table className="table" aria-label={t('risk.trend')}>
          <thead>
            <tr>
              <th scope="col">{t('risk.date')}</th>
              {RISK_LEVELS.map((level) => (
                <th scope="col" key={level}>
                  {riskLevelLabel(level)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {points.slice(-10).map((point) => (
              <tr key={point.date}>
                <td>{point.date}</td>
                {RISK_LEVELS.map((level) => (
                  <td key={level}>{formatNumber(point[level])}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

/** Per-project weights, thresholds and windows of the score; editable with risk.manage. */
export function RiskSettingsCard({ projectId }: { projectId: string }): React.JSX.Element | null {
  const { can } = useProjectPermissions(projectId);
  const client = useQueryClient();
  const settings = useQuery({
    queryKey: ['risk', 'settings', projectId],
    queryFn: () => riskApi.settings(projectId),
  });
  const save = useMutation({
    mutationFn: (config: RiskConfig) => riskApi.updateSettings(projectId, config),
    onSuccess: (view) => {
      client.setQueryData(['risk', 'settings', projectId], view);
      void client.invalidateQueries({
        queryKey: ['risk'],
        predicate: (query) => query.queryKey[1] !== 'settings',
      });
    },
  });
  return (
    <section className="card" aria-labelledby="risk-settings">
      <h2 id="risk-settings">{t('risk.settings')}</h2>
      <DataState isPending={settings.isPending} error={settings.error}>
        {settings.data !== undefined && (
          <>
            <p className="muted">
              {settings.data.customized ? t('risk.settingsCustom') : t('risk.settingsDefaults')}
            </p>
            <RiskConfigForm
              key={settings.data.updatedAt ?? 'defaults'}
              config={settings.data.config}
              defaults={settings.data.defaults}
              editable={can('risk.manage')}
              saving={save.isPending}
              error={save.error instanceof ApiError ? save.error.message : null}
              onSave={(config) => {
                save.mutate(config);
              }}
            />
          </>
        )}
      </DataState>
    </section>
  );
}

function RiskConfigForm({
  config,
  defaults,
  editable,
  saving,
  error,
  onSave,
}: {
  config: RiskConfig;
  defaults: RiskConfig;
  editable: boolean;
  saving: boolean;
  error: string | null;
  onSave: (config: RiskConfig) => void;
}): React.JSX.Element {
  const [draft, setDraft] = useState<RiskConfig>(config);
  const total = RISK_FACTOR_CODES.reduce((sum, code) => sum + draft.weights[code], 0);
  const ordered =
    draft.thresholds.critical > draft.thresholds.high &&
    draft.thresholds.high > draft.thresholds.medium;
  const valid = total === 100 && ordered;
  const num = (
    label: string,
    value: number,
    onChange: (value: number) => void,
    max = 100,
  ): React.JSX.Element => (
    <TextField
      key={label}
      label={label}
      type="number"
      min={0}
      max={max}
      value={String(value)}
      disabled={!editable}
      onChange={(event) => {
        onChange(Number(event.target.value));
      }}
    />
  );
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) onSave(draft);
      }}
    >
      <h3>{t('risk.weights')}</h3>
      <div className="form-grid">
        {RISK_FACTOR_CODES.map((code) =>
          num(t(`risk.factor.${code}` as MessageKey), draft.weights[code], (value) => {
            setDraft({ ...draft, weights: { ...draft.weights, [code]: value } });
          }),
        )}
      </div>
      <p className={total === 100 ? 'muted' : 'ui-field__error'}>
        {t('risk.weightsTotal', { total })}
      </p>
      <h3>{t('risk.thresholds')}</h3>
      <div className="form-grid">
        {(['critical', 'high', 'medium'] as const).map((level) =>
          num(riskLevelLabel(level), draft.thresholds[level], (value) => {
            setDraft({ ...draft, thresholds: { ...draft.thresholds, [level]: value } });
          }),
        )}
      </div>
      {!ordered && <p className="ui-field__error">{t('risk.thresholdsOrder')}</p>}
      <h3>{t('risk.windows')}</h3>
      <div className="form-grid">
        {num(
          t('risk.defectHistoryDays'),
          draft.windows.defectHistoryDays,
          (value) => {
            setDraft({ ...draft, windows: { ...draft.windows, defectHistoryDays: value } });
          },
          365,
        )}
        {num(
          t('risk.recentChangeDays'),
          draft.windows.recentChangeDays,
          (value) => {
            setDraft({ ...draft, windows: { ...draft.windows, recentChangeDays: value } });
          },
          365,
        )}
        {num(
          t('risk.defaultProbabilityLabel'),
          draft.defaultProbability,
          (value) => {
            setDraft({ ...draft, defaultProbability: value });
          },
          4,
        )}
      </div>
      {editable && (
        <p>
          <Button type="submit" disabled={!valid || saving}>
            {t('risk.saveSettings')}
          </Button>{' '}
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setDraft(defaults);
            }}
          >
            {t('risk.restoreDefaults')}
          </Button>
        </p>
      )}
      {error !== null && (
        <p className="ui-field__error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
