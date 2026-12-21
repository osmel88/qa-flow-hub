import {
  PRIORITIES,
  WORK_ITEM_STATUSES,
  artifactReference,
  WORK_ITEM_TYPES,
  canBeParentOf,
  isOpenRelease,
} from '@qa-flow-hub/shared';
import type { WorkItemDetailView, WorkItemStatus, WorkItemType } from '@qa-flow-hub/shared';
import { Badge, Button, DataState, SelectField, TextField } from '@qa-flow-hub/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  codeReviewsApi,
  developmentApi,
  projectsApi,
  releasesApi,
  requirementsApi,
  testDesignApi,
  workItemsApi,
} from '../api/endpoints';
import { ApiError } from '../api/http-client';
import { PageHeader } from '../components/PageHeader';
import { humanize, toneFor } from '../components/status';
import { formatDateTime } from '../i18n/format';
import { useProjectPermissions } from '../components/use-project-permissions';
import { CodeReviewRow } from './CodeReviewsPage';
import { ArtifactSummary } from './DevelopmentPage';
import { rollupText } from './HierarchyPage';
import { WORK_ITEM_TONE, parseLabels } from './WorkItemsPage';
import { DeploymentsOf } from './DeploymentsPage';
import { t } from '../i18n/i18n';
import { RiskPanel } from '../components/Risk';

interface Draft {
  title: string;
  description: string;
  type: WorkItemType;
  status: WorkItemStatus;
  priority: (typeof PRIORITIES)[number];
  estimate: string;
  labels: string;
  assigneeId: string;
  parentId: string;
  releaseId: string;
}

function draftOf(item: WorkItemDetailView): Draft {
  return {
    title: item.title,
    description: item.description ?? '',
    type: item.type,
    status: item.status,
    priority: item.priority as Draft['priority'],
    estimate: item.estimate === null ? '' : String(item.estimate),
    labels: item.labels.join(', '),
    assigneeId: item.assigneeId ?? '',
    parentId: item.parentId ?? '',
    releaseId: item.releaseId ?? '',
  };
}

export function WorkItemDetailPage(): React.JSX.Element {
  const { workItemId = '' } = useParams();
  const item = useQuery({
    queryKey: ['work-items', 'detail', workItemId],
    queryFn: () => workItemsApi.get(workItemId),
  });
  // Lives here: a save bumps `version`, which remounts the editor below.
  const [savedVersion, setSavedVersion] = useState<number | null>(null);

  return (
    <DataState isPending={item.isPending} error={item.error} isEmpty={false}>
      {item.data !== undefined && (
        <WorkItemEditor
          key={item.data.version}
          item={item.data}
          saved={savedVersion === item.data.version}
          onSaved={setSavedVersion}
        />
      )}
    </DataState>
  );
}

