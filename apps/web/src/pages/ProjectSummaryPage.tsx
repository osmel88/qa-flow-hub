import type { ProjectMemberView } from '@qa-flow-hub/shared';
import { Badge, Button, DataState } from '@qa-flow-hub/ui';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { projectsApi } from '../api/endpoints';
import { PageHeader } from '../components/PageHeader';
import { humanize, toneFor } from '../components/status';
import { useProjectPermissions } from '../components/use-project-permissions';
import { formatDateTime } from '../i18n/format';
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
