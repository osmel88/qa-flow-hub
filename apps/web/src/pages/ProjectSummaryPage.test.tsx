import type { Permission, ProjectMemberView, ProjectView } from '@qa-flow-hub/shared';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/http-client';
import { LOCALE_STORAGE_KEY } from '../i18n/locales';
import { renderScreen } from '../test/render';
import { ProjectSummaryPage, participants } from './ProjectSummaryPage';

const get = vi.fn();
const members = vi.fn();
const selectProject = vi.fn();
const state: { granted: Permission[] } = { granted: [] };

const project: ProjectView = {
  id: 'proj_1',
  key: 'WEB',
  name: 'Web shop',
  description: 'Storefront',
  status: 'active',
  archivedAt: null,
  createdAt: '2026-01-01T10:00:00.000Z',
  updatedAt: '2026-01-01T10:00:00.000Z',
  createdBy: { id: 'user_ana', fullName: 'Ana Owner' },
};

function member(overrides: Partial<ProjectMemberView>): ProjectMemberView {
  return {
    userId: 'user_x',
    email: 'x@example.test',
    fullName: 'X',
    avatarUrl: null,
    organizationRole: 'tester',
    projectRole: null,
    hasAccess: true,
    effectiveRole: 'tester',
    grantedAt: null,
    ...overrides,
  };
}

const team = [
  member({ userId: 'u_zoe', fullName: 'Zoe Tester', email: 'zoe@example.test' }),
  member({
    userId: 'u_bob',
    fullName: 'Bob Dev',
    email: 'bob@example.test',
    organizationRole: 'viewer',
    projectRole: 'qa_lead',
    effectiveRole: 'qa_lead',
  }),
  member({
    userId: 'u_out',
    fullName: 'Outsider',
    email: 'out@example.test',
    hasAccess: false,
    effectiveRole: null,
  }),
];

vi.mock('../api/endpoints', () => ({
  projectsApi: {
    get: (...args: unknown[]) => get(...args) as unknown,
    members: (...args: unknown[]) => members(...args) as unknown,
  },
}));

vi.mock('../project/project-context', () => ({
  useProject: () => ({ selectProject, projects: [], activeProjectId: null }),
}));

vi.mock('../components/use-project-permissions', () => ({
  useProjectPermissions: () => ({
    can: (permission: Permission) => state.granted.includes(permission),
    isPending: false,
  }),
}));

function renderSummary() {
  return renderScreen(
    <Routes>
      <Route path="/projects/:projectId" element={<ProjectSummaryPage />} />
      <Route path="/project-access" element={<p>access screen</p>} />
      <Route path="/work-items" element={<p>work items screen</p>} />
    </Routes>,
    '/projects/proj_1',
  );
}

beforeEach(() => {
  get.mockResolvedValue(project);
  members.mockResolvedValue({ data: team, meta: { page: 1, pageSize: 100, total: 3 } });
  state.granted = ['members.read', 'work_items.write'];
});

afterEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

describe('participants', () => {
  it('keeps only members with access, by name', () => {
    expect(participants(team).map((entry) => entry.userId)).toEqual(['u_bob', 'u_zoe']);
  });
});

describe('ProjectSummaryPage', () => {
  it('shows the project facts and the team with effective project roles', async () => {
    renderSummary();

    expect(await screen.findByRole('heading', { name: 'Web shop' })).toBeInTheDocument();
    expect(get).toHaveBeenCalledWith('proj_1');
    expect(screen.getByText('WEB')).toBeInTheDocument();
    expect(screen.getByText('Storefront')).toBeInTheDocument();
    expect(screen.getByText('active')).toBeInTheDocument();
    expect(screen.getByText('Ana Owner')).toBeInTheDocument();

    const table = await screen.findByRole('table', { name: 'Team' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((row) => row.textContent)).toEqual([
      'Bob Devbob@example.testqa lead',
      'Zoe Testerzoe@example.testtester',
    ]);
    expect(within(table).queryByText('Outsider')).not.toBeInTheDocument();
    expect(members).toHaveBeenCalledWith('proj_1');
  });

  it('says the creator is not recorded and that there is no description', async () => {
    get.mockResolvedValue({ ...project, description: null, createdBy: null });
    renderSummary();

    expect(await screen.findByText('Not recorded')).toBeInTheDocument();
    expect(screen.getByText('No description')).toBeInTheDocument();
  });

  it('opens the existing access and work item screens on this project', async () => {
    const user = userEvent.setup();
    renderSummary();

    await user.click(await screen.findByRole('button', { name: 'Project access' }));
    expect(selectProject).toHaveBeenCalledWith('proj_1');
    expect(await screen.findByText('access screen')).toBeInTheDocument();
  });

  it('opens Work items to assign tasks', async () => {
    const user = userEvent.setup();
    renderSummary();

    await user.click(await screen.findByRole('button', { name: 'Assign tasks' }));
    expect(selectProject).toHaveBeenCalledWith('proj_1');
    expect(await screen.findByText('work items screen')).toBeInTheDocument();
  });

  it('neither lists the team nor offers the shortcuts without the permissions', async () => {
    state.granted = [];
    renderSummary();

    expect(await screen.findByRole('heading', { name: 'Web shop' })).toBeInTheDocument();
    expect(
      screen.getByText('Your role in this project cannot see its members.'),
    ).toBeInTheDocument();
    expect(members).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Project access' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Assign tasks' })).not.toBeInTheDocument();
  });

  it('offers task assignment only to who may edit work items', async () => {
    state.granted = ['members.read'];
    renderSummary();

    expect(await screen.findByRole('button', { name: 'Project access' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Assign tasks' })).not.toBeInTheDocument();
  });

  it('shows the API error for a project that is hidden or does not exist', async () => {
    get.mockRejectedValue(new ApiError(404, 'NOT_FOUND', 'Project not found'));
    renderSummary();

    expect(await screen.findByText('Project not found')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('is translated into Spanish', async () => {
    localStorage.setItem(LOCALE_STORAGE_KEY, 'es');
    get.mockResolvedValue({ ...project, createdBy: null });
    renderSummary();

    expect(await screen.findByText('No registrado')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Resumen' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Equipo' })).toBeInTheDocument();
    expect(
      await screen.findByRole('columnheader', { name: 'Rol efectivo en el proyecto' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Acceso a proyectos' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Asignar tareas' })).toBeInTheDocument();
  });
});
