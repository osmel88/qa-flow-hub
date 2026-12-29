import {
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_STATUSES,
  NOTIFICATION_TYPES,
  type NotificationCategory,
  type NotificationStatus,
  type NotificationType,
  type NotificationView,
} from '@qa-flow-hub/shared';
import { Badge, type BadgeTone, Button, DataState } from '@qa-flow-hub/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { notificationsApi } from '../api/endpoints';
import { useAuth } from '../auth/auth-context';
import { hasCapability } from '../auth/capabilities';
import { PageHeader } from '../components/PageHeader';
import { humanize } from '../components/status';
import { formatDateTime } from '../i18n/format';
import { t } from '../i18n/i18n';
import type { MessageKey } from '../i18n/messages/en';
import { useProject } from '../project/project-context';

const STATUS_TONES: Record<NotificationStatus, BadgeTone> = {
  pending: 'info',
  sent: 'success',
  failed: 'danger',
  skipped: 'neutral',
};

/** A glyph per category so a long list scans by kind (decorative: the title says it). */
const CATEGORY_ICONS: Record<NotificationCategory, string> = {
  security: '🔒',
  onboarding: '✉️',
  test_run_assignments: '▶️',
  defect_assignments: '🐞',
  status_changes: '🔄',
  test_case_reviews: '📝',
  quality_alerts: '⚠️',
  billing: '🧾',
};

const DECISIONS: Record<string, string> = {
  go: 'GO',
  go_with_risks: 'GO WITH RISKS',
  no_go: 'NO-GO',
  insufficient_data: 'INSUFFICIENT DATA',
};

type Scope = 'mine' | 'organization';

function formatMoment(value: string | null): string {
  return value === null ? '—' : formatDateTime(value);
}

function outcomeOf(row: NotificationView): string {
  if (row.status === 'failed') {
    const reason = humanize(row.failureReason ?? 'rejected');
    return row.nextAttemptAt === null
      ? t('notifications.noMoreAutomaticRetries', { reason })
      : t('notifications.retry', { reason, value: formatMoment(row.nextAttemptAt) });
  }
  if (row.status === 'skipped') {
    return humanize(row.skipReason ?? 'skipped');
  }
  return '';
}

export function titleOf(type: NotificationType): string {
  return t(`notifications.type.${type}` as MessageKey);
}

/**
 * The localized one-line summary of a quality alert, from its metadata (the
 * ledger stores ids and labels, never a body). Other types keep their subject.
 */
export function descriptionOf(row: NotificationView): string {
  const m = row.metadata;
  const entity = [m['gapEntityKey'], m['gapEntityTitle']].filter(Boolean).join(' — ');
  switch (row.type) {
    case 'coverage_gap_critical_opened':
      return t('notifications.desc.coverage_gap_critical_opened', {
        entity,
        gapType: humanize(m['gapType'] ?? ''),
        occurrence: t(`notifications.desc.occurrence.${m['occurrence'] ?? 'opened'}` as MessageKey),
      });
    case 'coverage_gap_acceptance_expiring':
      return t('notifications.desc.coverage_gap_acceptance_expiring', {
        entity,
        gapType: humanize(m['gapType'] ?? ''),
        acceptedBy: m['acceptedByName'] ?? '—',
        expiresAt: m['expiresAt'] === undefined ? '—' : formatDateTime(m['expiresAt']),
      });
    case 'release_readiness_degraded':
      return t('notifications.desc.release_readiness_degraded', {
        release: m['releaseName'] ?? '',
        from: DECISIONS[m['fromDecision'] ?? ''] ?? '—',
        to: DECISIONS[m['toDecision'] ?? ''] ?? '—',
        blockers: m['blockers'] ?? '0',
        warnings: m['warnings'] ?? '0',
      });
    case 'test_case_review_stale':
      return t(
        m['role'] === 'submitter'
          ? 'notifications.desc.test_case_review_stale.submitter'
          : 'notifications.desc.test_case_review_stale.reviewer',
        {
          testCase: [m['testCaseKey'], m['testCaseTitle']].filter(Boolean).join(' — '),
          version: m['version'] ?? '',
          days: m['daysOpen'] ?? '',
        },
      );
    default:
      return row.subject;
  }
}

/**
 * The development outbox is a separate table because it shows message bodies,
 * which the ledger deliberately never stores. It is only rendered while the
 * configured provider is inspectable (the mock) and only to owners/admins, the
 * same rule the API enforces.
 */
