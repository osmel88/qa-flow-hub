import {
  RISK_ENTITY_TYPES,
  RISK_LEVELS,
  RISK_SORTS,
  TESTING_PRIORITIES,
} from '@qa-flow-hub/shared';
import type { RiskEntityType, RiskLevel, RiskSort, TestingPriority } from '@qa-flow-hub/shared';
import { DataState, SelectField, TextField } from '@qa-flow-hub/ui';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { riskApi } from '../api/endpoints';
import { PageHeader } from '../components/PageHeader';
import { RiskBadge, RiskSettingsCard, riskEntityPath, riskLevelLabel } from '../components/Risk';
import { useProject } from '../project/project-context';
import { NoProject } from './NoProject';
import { t } from '../i18n/i18n';
import { formatNumber } from '../i18n/format';
import type { MessageKey } from '../i18n/messages/en';

/** Risk-based testing (S7-F9): every risk-bearing item ranked by its explainable score. */
export function RiskPage(): React.JSX.Element {
  const { activeProjectId } = useProject();
  const projectId = activeProjectId ?? '';
  const [entityType, setEntityType] = useState<RiskEntityType | ''>('');
  const [minLevel, setMinLevel] = useState<RiskLevel | ''>('');
  const [priority, setPriority] = useState<TestingPriority | ''>('');
  const [sort, setSort] = useState<RiskSort>('score');
  const [order, setOrder] = useState<'asc' | 'desc'>('desc');
  const [search, setSearch] = useState('');
  const rows = useQuery({
    queryKey: [
      'risk',
      'list',
      activeProjectId,
      entityType,
      minLevel,
      priority,
      sort,
      order,
      search,
    ],
    queryFn: () =>
      riskApi.list({
        projectId,
        sort,
        order,
        ...(entityType === '' ? {} : { entityType }),
        ...(minLevel === '' ? {} : { minLevel }),
        ...(priority === '' ? {} : { priority }),
        ...(search.trim() === '' ? {} : { q: search.trim() }),
      }),
    enabled: activeProjectId !== null,
  });
  if (activeProjectId === null) return <NoProject />;
  const data = rows.data?.data ?? [];
  return (
    <>
      <PageHeader title={t('risk.pageTitle')} description={t('risk.pageDescription')} />
      <section className="card" aria-labelledby="risk-heading">
        <h2 id="risk-heading">{t('risk.title')}</h2>
        <div className="filters">
          <SelectField
            label={t('risk.entity')}
            value={entityType}
            options={[
              { value: '', label: t('risk.anyType') },
              ...RISK_ENTITY_TYPES.map((type) => ({
                value: type,
                label: t(`risk.entity.${type}` as MessageKey),
              })),
            ]}
            onChange={(event) => {
              setEntityType(event.target.value as RiskEntityType | '');
            }}
          />
          <SelectField
            label={t('risk.minLevel')}
            value={minLevel}
            options={[
              { value: '', label: t('risk.anyLevel') },
              ...RISK_LEVELS.map((level) => ({ value: level, label: riskLevelLabel(level) })),
            ]}
            onChange={(event) => {
              setMinLevel(event.target.value as RiskLevel | '');
            }}
          />
          <SelectField
            label={t('risk.priority')}
            value={priority}
            options={[
              { value: '', label: t('risk.anyPriority') },
              ...TESTING_PRIORITIES.map((entry) => ({ value: entry, label: entry })),
            ]}
            onChange={(event) => {
              setPriority(event.target.value as TestingPriority | '');
            }}
          />
          <SelectField
            label={t('risk.sortBy')}
            value={sort}
            options={RISK_SORTS.map((entry) => ({
              value: entry,
              label: t(`risk.sort.${entry}` as MessageKey),
            }))}
            onChange={(event) => {
              setSort(event.target.value as RiskSort);
            }}
          />
          <SelectField
            label={t('risk.order')}
            value={order}
            options={[
              { value: 'desc', label: t('risk.descending') },
              { value: 'asc', label: t('risk.ascending') },
            ]}
            onChange={(event) => {
              setOrder(event.target.value as 'asc' | 'desc');
            }}
          />
          <TextField
            label={t('risk.search')}
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
            }}
          />
        </div>
        <DataState
          isPending={rows.isPending}
          error={rows.error}
          isEmpty={data.length === 0}
          emptyMessage={t('risk.empty')}
        >
          <table className="table" aria-label={t('risk.pageTitle')}>
            <thead>
              <tr>
                <th scope="col">{t('risk.item')}</th>
                <th scope="col">{t('risk.entity')}</th>
                <th scope="col">{t('risk.level')}</th>
                <th scope="col">{t('risk.score')}</th>
                <th scope="col">{t('risk.priority')}</th>
                <th scope="col">{t('risk.linkedCases')}</th>
              </tr>
            </thead>
            <tbody>
              {data.map((row) => (
                <tr
                  key={`${row.entity.type}:${row.entity.id}`}
                  data-testid={`risk-${row.entity.key}`}
                >
                  <td>
                    <Link to={riskEntityPath(row.entity)}>
                      {row.entity.key} · {row.entity.title}
                    </Link>
                  </td>
                  <td>{t(`risk.entity.${row.entity.type}` as MessageKey)}</td>
                  <td>
                    <RiskBadge level={row.level} />
                    {row.manualLevel !== null && <small> {t('risk.manualLevel')}</small>}
                  </td>
                  <td>{formatNumber(row.score)}</td>
                  <td>{row.priority}</td>
                  <td>{formatNumber(row.linkedCases)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </DataState>
      </section>
      <RiskSettingsCard projectId={activeProjectId} />
    </>
  );
}
