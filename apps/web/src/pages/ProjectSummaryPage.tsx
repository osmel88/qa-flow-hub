import {
  plannedBudgetSchema,
  plannedDatesInOrder,
  projectDeliveryOverdue,
} from '@qa-flow-hub/shared';
import type {
  PlannedBudgetView,
  ProjectMemberView,
  ProjectView,
  UpdateProjectInput,
} from '@qa-flow-hub/shared';
import { Badge, Button, DataState, SelectField, TextField } from '@qa-flow-hub/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { projectsApi, releasesApi, workItemsApi } from '../api/endpoints';
import { ApiError } from '../api/http-client';
import { PageHeader } from '../components/PageHeader';
import { humanize, toneFor } from '../components/status';
import { useProjectPermissions } from '../components/use-project-permissions';
import { formatDateTime, formatMoney } from '../i18n/format';
import { t } from '../i18n/i18n';
import { useProject } from '../project/project-context';

/** People who can see the project, the only ones work can be assigned to. */
export function participants(members: readonly ProjectMemberView[]): ProjectMemberView[] {
  return members
    .filter((member) => member.hasAccess)
    .sort((a, b) => a.fullName.localeCompare(b.fullName) || a.userId.localeCompare(b.userId));
}

/**
 * A read-only summary of one project and its team. It adds no endpoint and no
 * flow of its own: the project comes from `GET /projects/:id` (a hidden or
 * foreign project is the same 404), the team from the project access list,
 * which needs `members.read` here, and the two shortcuts open the existing
 * Project access and Work items screens on this project, where the API checks
 * every change.
 */