function MockOutbox(): React.JSX.Element {
  const outbox = useQuery({
    queryKey: ['notifications', 'outbox'],
    queryFn: () => notificationsApi.outbox({ pageSize: 50 }),
    staleTime: 0,
    refetchOnMount: 'always',
  });

  return (
    <section className="card" aria-labelledby="mock-outbox-title">
      <h2 id="mock-outbox-title">
        {t('notifications.mockOutbox')}{' '}
        <Badge tone="warning">{t('notifications.developmentOnly')}</Badge>
      </h2>
      <p className="muted">{t('notifications.messagesTheMockProviderCaptured')}</p>
      <DataState
        isPending={outbox.isPending}
        error={outbox.error}
        isEmpty={outbox.data?.data.length === 0}
        emptyMessage={t('notifications.noCapturedEmailsYetInvite')}
      >
        <ul className="plain-list">
          {outbox.data?.data.map((mail) => (
            <li key={mail.notificationId}>
              <details>
                <summary>
                  <strong>{mail.subject}</strong> → {mail.to}{' '}
                  <span className="muted">({formatMoment(mail.capturedAt)})</span>
                </summary>
                <pre className="token">{mail.text}</pre>
              </details>
            </li>
          ))}
        </ul>
      </DataState>
    </section>
  );
}