function WorkItemEditor({
  item,
  saved,
  onSaved,
}: {
  item: WorkItemDetailView;
  saved: boolean;
  onSaved: (version: number) => void;
}): React.JSX.Element {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { can } = useProjectPermissions(item.projectId);
  const [draft, setDraft] = useState<Draft>(() => draftOf(item));
  const [error, setError] = useState<string | null>(null);
  const editable = can('work_items.write');

  const members = useQuery({
    queryKey: ['projects', item.projectId, 'members'],
    queryFn: () => projectsApi.members(item.projectId),
    enabled: editable,
  });
  const releases = useQuery({
    queryKey: ['releases', item.projectId, ''],
    queryFn: () => releasesApi.list({ projectId: item.projectId }),
    enabled: editable,
  });
  const candidates = useQuery({
    queryKey: ['work-items', item.projectId, 'parents'],
    queryFn: () => workItemsApi.list({ projectId: item.projectId }),
    enabled: editable,
  });

  const set = (patch: Partial<Draft>): void => {
    setDraft((current) => ({ ...current, ...patch }));
  };

  const save = useMutation({
    mutationFn: () =>
      workItemsApi.update(item.id, {
        version: item.version,
        title: draft.title.trim(),
        description: draft.description.trim() === '' ? null : draft.description.trim(),
        type: draft.type,
        status: draft.status,
        priority: draft.priority,
        estimate: draft.estimate.trim() === '' ? null : Number(draft.estimate),
        labels: parseLabels(draft.labels),
        assigneeId: draft.assigneeId === '' ? null : draft.assigneeId,
        parentId: draft.parentId === '' ? null : draft.parentId,
        ...(draft.releaseId === (item.releaseId ?? '')
          ? {}
          : { releaseId: draft.releaseId === '' ? null : draft.releaseId }),
      }),
    onSuccess: async (updated) => {
      setError(null);
      onSaved(updated.version);
      await queryClient.invalidateQueries({ queryKey: ['work-items'] });
    },
    onError: (cause) => {
      setError(cause instanceof ApiError ? cause.message : t('workItemDetail.couldNotSaveTheWork'));
    },
  });

  const remove = useMutation({
    mutationFn: () => workItemsApi.remove(item.id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['work-items'] });
      await navigate('/work-items');
    },
    onError: (cause) => {
      setError(
        cause instanceof ApiError ? cause.message : t('workItemDetail.couldNotDeleteTheWork'),
      );
    },
  });

  // Only parents the hierarchy accepts, and never the item itself.
  const parents = (candidates.data?.data ?? []).filter(
    (candidate) => candidate.id !== item.id && canBeParentOf(candidate.type, draft.type),
  );
  const openReleases = (releases.data?.data ?? []).filter(
    (release) => isOpenRelease(release.status) || release.id === item.releaseId,
  );

  return (
    <>
      <PageHeader title={`${item.key} · ${item.title}`} description={humanize(item.type)} />
      {item.ancestors.length > 0 && (
        <nav aria-label={t('workItemDetail.ancestors')} className="muted">
          {item.ancestors.map((ancestor, index) => (
            <span key={ancestor.id}>
              {index > 0 && ' › '}
              <Link to={`/work-items/${ancestor.id}`}>
                {ancestor.key} {ancestor.title}
              </Link>
            </span>
          ))}
        </nav>
      )}
      <p>
        <Badge tone={WORK_ITEM_TONE[item.status]}>{humanize(item.status)}</Badge>{' '}
        <span className="muted">
          {t('workItemDetail.priority')} {humanize(item.priority)} {t('workItemDetail.estimate')}{' '}
          {item.estimate ?? t('workItemDetail.none')} {t('workItemDetail.version')} {item.version}
          {item.rollup.count > 0 && (
            <>
              {' '}
              {t('workItemDetail.children')} {rollupText(item.rollup)}
            </>
          )}
        </span>
      </p>
      {error !== null && (
        <p className="ui-field__error" role="alert">
          {error}
        </p>
      )}
      {saved && <p role="status">{t('workItemDetail.workItemSaved')}</p>}

      <section className="card" aria-labelledby="work-item-edit">
        <h2 id="work-item-edit">{t('workItemDetail.details')}</h2>
        <div className="form-grid">
          <TextField
            label={t('workItemDetail.title')}
            value={draft.title}
            disabled={!editable}
            onChange={(event) => {
              set({ title: event.target.value });
            }}
          />
          <TextField
            label={t('workItemDetail.description')}
            value={draft.description}
            disabled={!editable}
            onChange={(event) => {
              set({ description: event.target.value });
            }}
          />
          <SelectField
            label={t('workItemDetail.type')}
            value={draft.type}
            disabled={!editable}
            options={WORK_ITEM_TYPES.map((value) => ({ value, label: humanize(value) }))}
            onChange={(event) => {
              set({ type: event.target.value as WorkItemType });
            }}
          />
          <SelectField
            label={t('workItemDetail.status')}
            value={draft.status}
            disabled={!editable}
            options={WORK_ITEM_STATUSES.map((value) => ({ value, label: humanize(value) }))}
            onChange={(event) => {
              set({ status: event.target.value as WorkItemStatus });
            }}
          />
          <SelectField
            label={t('workItemDetail.priority')}
            value={draft.priority}
            disabled={!editable}
            options={PRIORITIES.map((value) => ({ value, label: humanize(value) }))}
            onChange={(event) => {
              set({ priority: event.target.value as Draft['priority'] });
            }}
          />
          <TextField
            label={t('workItemDetail.estimate2')}
            type="number"
            min={0}
            step={0.5}
            value={draft.estimate}
            disabled={!editable}
            onChange={(event) => {
              set({ estimate: event.target.value });
            }}
          />
          <TextField
            label={t('workItemDetail.labels')}
            hint={t('workItemDetail.commaSeparated')}
            value={draft.labels}
            disabled={!editable}
            onChange={(event) => {
              set({ labels: event.target.value });
            }}
          />
          <SelectField
            label={t('workItemDetail.assignee')}
            value={draft.assigneeId}
            disabled={!editable}
            options={[
              { value: '', label: t('workItemDetail.unassigned') },
              ...(members.data?.data ?? [])
                .filter((member) => member.hasAccess)
                .map((member) => ({ value: member.userId, label: member.fullName })),
            ]}
            onChange={(event) => {
              set({ assigneeId: event.target.value });
            }}
          />
          <SelectField
            label={t('workItemDetail.parent')}
            value={draft.parentId}
            disabled={!editable}
            options={[
              { value: '', label: t('workItemDetail.noParent') },
              ...parents.map((parent) => ({
                value: parent.id,
                label: `${parent.key} ${parent.title}`,
              })),
            ]}
            onChange={(event) => {
              set({ parentId: event.target.value });
            }}
          />
          <SelectField
            label={t('workItemDetail.release')}
            value={draft.releaseId}
            disabled={!editable}
            options={[
              { value: '', label: t('workItemDetail.noRelease') },
              ...openReleases.map((release) => ({
                value: release.id,
                label: `${release.name} (${release.version})`,
              })),
            ]}
            onChange={(event) => {
              set({ releaseId: event.target.value });
            }}
          />
        </div>
        {editable && (
          <div className="row-actions">
            <Button
              loading={save.isPending}
              disabled={draft.title.trim().length < 3}
              onClick={() => {
                save.mutate();
              }}
            >
              {t('workItemDetail.saveChanges')}
            </Button>
            {can('work_items.manage') && (
              <Button
                variant="secondary"
                loading={remove.isPending}
                onClick={() => {
                  remove.mutate();
                }}
              >
                {t('workItemDetail.deleteWorkItem')}
              </Button>
            )}
          </div>
        )}
      </section>

      <ImplementsSection item={item} editable={editable} />
      <TestCasesSection item={item} editable={editable} />

      <DevelopmentSection item={item} editable={editable} />

      <CodeReviewsSection item={item} />
      <DeploymentsOf projectId={item.projectId} filter={{ workItemId: item.id }} />

      <section className="card" aria-labelledby="work-item-children">
        <h2 id="work-item-children">{t('workItemDetail.children2')}</h2>
        {item.children.length === 0 ? (
          <p className="muted">{t('workItemDetail.noChildItems')}</p>
        ) : (
          <ul>
            {item.children.map((child) => (
              <li key={child.id}>
                <Link to={`/work-items/${child.id}`}>
                  {child.key} {child.title}
                </Link>{' '}
                <span className="muted">
                  {humanize(child.type)} · {humanize(child.status)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <RiskPanel type="work_item" id={item.id} projectId={item.projectId} />
      <HistorySection item={item} />
    </>
  );
}

/** Requirements this work item implements (S4-F4). */
function ImplementsSection({
  item,
  editable,
}: {
  item: WorkItemDetailView;
  editable: boolean;
}): React.JSX.Element {
  const queryClient = useQueryClient();
  const [choice, setChoice] = useState('');
  const [error, setError] = useState<string | null>(null);
  const candidates = useQuery({
    queryKey: ['requirements', item.projectId, 'link-candidates'],
    queryFn: () => requirementsApi.listAll({ projectId: item.projectId }),
    enabled: editable,
  });
  const refresh = async () => {
    setError(null);
    await queryClient.invalidateQueries({ queryKey: ['work-items', 'detail', item.id] });
    await queryClient.invalidateQueries({ queryKey: ['requirements'] });
  };
  const onError = (cause: unknown) => {
    setError(cause instanceof ApiError ? cause.message : t('workItemDetail.couldNotUpdateTheLink'));
  };
  const link = useMutation({
    mutationFn: (requirementId: string) => workItemsApi.linkRequirement(item.id, requirementId),
    onSuccess: async () => {
      setChoice('');
      await refresh();
    },
    onError,
  });
  const unlink = useMutation({
    mutationFn: (requirementId: string) => workItemsApi.unlinkRequirement(item.id, requirementId),
    onSuccess: refresh,
    onError,
  });
  const linked = new Set(item.requirements.map((requirement) => requirement.requirementId));
  const options = (candidates.data ?? []).filter((requirement) => !linked.has(requirement.id));

  return (
    <section className="card" aria-labelledby="work-item-requirements">
      <h2 id="work-item-requirements">{t('workItemDetail.implements')}</h2>
      {item.requirements.length === 0 ? (
        <p className="muted">{t('workItemDetail.thisItemDoesNotImplement')}</p>
      ) : (
        <ul className="link-list">
          {item.requirements.map((requirement) => (
            <li key={requirement.linkId}>
              <Link to={`/requirements/${requirement.requirementId}`}>
                <Badge tone="info">{requirement.key}</Badge> {requirement.title}
              </Link>{' '}
              {editable && (
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label={t('workItemDetail.unlink', { key: requirement.key })}
                  onClick={() => {
                    unlink.mutate(requirement.requirementId);
                  }}
                >
                  {t('workItemDetail.unlink2')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {editable && (
        <form
          className="inline-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (choice !== '') {
              link.mutate(choice);
            }
          }}
        >
          <SelectField
            label={t('workItemDetail.linkRequirement')}
            value={choice}
            options={[
              { value: '', label: t('workItemDetail.chooseARequirement') },
              ...options.map((requirement) => ({
                value: requirement.id,
                label: `${requirement.key} · ${requirement.title}`,
              })),
            ]}
            onChange={(event) => {
              setChoice(event.target.value);
            }}
          />
          <Button type="submit" disabled={choice === '' || link.isPending}>
            {t('workItemDetail.linkRequirement')}
          </Button>
        </form>
      )}
      {error !== null && (
        <p className="ui-field__error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/** Test cases linked directly to the work item; they count for its risk coverage (S7-F9). */
function TestCasesSection({
  item,
  editable,
}: {
  item: WorkItemDetailView;
  editable: boolean;
}): React.JSX.Element {
  const queryClient = useQueryClient();
  const [choice, setChoice] = useState('');
  const [error, setError] = useState<string | null>(null);
  const linkedCases = useQuery({
    queryKey: ['work-items', 'test-cases', item.id],
    queryFn: () => workItemsApi.testCases(item.id),
  });
  const candidates = useQuery({
    queryKey: ['test-cases', item.projectId, 'link-candidates'],
    queryFn: () => testDesignApi.allCases({ projectId: item.projectId }),
    enabled: editable,
  });
  const refresh = async () => {
    setError(null);
    await queryClient.invalidateQueries({ queryKey: ['work-items', 'test-cases', item.id] });
    await queryClient.invalidateQueries({ queryKey: ['risk'] });
  };
  const onError = (cause: unknown) => {
    setError(cause instanceof ApiError ? cause.message : t('risk.couldNotLink'));
  };
  const link = useMutation({
    mutationFn: (testCaseId: string) => workItemsApi.linkTestCase(item.id, testCaseId),
    onSuccess: async () => {
      setChoice('');
      await refresh();
    },
    onError,
  });
  const unlink = useMutation({
    mutationFn: (testCaseId: string) => workItemsApi.unlinkTestCase(item.id, testCaseId),
    onSuccess: refresh,
    onError,
  });
  const rows = linkedCases.data ?? [];
  const linked = new Set(rows.map((row) => row.testCaseId));
  const options = (candidates.data ?? []).filter((testCase) => !linked.has(testCase.id));

  return (
    <section className="card" aria-labelledby="work-item-test-cases">
      <h2 id="work-item-test-cases">{t('risk.linkedTestCases')}</h2>
      {rows.length === 0 ? (
        <p className="muted">{t('risk.noLinkedTestCases')}</p>
      ) : (
        <ul className="link-list">
          {rows.map((row) => (
            <li key={row.linkId}>
              <Link to={`/test-cases/${row.testCaseId}`}>
                <Badge tone="info">{row.key}</Badge> {row.title}
              </Link>{' '}
              {row.lastResult === null ? (
                <span className="muted">{t('workItemDetail.notExecutedYet')}</span>
              ) : (
                <span>
                  <Badge tone={toneFor(row.lastResult.status)}>
                    {humanize(row.lastResult.status)}
                  </Badge>{' '}
                  <Link to={`/test-runs/${row.lastResult.testRunId}`}>
                    {row.lastResult.testRunName}
                  </Link>{' '}
                  <span className="muted">{formatDateTime(row.lastResult.executedAt)}</span>
                </span>
              )}{' '}
              {row.openDefects.map((defect) => (
                <span key={defect.id}>
                  <Badge tone={toneFor(defect.severity)}>{defect.key}</Badge>{' '}
                  <span className="muted">
                    {defect.title} · {humanize(defect.status)}
                  </span>{' '}
                </span>
              ))}
              {editable && (
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label={t('risk.unlinkTestCaseLabel', { key: row.key })}
                  onClick={() => {
                    unlink.mutate(row.testCaseId);
                  }}
                >
                  {t('risk.unlinkTestCase')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {editable && (
        <form
          className="inline-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (choice !== '') {
              link.mutate(choice);
            }
          }}
        >
          <SelectField
            label={t('risk.linkTestCase')}
            value={choice}
            options={[
              { value: '', label: t('risk.chooseTestCase') },
              ...options.map((testCase) => ({
                value: testCase.id,
                label: `${testCase.key} · ${testCase.title}`,
              })),
            ]}
            onChange={(event) => {
              setChoice(event.target.value);
            }}
          />
          <Button type="submit" disabled={choice === '' || link.isPending}>
            {t('risk.linkTestCase')}
          </Button>
        </form>
      )}
      {error !== null && (
        <p className="ui-field__error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/** Branches, commits, pull requests, builds and deployments of the item (S5-F1). */
/** Code reviews linked to the work item (S5-F3). */
function CodeReviewsSection({ item }: { item: WorkItemDetailView }): React.JSX.Element {
  const reviews = useQuery({
    queryKey: ['code-reviews', 'work-item', item.id],
    queryFn: () => codeReviewsApi.forWorkItem(item.id),
    staleTime: 0,
    refetchOnMount: 'always',
  });
  return (
    <section className="card" aria-labelledby="work-item-code-reviews">
      <h2 id="work-item-code-reviews">{t('workItemDetail.codeReviews')}</h2>
      {(reviews.data ?? []).length === 0 ? (
        <p className="muted">{t('workItemDetail.noCodeReviewYet')}</p>
      ) : (
        <ul aria-label={t('workItemDetail.codeReviewsOfTheWork')}>
          {(reviews.data ?? []).map((review) => (
            <li key={review.id}>
              <CodeReviewRow review={review} />
            </li>
          ))}
        </ul>
      )}
      <Link to="/code-reviews">{t('workItemDetail.openOrBrowseCodeReviews')}</Link>
    </section>
  );
}

function DevelopmentSection({
  item,
  editable,
}: {
  item: WorkItemDetailView;
  editable: boolean;
}): React.JSX.Element {
  const queryClient = useQueryClient();
  const [choice, setChoice] = useState('');
  const [error, setError] = useState<string | null>(null);
  const development = useQuery({
    queryKey: ['development', 'work-item', item.id],
    queryFn: () => developmentApi.forWorkItem(item.id),
    staleTime: 0,
    refetchOnMount: 'always',
  });
  const candidates = useQuery({
    queryKey: ['development', item.projectId, 'link-candidates'],
    queryFn: () => developmentApi.list({ projectId: item.projectId }),
    enabled: editable,
  });
  const refresh = async () => {
    setError(null);
    await queryClient.invalidateQueries({ queryKey: ['development'] });
  };
  const onError = (cause: unknown) => {
    setError(cause instanceof ApiError ? cause.message : t('workItemDetail.couldNotUpdateTheLink'));
  };
  const link = useMutation({
    mutationFn: (artifactId: string) => developmentApi.link(item.id, artifactId),
    onSuccess: async () => {
      setChoice('');
      await refresh();
    },
    onError,
  });
  const unlink = useMutation({
    mutationFn: (artifactId: string) => developmentApi.unlink(item.id, artifactId),
    onSuccess: refresh,
    onError,
  });
  const artifacts = development.data?.artifacts ?? [];
  const linked = new Set(artifacts.map((artifact) => artifact.id));
  const options = (candidates.data?.data ?? []).filter((artifact) => !linked.has(artifact.id));

  return (
    <section className="card" aria-labelledby="work-item-development">
      <h2 id="work-item-development">{t('workItemDetail.development')}</h2>
      {development.data !== undefined && (
        <p>
          {t('workItemDetail.status2')}{' '}
          <span data-testid="development-status">{humanize(development.data.summary.status)}</span>
          {development.data.summary.evidence.length > 0 && (
            <>
              {' '}
              {t('workItemDetail.from')}{' '}
              {artifacts
                .filter((artifact) => development.data.summary.evidence.includes(artifact.id))
                .map((artifact) => (
                  <Link
                    key={artifact.id}
                    to={`/development?workItemId=${item.id}`}
                    data-testid="development-evidence"
                  >
                    {humanize(artifact.kind)} {artifactReference(artifact)}{' '}
                  </Link>
                ))}
            </>
          )}
        </p>
      )}
      <DataState
        isPending={development.isPending}
        error={development.error}
        isEmpty={artifacts.length === 0}
        emptyMessage={t('workItemDetail.noDevelopmentActivityIsLinked')}
      >
        <ul className="link-list">
          {artifacts.map((artifact) => (
            <li key={artifact.linkId}>
              <ArtifactSummary artifact={artifact} />{' '}
              {artifact.workItems.length > 1 && (
                <span className="muted">
                  {t('workItemDetail.also')}{' '}
                  {artifact.workItems
                    .filter((entry) => entry.workItemId !== item.id)
                    .map((entry) => (
                      <Link key={entry.linkId} to={`/work-items/${entry.workItemId}`}>
                        {entry.key}{' '}
                      </Link>
                    ))}
                </span>
              )}
              {editable && (
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label={t('workItemDetail.unlink3', {
                    kind: artifact.kind,
                    value: artifactReference(artifact),
                  })}
                  onClick={() => {
                    unlink.mutate(artifact.id);
                  }}
                >
                  {t('workItemDetail.unlink2')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      </DataState>
      <p>
        <Link to={`/development?workItemId=${item.id}`}>
          {t('workItemDetail.recordOrBrowseDevelopmentActivity')}
        </Link>
      </p>
      {editable && (
        <form
          className="inline-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (choice !== '') {
              link.mutate(choice);
            }
          }}
        >
          <SelectField
            label={t('workItemDetail.linkDevelopmentArtifact')}
            value={choice}
            options={[
              { value: '', label: t('workItemDetail.chooseAnArtifact') },
              ...options.map((artifact) => ({
                value: artifact.id,
                label: `${humanize(artifact.kind)} ${artifactReference(artifact)}${
                  artifact.title === null ? '' : ` · ${artifact.title}`
                }`,
              })),
            ]}
            onChange={(event) => {
              setChoice(event.target.value);
            }}
          />
          <Button type="submit" disabled={choice === '' || link.isPending}>
            {t('workItemDetail.linkArtifact')}
          </Button>
        </form>
      )}
      {error !== null && (
        <p className="ui-field__error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/** Who changed the work item and when, from the audit trail. */
function HistorySection({ item }: { item: WorkItemDetailView }): React.JSX.Element {
  const history = useQuery({
    queryKey: ['work-items', 'history', item.id, item.version],
    queryFn: () => workItemsApi.history(item.id),
  });

  return (
    <section className="card" aria-labelledby="work-item-history">
      <h2 id="work-item-history">{t('workItemDetail.history')}</h2>
      <DataState
        isPending={history.isPending}
        error={history.error}
        isEmpty={(history.data ?? []).length === 0}
        emptyMessage={t('workItemDetail.noHistoryYet')}
      >
        <ol className="link-list" aria-label={t('workItemDetail.history')}>
          {(history.data ?? []).map((entry) => (
            <li key={entry.id}>
              <span className="muted">{formatDateTime(entry.createdAt)}</span>{' '}
              <strong>{entry.actor?.fullName ?? t('workItemDetail.system')}</strong>{' '}
              {entry.statusChange === null ? (
                <span>{entry.summary ?? humanize(entry.action)}</span>
              ) : (
                <span>
                  {t('workItemDetail.statusChanged')}{' '}
                  <Badge tone={WORK_ITEM_TONE[entry.statusChange.from]}>
                    {humanize(entry.statusChange.from)}
                  </Badge>{' '}
                  →{' '}
                  <Badge tone={WORK_ITEM_TONE[entry.statusChange.to]}>
                    {humanize(entry.statusChange.to)}
                  </Badge>
                </span>
              )}
            </li>
          ))}
        </ol>
      </DataState>
    </section>
  );
}
