import { Badge, Button, DataState, SelectField, TextAreaField, TextField } from '@qa-flow-hub/ui';
import { isApprovedVersion } from '@qa-flow-hub/shared';
import type {
  TestCaseApprovalMode,
  TestCaseDetailView,
  TestCaseReviewPolicy,
  TestCaseReviewRoundView,
  TestCaseReviewStatus,
} from '@qa-flow-hub/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { testCaseReviewsApi } from '../api/endpoints';
import { ApiError } from '../api/http-client';
import { useAuth } from '../auth/auth-context';
import { t } from '../i18n/i18n';
import { formatDateTime } from '../i18n/format';
import { useProjectPermissions } from './use-project-permissions';
import type { MessageKey } from '../i18n/messages/en';
import type { BadgeTone } from '@qa-flow-hub/ui';

const TONE: Record<TestCaseReviewStatus, BadgeTone> = {
  draft: 'neutral',
  in_review: 'info',
  approved: 'success',
  changes_requested: 'warning',
};

export function reviewStatusLabel(status: string): string {
  return t(`testCaseReview.status.${status}` as MessageKey);
}

/** Review state of a case; warns when the current version is newer than the approved one. */
export function ReviewBadge({
  status,
  currentVersion,
  approvedVersion,
}: {
  status: TestCaseReviewStatus;
  currentVersion: number;
  approvedVersion: number | null;
}): React.JSX.Element {
  const outdated = approvedVersion !== null && approvedVersion < currentVersion;
  return (
    <span className="review-badge" data-testid="review-badge">
      <Badge tone={TONE[status]}>{reviewStatusLabel(status)}</Badge>
      {outdated && (
        <>
          {' '}
          <Badge tone="warning">
            {t('testCaseReview.outdated', { approved: approvedVersion })}
          </Badge>
        </>
      )}
    </span>
  );
}

interface PanelProps {
  detail: TestCaseDetailView;
  can: (permission: 'test_design.submit' | 'test_design.review' | 'test_design.approve') => boolean;
}

/**
 * Review & approval of a case (S7-F10). The API decides every rule; the
 * panel only hides actions the caller cannot take.
 */