export function ProjectSummaryPage(): React.JSX.Element {
  const { projectId = '' } = useParams();
  const navigate = useNavigate();
  const { selectProject } = useProject();
  const { can, isPending: permissionsPending } = useProjectPermissions(projectId);
  const canSeeMembers = can('members.read');

  const project = useQuery({
    queryKey: ['project-summary', projectId],
    queryFn: () => projectsApi.get(projectId),
    // Archiving and restoring happen on the list, so coming back reads them.
    refetchOnMount: 'always',
  });
  const members = useQuery({
    queryKey: ['project-members', projectId],
    queryFn: () => projectsApi.members(projectId),
    enabled: canSeeMembers,
  });

  const open = (path: string) => {
    selectProject(projectId);
    void navigate(path);
  };

  const team = participants(members.data?.data ?? []);

  return (
    <>
      <p>
        <Link to="/projects">{t('projects.backToProjects')}</Link>
      </p>
      <DataState isPending={project.isPending} error={project.error}>
        {project.data !== undefined && (
          <>
            <PageHeader
              title={project.data.name}
              actions={
                <div className="row-actions">
                  {canSeeMembers && (
                    <Button variant="secondary" onClick={() => open('/project-access')}>
                      {t('projects.openProjectAccess')}
                    </Button>
                  )}
                  {can('work_items.write') && (
                    <Button variant="secondary" onClick={() => open('/work-items')}>
                      {t('projects.openTaskAssignment')}
                    </Button>
                  )}
                </div>
              }
            />
            <section className="card" aria-labelledby="project-summary">
              <h2 id="project-summary">{t('projects.summary')}</h2>
              <dl className="details">
                <dt>{t('projects.name')}</dt>
                <dd>{project.data.name}</dd>
                <dt>{t('projects.key')}</dt>
                <dd>
                  <code>{project.data.key}</code>
                </dd>
                <dt>{t('projects.description')}</dt>
                <dd>
                  {project.data.description ?? (
                    <span className="muted">{t('projects.noDescription')}</span>
                  )}
                </dd>
                <dt>{t('projects.status')}</dt>
                <dd>
                  <Badge tone={toneFor(project.data.status)}>{humanize(project.data.status)}</Badge>
                </dd>
                <dt>{t('projects.createdBy')}</dt>
                <dd>
                  {project.data.createdBy === null ? (
                    <span className="muted">{t('projects.creatorUnknown')}</span>
                  ) : (
                    project.data.createdBy.fullName
                  )}
                </dd>
                <dt>{t('projects.createdAt')}</dt>
                <dd>{formatDateTime(project.data.createdAt)}</dd>
              </dl>
            </section>

            <ProgressSection
              projectId={projectId}
              canRead={can('work_items.read')}
              permissionsPending={permissionsPending}
            />

            <PlanningSection
              project={project.data}
              team={team}
              canEdit={can('project.manage') && project.data.status === 'active'}
            />

            <MilestonesSection
              projectId={projectId}
              canRead={can('releases.read')}
              canManage={can('releases.manage')}
              permissionsPending={permissionsPending}
              onManage={() => open('/releases')}
            />

            <section className="card" aria-labelledby="project-team">
              <h2 id="project-team">{t('projects.team')}</h2>
              {permissionsPending ? null : !canSeeMembers ? (
                <p className="muted">{t('projects.teamNotVisible')}</p>
              ) : (
                <DataState
                  isPending={members.isPending}
                  error={members.error}
                  isEmpty={team.length === 0}
                  emptyMessage={t('projects.noParticipants')}
                >
                  <div className="table-scroll-x">
                    <table className="table">
                      <caption className="visually-hidden">{t('projects.team')}</caption>
                      <thead>
                        <tr>
                          <th scope="col">{t('projects.member')}</th>
                          <th scope="col">{t('projects.effectiveRole')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {team.map((member) => (
                          <tr key={member.userId}>
                            <td>
                              {member.fullName}
                              <p className="muted">{member.email}</p>
                            </td>
                            <td>
                              {member.effectiveRole === null ? '—' : humanize(member.effectiveRole)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </DataState>
              )}
            </section>
          </>
        )}
      </DataState>
    </>
  );
}

interface PlanningDraft {
  leadId: string;
  plannedStartDate: string;
  plannedDeliveryDate: string;
  budgetAmount: string;
  budgetCurrency: string;
}

const EMPTY_DRAFT: PlanningDraft = {
  leadId: '',
  plannedStartDate: '',
  plannedDeliveryDate: '',
  budgetAmount: '',
  budgetCurrency: '',
};

function draftOf(project: ProjectView): PlanningDraft {
  return {
    leadId: project.lead?.id ?? '',
    plannedStartDate: project.plannedStartDate ?? '',
    plannedDeliveryDate: project.plannedDeliveryDate ?? '',
    budgetAmount: project.plannedBudget?.amount ?? '',
    budgetCurrency: project.plannedBudget?.currency ?? '',
  };
}

type BudgetDraft =
  { valid: true; value: PlannedBudgetView | null } | { valid: false; message: string };

/**
 * Both fields empty is "no budget"; one alone is incomplete. A Spanish decimal
 * comma is accepted and sent as a dot; the amount stays a string throughout.
 */
export function budgetOf(
  draft: Pick<PlanningDraft, 'budgetAmount' | 'budgetCurrency'>,
): BudgetDraft {
  const amount = draft.budgetAmount.trim().replace(',', '.');
  const currency = draft.budgetCurrency.trim();
  if (amount === '' && currency === '') return { valid: true, value: null };
  if (amount === '' || currency === '') {
    return { valid: false, message: t('projects.budgetIncomplete') };
  }
  const parsed = plannedBudgetSchema.safeParse({ amount, currency });
  return parsed.success
    ? { valid: true, value: parsed.data }
    : { valid: false, message: t('projects.budgetInvalid') };
}

const orNull = (value: string): string | null => (value === '' ? null : value);

/** The viewer's calendar day, `YYYY-MM-DD`, the same form as planned days. */
export function localCalendarDay(now: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * The lead and the planned days. Dates are calendar days shown as stored
 * (`YYYY-MM-DD`), never converted through a time zone. The lead is chosen
 * among the members who already see the project; the API enforces the same
 * rule and `project.manage`, which is what shows the Edit button here.
 */
function PlanningSection({
  project,
  team,
  canEdit,
}: {
  project: ProjectView;
  team: readonly ProjectMemberView[];
  canEdit: boolean;
}): React.JSX.Element {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<PlanningDraft | null>(null);
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: (value: PlanningDraft) =>
      projectsApi.update(project.id, {
        leadId: orNull(value.leadId),
        plannedStartDate: orNull(value.plannedStartDate),
        plannedDeliveryDate: orNull(value.plannedDeliveryDate),
        ...budgetPayload(value),
      }),
    onSuccess: async (updated) => {
      queryClient.setQueryData(['project-summary', project.id], updated);
      setDraft(null);
      setError(null);
      await queryClient.invalidateQueries({ queryKey: ['projects'] });
    },
    onError: (cause) => {
      setError(cause instanceof ApiError ? cause.message : t('projects.planningSaveFailed'));
    },
  });

  // A lead who lost access since being named stays selectable as is, so
  // saving the dates does not silently clear them.
  const leadOptions = [
    { value: '', label: t('projects.unassigned') },
    ...team.map((member) => ({ value: member.userId, label: member.fullName })),
    ...(project.lead !== null && !team.some((member) => member.userId === project.lead?.id)
      ? [{ value: project.lead.id, label: project.lead.fullName }]
      : []),
  ];

  // Only who may see the budget may send it: nobody overwrites a figure unseen.
  const budgetPayload = (value: PlanningDraft): Pick<UpdateProjectInput, 'plannedBudget'> => {
    if (!project.plannedBudgetAvailable) return {};
    const budget = budgetOf(value);
    return budget.valid ? { plannedBudget: budget.value } : {};
  };
  const budget = draft === null ? null : budgetOf(draft);
  const budgetValid = budget === null || budget.valid || !project.plannedBudgetAvailable;

  const datesInOrder =
    draft === null ||
    plannedDatesInOrder({
      plannedStartDate: orNull(draft.plannedStartDate),
      plannedDeliveryDate: orNull(draft.plannedDeliveryDate),
    });

  return (
    <section className="card" aria-labelledby="project-planning">
      <h2 id="project-planning">{t('projects.planning')}</h2>
      {draft === null ? (
        <>
          {projectDeliveryOverdue(project, localCalendarDay()) && (
            <p className="callout" role="alert">
              <strong>{t('projects.deliveryOverdue')}</strong>{' '}
              {t('projects.deliveryOverdueDetail', { date: project.plannedDeliveryDate ?? '' })}
            </p>
          )}
          <dl className="details">
            <dt>{t('projects.lead')}</dt>
            <dd>
              {project.lead === null ? (
                <span className="muted">{t('projects.unassigned')}</span>
              ) : (
                project.lead.fullName
              )}
            </dd>
            <dt>{t('projects.plannedStartDate')}</dt>
            <dd>
              {project.plannedStartDate ?? <span className="muted">{t('projects.noDate')}</span>}
            </dd>
            <dt>{t('projects.plannedDeliveryDate')}</dt>
            <dd>
              {project.plannedDeliveryDate ?? <span className="muted">{t('projects.noDate')}</span>}
            </dd>
            <dt>{t('projects.plannedBudget')}</dt>
            <dd>
              {!project.plannedBudgetAvailable ? (
                <span className="muted">{t('projects.budgetUnavailable')}</span>
              ) : project.plannedBudget === null ? (
                <span className="muted">{t('projects.noBudget')}</span>
              ) : (
                formatMoney(project.plannedBudget.amount, project.plannedBudget.currency)
              )}
            </dd>
          </dl>
          <p className="muted">{t('projects.budgetNote')}</p>
          {canEdit && (
            <Button variant="secondary" onClick={() => setDraft(draftOf(project))}>
              {t('projects.editPlanning')}
            </Button>
          )}
        </>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (datesInOrder && budgetValid) save.mutate(draft);
          }}
        >
          <SelectField
            label={t('projects.lead')}
            value={draft.leadId}
            options={leadOptions}
            onChange={(event) => setDraft({ ...draft, leadId: event.target.value })}
          />
          <TextField
            label={t('projects.plannedStartDate')}
            type="date"
            value={draft.plannedStartDate}
            onChange={(event) => setDraft({ ...draft, plannedStartDate: event.target.value })}
          />
          <TextField
            label={t('projects.plannedDeliveryDate')}
            type="date"
            value={draft.plannedDeliveryDate}
            error={datesInOrder ? undefined : t('projects.plannedDatesOrder')}
            onChange={(event) => setDraft({ ...draft, plannedDeliveryDate: event.target.value })}
          />
          {project.plannedBudgetAvailable && (
            <fieldset>
              <legend>{t('projects.plannedBudget')}</legend>
              <p className="muted">{t('projects.budgetNote')}</p>
              <TextField
                label={t('projects.plannedBudgetAmount')}
                inputMode="decimal"
                autoComplete="off"
                value={draft.budgetAmount}
                error={budget !== null && !budget.valid ? budget.message : undefined}
                onChange={(event) => setDraft({ ...draft, budgetAmount: event.target.value })}
              />
              <TextField
                label={t('projects.plannedBudgetCurrency')}
                autoComplete="off"
                maxLength={3}
                value={draft.budgetCurrency}
                onChange={(event) =>
                  setDraft({ ...draft, budgetCurrency: event.target.value.toUpperCase() })
                }
              />
            </fieldset>
          )}
          {error !== null && (
            <p role="alert" className="ui-field__error">
              {error}
            </p>
          )}
          <div className="row-actions">
            <Button type="submit" disabled={!datesInOrder || !budgetValid || save.isPending}>
              {t('projects.savePlanning')}
            </Button>
            <Button variant="secondary" onClick={() => setDraft(EMPTY_DRAFT)}>
              {t('projects.clearPlanning')}
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                setDraft(null);
                setError(null);
              }}
            >
              {t('projects.cancel')}
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}

/**
 * Done over every non-cancelled, non-deleted work item of the project, counted
 * by the API in one aggregate query. Without `work_items.read` nothing is
 * requested and no figure is shown. The key sits under `work-items`, so every
 * screen that changes an item already invalidates it.
 */
function ProgressSection({
  projectId,
  canRead,
  permissionsPending,
}: {
  projectId: string;
  canRead: boolean;
  permissionsPending: boolean;
}): React.JSX.Element {
  const progress = useQuery({
    queryKey: ['work-items', 'progress', projectId],
    queryFn: () => workItemsApi.progress(projectId),
    enabled: canRead,
  });

  return (
    <section className="card" aria-labelledby="project-progress">
      <h2 id="project-progress">{t('projects.progress')}</h2>
      {permissionsPending ? null : !canRead ? (
        <p className="muted">{t('projects.progressUnavailable')}</p>
      ) : (
        <DataState isPending={progress.isPending} error={progress.error}>
          {progress.data !== undefined &&
            (progress.data.percent === null ? (
              <p className="muted">{t('projects.progressEmpty')}</p>
            ) : (
              <>
                <p>
                  <strong>{progress.data.percent}%</strong>{' '}
                  {t('projects.progressCount', {
                    done: progress.data.done,
                    total: progress.data.total,
                    pending: progress.data.pending,
                  })}
                </p>
                <progress
                  aria-label={t('projects.progress')}
                  max={progress.data.total}
                  value={progress.data.done}
                />
              </>
            ))}
          <p className="muted">{t('projects.progressExplanation')}</p>
        </DataState>
      )}
    </section>
  );
}

/**
 * The project's milestones are its releases, the one dated, stated entity
 * per project (test run milestones are free labels without either). Read-only:
 * `GET /releases` with `releases.read`, nearest target day first; managing
 * them stays on the Releases screen, offered with `releases.manage`.
 */
function MilestonesSection({
  projectId,
  canRead,
  canManage,
  permissionsPending,
  onManage,
}: {
  projectId: string;
  canRead: boolean;
  canManage: boolean;
  permissionsPending: boolean;
  onManage: () => void;
}): React.JSX.Element {
  const milestones = useQuery({
    queryKey: ['releases', 'milestones', projectId],
    queryFn: () => releasesApi.milestones(projectId),
    enabled: canRead,
  });
  const rows = milestones.data?.data ?? [];
  const total = milestones.data?.meta.total ?? 0;

  return (
    <section className="card" aria-labelledby="project-milestones">
      <h2 id="project-milestones">{t('projects.milestones')}</h2>
      {permissionsPending ? null : !canRead ? (
        <p className="muted">{t('projects.milestonesUnavailable')}</p>
      ) : (
        <DataState
          isPending={milestones.isPending}
          error={milestones.error}
          isEmpty={rows.length === 0}
          emptyMessage={t('projects.noMilestones')}
        >
          <div className="table-scroll-x">
            <table className="table">
              <caption className="visually-hidden">{t('projects.milestones')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('projects.milestone')}</th>
                  <th scope="col">{t('projects.status')}</th>
                  <th scope="col">{t('projects.milestoneTargetDate')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((release) => (
                  <tr key={release.id}>
                    <td>
                      {release.name}
                      <p className="muted">{release.version}</p>
                    </td>
                    <td>
                      <Badge tone={toneFor(release.status)}>{humanize(release.status)}</Badge>
                    </td>
                    <td>
                      {release.targetDate ?? <span className="muted">{t('projects.noDate')}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {total > rows.length && (
            <p className="muted">{t('projects.milestonesShown', { shown: rows.length, total })}</p>
          )}
        </DataState>
      )}
      <p className="muted">{t('projects.milestonesExplanation')}</p>
      {canManage && (
        <Button variant="secondary" onClick={onManage}>
          {t('projects.manageReleases')}
        </Button>
      )}
    </section>
  );
}