export function NotificationsPage(): React.JSX.Element {
  const { activeOrganization } = useAuth();
  const { projects, selectProject } = useProject();
  const navigate = useNavigate();
  const canInspect = hasCapability(activeOrganization, 'inspectNotifications');
  const [scope, setScope] = useState<Scope>('mine');
  const [category, setCategory] = useState<NotificationCategory | ''>('');
  const [type, setType] = useState<NotificationType | ''>('');
  const [status, setStatus] = useState<NotificationStatus | ''>('');
  const queryClient = useQueryClient();
  const retry = useMutation({
    mutationFn: (id: string) => notificationsApi.retry(id),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['notifications'] }),
  });
  const markRead = useMutation({
    mutationFn: ({ id, read }: { id: string; read: boolean }) =>
      notificationsApi.markRead(id, read),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['notifications'] }),
  });
  const canRetry = canInspect && scope === 'organization';
  const mine = scope === 'mine';

  const provider = useQuery({
    queryKey: ['notifications', activeOrganization?.id, 'provider'],
    queryFn: () => notificationsApi.provider(),
  });
  const ledger = useQuery({
    queryKey: ['notifications', activeOrganization?.id, 'list', scope, category, type, status],
    staleTime: 0,
    refetchOnMount: 'always',
    queryFn: () =>
      notificationsApi.list({
        scope,
        ...(category === '' ? {} : { category }),
        ...(type === '' ? {} : { type }),
        ...(status === '' ? {} : { status }),
        pageSize: 50,
      }),
  });

  const projectName = (id: string | null): string =>
    id === null ? '—' : (projects.find((project) => project.id === id)?.name ?? '—');

  /** Opens the subject in its project; marks the notification read on the way. */
  const open = (row: NotificationView): void => {
    if (row.link === null) return;
    if (mine && row.readAt === null) markRead.mutate({ id: row.id, read: true });
    if (row.projectId !== null) selectProject(row.projectId);
    void navigate(row.link);
  };

  return (
    <>
      <PageHeader
        title={t('notifications.notifications')}
        description={t('notifications.everyEmailQaFlowHub')}
      />

      {provider.data !== undefined && (
        <p className="muted" role="status">
          {t('notifications.emailProvider')} <strong>{provider.data.provider}</strong> (
          {provider.data.mode}
          {provider.data.inspectable ? t('notifications.nothingIsActuallyDelivered') : ''}
          {t('notifications.from')} {provider.data.fromAddress}.{' '}
          <Link to="/profile">{t('notifications.notificationPreferences')}</Link>
        </p>
      )}

      <section className="card filters" aria-label={t('notifications.filters')}>
        {canInspect && (
          <label className="ui-field">
            <span className="ui-field__label">{t('notifications.scope')}</span>
            <select
              className="ui-input"
              aria-label={t('notifications.scope')}
              value={scope}
              onChange={(event) => {
                setScope(event.target.value as Scope);
              }}
            >
              <option value="mine">{t('notifications.addressedToMe')}</option>
              <option value="organization">{t('notifications.wholeOrganization')}</option>
            </select>
          </label>
        )}
        <label className="ui-field">
          <span className="ui-field__label">{t('notifications.category')}</span>
          <select
            className="ui-input"
            aria-label={t('notifications.category')}
            value={category}
            onChange={(event) => {
              setCategory(event.target.value as NotificationCategory | '');
            }}
          >
            <option value="">{t('notifications.allCategories')}</option>
            {NOTIFICATION_CATEGORIES.map((value) => (
              <option key={value} value={value}>
                {t(`notifications.category.${value}` as MessageKey)}
              </option>
            ))}
          </select>
        </label>
        <label className="ui-field">
          <span className="ui-field__label">{t('notifications.type')}</span>
          <select
            className="ui-input"
            aria-label={t('notifications.type')}
            value={type}
            onChange={(event) => {
              setType(event.target.value as NotificationType | '');
            }}
          >
            <option value="">{t('notifications.allTypes')}</option>
            {NOTIFICATION_TYPES.map((value) => (
              <option key={value} value={value}>
                {titleOf(value)}
              </option>
            ))}
          </select>
        </label>
        <label className="ui-field">
          <span className="ui-field__label">{t('notifications.status')}</span>
          <select
            className="ui-input"
            aria-label={t('notifications.status')}
            value={status}
            onChange={(event) => {
              setStatus(event.target.value as NotificationStatus | '');
            }}
          >
            <option value="">{t('notifications.allStatuses')}</option>
            {NOTIFICATION_STATUSES.map((value) => (
              <option key={value} value={value}>
                {humanize(value)}
              </option>
            ))}
          </select>
        </label>
      </section>

      <section className="card">
        <DataState
          isPending={ledger.isPending}
          error={ledger.error}
          isEmpty={ledger.data?.data.length === 0}
          emptyMessage={t('notifications.noNotificationsYet')}
        >
          {retry.error !== null && (
            <p className="ui-field__error" role="alert">
              {retry.error instanceof Error ? retry.error.message : t('notifications.retryFailed')}
            </p>
          )}
          <table className="table">
            <thead>
              <tr>
                <th>{t('notifications.when')}</th>
                <th>{t('notifications.type')}</th>
                <th>{t('notifications.subject')}</th>
                <th>{t('notifications.project')}</th>
                {scope === 'organization' && <th>{t('notifications.recipient')}</th>}
                <th>{t('notifications.status')}</th>
                <th>{t('notifications.outcome')}</th>
                <th>{t('notifications.delivered')}</th>
                <th aria-label={t('notifications.actions')} />
              </tr>
            </thead>
            <tbody>
              {ledger.data?.data.map((row) => {
                const title = titleOf(row.type);
                const unread = mine && row.readAt === null;
                return (
                  <tr
                    key={row.id}
                    data-testid={`notification-${row.type}`}
                    data-read={row.readAt === null ? 'false' : 'true'}
                    className={unread ? 'notification--unread' : undefined}
                  >
                    <td>{formatMoment(row.createdAt)}</td>
                    <td>
                      <span aria-hidden="true">{CATEGORY_ICONS[row.category]}</span>{' '}
                      {unread ? <strong>{title}</strong> : title}
                      {mine && (
                        <>
                          {' '}
                          <Badge tone={unread ? 'info' : 'neutral'}>
                            {unread ? t('notifications.unread') : t('notifications.read')}
                          </Badge>
                        </>
                      )}
                    </td>
                    <td>
                      <span>{descriptionOf(row)}</span>
                      {descriptionOf(row) !== row.subject && (
                        <div className="muted">{row.subject}</div>
                      )}
                    </td>
                    <td>{projectName(row.projectId)}</td>
                    {scope === 'organization' && <td>{row.recipientEmail}</td>}
                    <td>
                      <Badge tone={STATUS_TONES[row.status]}>{row.status}</Badge>
                    </td>
                    <td>{outcomeOf(row)}</td>
                    <td>{formatMoment(row.deliveredAt)}</td>
                    <td className="table__actions">
                      {row.link !== null && (
                        <Button
                          variant="secondary"
                          aria-label={t('notifications.openLabel', { title })}
                          onClick={() => {
                            open(row);
                          }}
                        >
                          {t('notifications.open')}
                        </Button>
                      )}{' '}
                      {mine && (
                        <Button
                          variant="secondary"
                          aria-label={
                            unread
                              ? t('notifications.markReadLabel', { title })
                              : t('notifications.markUnreadLabel', { title })
                          }
                          disabled={markRead.isPending}
                          onClick={() => {
                            markRead.mutate({ id: row.id, read: unread });
                          }}
                        >
                          {unread ? t('notifications.markRead') : t('notifications.markUnread')}
                        </Button>
                      )}
                      {canRetry && row.status === 'failed' && (
                        <Button
                          variant="secondary"
                          aria-label={t('notifications.retry2', { subject: row.subject })}
                          disabled={retry.isPending}
                          onClick={() => {
                            retry.mutate(row.id);
                          }}
                        >
                          {t('notifications.retryNow')}
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </DataState>
      </section>

      {canInspect && provider.data?.inspectable === true && <MockOutbox />}
    </>
  );
}