export function TestCaseReviewPanel({ detail, can }: PanelProps): React.JSX.Element {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const [selected, setSelected] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [decisionComment, setDecisionComment] = useState('');
  const [comment, setComment] = useState('');
  const [error, setError] = useState<string | null>(null);

  const state = useQuery({
    queryKey: ['case-review', detail.id, detail.version],
    queryFn: () => testCaseReviewsApi.state(detail.id),
    placeholderData: keepPreviousData,
  });
  const canSubmit = can('test_design.submit');
  const candidates = useQuery({
    queryKey: ['case-review-candidates', detail.id],
    queryFn: () => testCaseReviewsApi.candidates(detail.id),
    enabled: canSubmit,
  });

  const current = state.data?.current ?? null;
  const activeReviewers = current?.reviewers.filter((r) => r.removedAt === null) ?? [];
  const reviewerKey = activeReviewers.map((r) => r.user.id).join(',');
  useEffect(() => {
    setSelected(reviewerKey === '' ? [] : reviewerKey.split(','));
  }, [reviewerKey]);

  const act = useMutation({
    mutationFn: (run: () => Promise<unknown>) => run(),
    onSuccess: async () => {
      setError(null);
      setNote('');
      setDecisionComment('');
      setComment('');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['case-review', detail.id] }),
        queryClient.invalidateQueries({ queryKey: ['case', detail.id] }),
        queryClient.invalidateQueries({ queryKey: ['cases'] }),
      ]);
    },
    onError: (cause) => {
      setError(cause instanceof ApiError ? cause.message : t('testCaseReview.actionFailed'));
    },
  });

  const archived = detail.archivedAt !== null;
  const status = state.data?.reviewStatus ?? detail.reviewStatus;
  const mine = activeReviewers.find((r) => r.user.id === user?.id);
  const canDecide = can('test_design.approve') && mine?.decision === 'pending';
  const toggle = (id: string, on: boolean) => {
    setSelected((list) => (on ? [...list, id] : list.filter((entry) => entry !== id)));
  };

  return (
    <section className="card" aria-labelledby="case-review-heading" data-testid="case-review">
      <h2 id="case-review-heading">{t('testCaseReview.heading')}</h2>
      <DataState isPending={state.isPending} error={state.error}>
        {state.data !== undefined && (
          <>
            <p>
              {t('testCaseReview.status')}:{' '}
              <ReviewBadge
                status={status}
                currentVersion={state.data.currentVersion}
                approvedVersion={state.data.approvedVersion}
              />
            </p>
            <p className="muted">
              {t('testCaseReview.currentVersion', { version: state.data.currentVersion })}
              {' · '}
              {state.data.approvedVersion === null
                ? t('testCaseReview.notApproved')
                : t('testCaseReview.approvedVersion', { version: state.data.approvedVersion })}
            </p>
            <PolicyLines policy={state.data.policy} />
            {archived && <p className="muted">{t('testCaseReview.archived')}</p>}
            {error !== null && (
              <p role="alert" className="field-error">
                {error}
              </p>
            )}

            {current !== null && (
              <div data-testid="review-current">
                <p>
                  {t('testCaseReview.reviewedVersion', { version: current.version })}
                  {' · '}
                  {t('testCaseReview.submittedBy', {
                    name: current.submittedBy?.fullName ?? t('testCaseReview.unknown'),
                    date: formatDateTime(current.submittedAt),
                  })}
                </p>
                <p className="muted" data-testid="review-round-policy">
                  {current.approvalMode === 'unanimous'
                    ? t('testCaseReview.roundPolicy.unanimous')
                    : t('testCaseReview.roundPolicy.minimum', { count: current.requiredApprovals })}
                </p>
                {current.note !== null && <p>{current.note}</p>}
                <h3>{t('testCaseReview.reviewers')}</h3>
                <ul>
                  {activeReviewers.map((reviewer) => (
                    <li
                      key={reviewer.user.id}
                      data-testid={`case-reviewer-${reviewer.user.fullName}`}
                    >
                      {reviewer.user.fullName} —{' '}
                      {t(`testCaseReview.decision.${reviewer.decision}` as MessageKey)}
                      {reviewer.comment !== null && `: ${reviewer.comment}`}
                    </li>
                  ))}
                </ul>
                {canDecide && !archived && (
                  <div className="row-actions">
                    <TextAreaField
                      label={t('testCaseReview.decisionComment')}
                      value={decisionComment}
                      onChange={(event) => {
                        setDecisionComment(event.target.value);
                      }}
                    />
                    <Button
                      loading={act.isPending}
                      onClick={() => {
                        act.mutate(() =>
                          testCaseReviewsApi.decide(detail.id, {
                            decision: 'approved',
                            version: state.data.currentVersion,
                            ...(decisionComment.trim() === ''
                              ? {}
                              : { comment: decisionComment.trim() }),
                          }),
                        );
                      }}
                    >
                      {t('testCaseReview.approve')}
                    </Button>
                    <Button
                      variant="secondary"
                      disabled={decisionComment.trim() === ''}
                      loading={act.isPending}
                      onClick={() => {
                        act.mutate(() =>
                          testCaseReviewsApi.decide(detail.id, {
                            decision: 'changes_requested',
                            version: state.data.currentVersion,
                            comment: decisionComment.trim(),
                          }),
                        );
                      }}
                    >
                      {t('testCaseReview.requestChanges')}
                    </Button>
                  </div>
                )}
                {can('test_design.review') && !archived && (
                  <div>
                    <TextAreaField
                      label={t('testCaseReview.comment')}
                      value={comment}
                      onChange={(event) => {
                        setComment(event.target.value);
                      }}
                    />
                    <Button
                      variant="secondary"
                      disabled={comment.trim() === ''}
                      loading={act.isPending}
                      onClick={() => {
                        act.mutate(() => testCaseReviewsApi.comment(detail.id, comment.trim()));
                      }}
                    >
                      {t('testCaseReview.addComment')}
                    </Button>
                  </div>
                )}
              </div>
            )}

            {canSubmit && !archived && (status !== 'approved' || current !== null) && (
              <fieldset className="review-reviewers">
                <legend>{t('testCaseReview.chooseReviewers')}</legend>
                {(candidates.data ?? []).length === 0 && (
                  <p className="muted">{t('testCaseReview.noCandidates')}</p>
                )}
                {(candidates.data ?? []).map((candidate) => (
                  <label key={candidate.id} className="checkbox">
                    <input
                      type="checkbox"
                      checked={selected.includes(candidate.id)}
                      onChange={(event) => {
                        toggle(candidate.id, event.target.checked);
                      }}
                    />
                    {candidate.fullName}
                  </label>
                ))}
                {current === null ? (
                  <>
                    <TextAreaField
                      label={t('testCaseReview.note')}
                      value={note}
                      onChange={(event) => {
                        setNote(event.target.value);
                      }}
                    />
                    <Button
                      disabled={selected.length === 0}
                      loading={act.isPending}
                      onClick={() => {
                        act.mutate(() =>
                          testCaseReviewsApi.submit(detail.id, {
                            reviewerIds: selected,
                            version: state.data.currentVersion,
                            ...(note.trim() === '' ? {} : { note: note.trim() }),
                          }),
                        );
                      }}
                    >
                      {t('testCaseReview.sendForReview')}
                    </Button>
                  </>
                ) : (
                  <div className="row-actions">
                    <Button
                      variant="secondary"
                      disabled={selected.length === 0}
                      loading={act.isPending}
                      onClick={() => {
                        act.mutate(() => testCaseReviewsApi.setReviewers(detail.id, selected));
                      }}
                    >
                      {t('testCaseReview.updateReviewers')}
                    </Button>
                    <Button
                      variant="secondary"
                      loading={act.isPending}
                      onClick={() => {
                        act.mutate(() => testCaseReviewsApi.withdraw(detail.id));
                      }}
                    >
                      {t('testCaseReview.withdraw')}
                    </Button>
                  </div>
                )}
              </fieldset>
            )}

            <h3>{t('testCaseReview.history')}</h3>
            {state.data.history.length === 0 ? (
              <p className="muted">{t('testCaseReview.noHistory')}</p>
            ) : (
              <table className="table" data-testid="review-history">
                <thead>
                  <tr>
                    <th scope="col">{t('testCaseReview.version')}</th>
                    <th scope="col">{t('testCaseReview.result')}</th>
                    <th scope="col">{t('testCaseReview.date')}</th>
                    <th scope="col">{t('testCaseReview.decisions')}</th>
                    <th scope="col">{t('testCaseReview.comments')}</th>
                  </tr>
                </thead>
                <tbody>
                  {state.data.history.map((round) => (
                    <HistoryRow key={round.id} round={round} />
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

function HistoryRow({ round }: { round: TestCaseReviewRoundView }): React.JSX.Element {
  return (
    <tr>
      <td>v{round.version}</td>
      <td>{t(`testCaseReview.round.${round.status}` as MessageKey)}</td>
      <td>{formatDateTime(round.closedAt ?? round.submittedAt)}</td>
      <td>
        {round.reviewers
          .filter((reviewer) => reviewer.removedAt === null)
          .map(
            (reviewer) =>
              `${reviewer.user.fullName}: ${t(`testCaseReview.decision.${reviewer.decision}` as MessageKey)}${
                reviewer.decidedAt === null ? '' : ` (${formatDateTime(reviewer.decidedAt)})`
              }${reviewer.comment === null ? '' : ` — ${reviewer.comment}`}`,
          )
          .join('; ')}
      </td>
      <td>
        {round.comments
          .map((entry) => `${entry.author?.fullName ?? t('testCaseReview.unknown')}: ${entry.body}`)
          .join('; ')}
      </td>
    </tr>
  );
}

function PolicyLines({ policy }: { policy: TestCaseReviewPolicy }): React.JSX.Element {
  return (
    <ul className="muted" data-testid="review-policy">
      <li>
        {policy.reviewRequired
          ? t('testCaseReview.policy.required')
          : t('testCaseReview.policy.optional')}
      </li>
      <li>
        {policy.approvalMode === 'unanimous'
          ? t('testCaseReview.policy.unanimous')
          : t('testCaseReview.policy.minimum', { count: policy.requiredApprovals })}
      </li>
      <li>{t('testCaseReview.policy.self')}</li>
    </ul>
  );
}

/** Project review policy; editable with `test_design.manage` (the API checks it too). */
export function ReviewSettingsCard({ projectId }: { projectId: string }): React.JSX.Element {
  const { can } = useProjectPermissions(projectId);
  const client = useQueryClient();
  const settings = useQuery({
    queryKey: ['case-review-settings', projectId],
    queryFn: () => testCaseReviewsApi.settings(projectId),
    enabled: projectId !== '',
  });
  const [draft, setDraft] = useState<TestCaseReviewPolicy | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (policy: TestCaseReviewPolicy) =>
      testCaseReviewsApi.updateSettings({ projectId, ...policy }),
    onSuccess: (view) => {
      client.setQueryData(['case-review-settings', projectId], view);
      setDraft(null);
      setMessage(t('testCaseReview.settings.saved'));
    },
    onError: (cause) => {
      setMessage(cause instanceof ApiError ? cause.message : t('testCaseReview.settings.failed'));
    },
  });
  const editable = can('test_design.manage');
  const value = draft ?? settings.data ?? null;
  return (
    <section className="card" aria-labelledby="case-review-settings" data-testid="review-settings">
      <h2 id="case-review-settings">{t('testCaseReview.settings.heading')}</h2>
      <DataState isPending={settings.isPending} error={settings.error}>
        {value !== null && (
          <>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={value.reviewRequired}
                disabled={!editable}
                onChange={(event) => {
                  setDraft({ ...value, reviewRequired: event.target.checked });
                }}
              />
              {t('testCaseReview.settings.reviewRequired')}
            </label>
            <p className="muted">{t('testCaseReview.settings.reviewRequiredHint')}</p>
            <SelectField
              label={t('testCaseReview.settings.approvalMode')}
              value={value.approvalMode}
              disabled={!editable}
              options={(['unanimous', 'minimum'] as const).map((mode) => ({
                value: mode,
                label: t(`testCaseReview.settings.mode.${mode}`),
              }))}
              onChange={(event) => {
                setDraft({ ...value, approvalMode: event.target.value as TestCaseApprovalMode });
              }}
            />
            {value.approvalMode === 'minimum' && (
              <TextField
                label={t('testCaseReview.settings.requiredApprovals')}
                type="number"
                min={1}
                max={10}
                value={String(value.requiredApprovals)}
                disabled={!editable}
                onChange={(event) => {
                  setDraft({ ...value, requiredApprovals: Number(event.target.value) });
                }}
              />
            )}
            <p className="muted">{t('testCaseReview.policy.self')}</p>
            {editable ? (
              <Button
                loading={save.isPending}
                disabled={draft === null}
                onClick={() => {
                  setMessage(null);
                  save.mutate(value);
                }}
              >
                {t('testCaseReview.settings.save')}
              </Button>
            ) : (
              <p className="muted">{t('testCaseReview.settings.readOnly')}</p>
            )}
            {message !== null && <p role="status">{message}</p>}
          </>
        )}
      </DataState>
    </section>
  );
}

/** In a plan or cycle: how many scoped cases block its start under `review_required`. */
export function ReviewScopeNotice({
  projectId,
  cases,
}: {
  projectId: string;
  cases: ReadonlyArray<{
    review: {
      status: TestCaseReviewStatus;
      currentVersion: number;
      approvedVersion: number | null;
    } | null;
  }>;
}): React.JSX.Element | null {
  const settings = useQuery({
    queryKey: ['case-review-settings', projectId],
    queryFn: () => testCaseReviewsApi.settings(projectId),
    enabled: projectId !== '',
  });
  if (settings.data?.reviewRequired !== true) return null;
  const pending = cases.filter(
    (entry) =>
      entry.review === null ||
      !isApprovedVersion({
        reviewStatus: entry.review.status,
        version: entry.review.currentVersion,
        approvedVersion: entry.review.approvedVersion,
      }),
  ).length;
  return (
    <p className={pending > 0 ? 'field-error' : 'muted'} data-testid="review-scope-notice">
      {pending > 0
        ? t('testCaseReview.pending.notice', { count: pending })
        : t('testCaseReview.pending.none')}
    </p>
  );
}
