import type { Permission, ProjectMemberView, ProjectView } from '@qa-flow-hub/shared';
import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/http-client';
import { LOCALE_STORAGE_KEY } from '../i18n/locales';
import { renderScreen } from '../test/render';
import { ProjectSummaryPage, localCalendarDay, participants } from './ProjectSummaryPage';

const get = vi.fn();
const members = vi.fn();
const update = vi.fn();
const progress = vi.fn();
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
  lead: null,
  plannedStartDate: null,
  plannedDeliveryDate: null,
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
    update: (...args: unknown[]) => update(...args) as unknown,
  },
  workItemsApi: {
    progress: (...args: unknown[]) => progress(...args) as unknown,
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

const counts = (done: number, pending: number) => ({
  projectId: 'proj_1',
  done,
  pending,
  total: done + pending,
  percent: done + pending === 0 ? null : Math.floor((done * 100) / (done + pending)),
});

beforeEach(() => {
  get.mockResolvedValue(project);
  progress.mockResolvedValue(counts(0, 0));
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

  describe('planning', () => {
    const planning = () => screen.getByRole('region', { name: 'Planning' });

    it('says the lead is unassigned and the dates are not set on older projects', async () => {
      renderSummary();

      await screen.findByRole('heading', { name: 'Planning' });
      expect(within(planning()).getByText('Unassigned')).toBeInTheDocument();
      expect(within(planning()).getAllByText('No date')).toHaveLength(2);
    });

    it('shows the lead and the planned days exactly as stored', async () => {
      get.mockResolvedValue({
        ...project,
        lead: { id: 'u_bob', fullName: 'Bob Dev' },
        plannedStartDate: '2026-03-01',
        plannedDeliveryDate: '2026-03-31',
      });
      renderSummary();

      await screen.findByRole('heading', { name: 'Planning' });
      expect(within(planning()).getByText('Bob Dev')).toBeInTheDocument();
      expect(within(planning()).getByText('2026-03-01')).toBeInTheDocument();
      expect(within(planning()).getByText('2026-03-31')).toBeInTheDocument();
      expect(within(planning()).queryByText('Ana Owner')).not.toBeInTheDocument();
    });

    it('edits the planning with a lead chosen among members with access', async () => {
      state.granted = ['members.read', 'project.manage'];
      const saved = {
        ...project,
        lead: { id: 'u_bob', fullName: 'Bob Dev' },
        plannedStartDate: '2026-03-01',
        plannedDeliveryDate: '2026-03-31',
      };
      update.mockResolvedValue(saved);
      const user = userEvent.setup();
      renderSummary();

      await user.click(await screen.findByRole('button', { name: 'Edit planning' }));
      const lead = screen.getByLabelText('Project lead');
      await screen.findByRole('option', { name: 'Bob Dev' });
      expect(
        within(lead)
          .getAllByRole('option')
          .map((option) => option.textContent),
      ).toEqual(['Unassigned', 'Bob Dev', 'Zoe Tester']);
      await user.selectOptions(lead, 'u_bob');
      fireEvent.change(screen.getByLabelText('Planned start'), { target: { value: '2026-03-01' } });
      fireEvent.change(screen.getByLabelText('Planned delivery'), {
        target: { value: '2026-03-31' },
      });
      await user.click(screen.getByRole('button', { name: 'Save planning' }));

      expect(update).toHaveBeenCalledWith('proj_1', {
        leadId: 'u_bob',
        plannedStartDate: '2026-03-01',
        plannedDeliveryDate: '2026-03-31',
      });
      expect(await within(planning()).findByText('2026-03-31')).toBeInTheDocument();
      expect(within(planning()).getByText('Bob Dev')).toBeInTheDocument();
    });

    it('refuses a delivery before the start', async () => {
      state.granted = ['members.read', 'project.manage'];
      const user = userEvent.setup();
      renderSummary();

      await user.click(await screen.findByRole('button', { name: 'Edit planning' }));
      fireEvent.change(screen.getByLabelText('Planned start'), { target: { value: '2026-03-02' } });
      fireEvent.change(screen.getByLabelText('Planned delivery'), {
        target: { value: '2026-03-01' },
      });

      expect(
        screen.getByText('The planned delivery cannot be before the planned start.'),
      ).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Save planning' })).toBeDisabled();
      expect(update).not.toHaveBeenCalled();
    });

    it('clears the lead and both dates', async () => {
      state.granted = ['members.read', 'project.manage'];
      get.mockResolvedValue({
        ...project,
        lead: { id: 'u_bob', fullName: 'Bob Dev' },
        plannedStartDate: '2026-03-01',
        plannedDeliveryDate: '2026-03-31',
      });
      update.mockResolvedValue(project);
      const user = userEvent.setup();
      renderSummary();

      await user.click(await screen.findByRole('button', { name: 'Edit planning' }));
      await user.click(screen.getByRole('button', { name: 'Clear fields' }));
      await user.click(screen.getByRole('button', { name: 'Save planning' }));

      expect(update).toHaveBeenCalledWith('proj_1', {
        leadId: null,
        plannedStartDate: null,
        plannedDeliveryDate: null,
      });
      expect(await within(planning()).findByText('Unassigned')).toBeInTheDocument();
    });

    it('shows the API error when the save is refused', async () => {
      state.granted = ['members.read', 'project.manage'];
      update.mockRejectedValue(
        new ApiError(400, 'VALIDATION_ERROR', 'The lead has no access to this project'),
      );
      const user = userEvent.setup();
      renderSummary();

      await user.click(await screen.findByRole('button', { name: 'Edit planning' }));
      await user.click(screen.getByRole('button', { name: 'Save planning' }));

      expect(await screen.findByRole('alert')).toBeInTheDocument();
    });

    it('offers editing only with project.manage and on an active project', async () => {
      renderSummary();
      await screen.findByRole('heading', { name: 'Planning' });
      expect(screen.queryByRole('button', { name: 'Edit planning' })).not.toBeInTheDocument();
    });

    it('does not offer editing an archived project', async () => {
      state.granted = ['members.read', 'project.manage'];
      get.mockResolvedValue({ ...project, status: 'archived', archivedAt: '2026-02-01T00:00:00Z' });
      renderSummary();
      await screen.findByRole('heading', { name: 'Planning' });
      expect(screen.queryByRole('button', { name: 'Edit planning' })).not.toBeInTheDocument();
    });

    it('is translated into Spanish', async () => {
      localStorage.setItem(LOCALE_STORAGE_KEY, 'es');
      state.granted = ['members.read', 'project.manage'];
      renderSummary();

      expect(await screen.findByRole('heading', { name: 'Planificación' })).toBeInTheDocument();
      const section = screen.getByRole('region', { name: 'Planificación' });
      expect(within(section).getByText('Sin asignar')).toBeInTheDocument();
      expect(within(section).getAllByText('Sin fecha')).toHaveLength(2);
      expect(within(section).getByText('Responsable del proyecto')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Editar planificación' })).toBeInTheDocument();
    });
  });

  describe('delivery overdue', () => {
    // Only the clock is faked: 15 March 2026, 00:30 local time.
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(2026, 2, 15, 0, 30));
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    const withDelivery = (
      plannedDeliveryDate: string | null,
      status: ProjectView['status'] = 'active',
    ) =>
      get.mockResolvedValue({
        ...project,
        status,
        archivedAt: status === 'archived' ? '2026-03-10T00:00:00Z' : null,
        plannedDeliveryDate,
      });

    it('reads the viewer calendar day, not the UTC one', () => {
      expect(localCalendarDay(new Date(2026, 2, 15, 0, 30))).toBe('2026-03-15');
      expect(localCalendarDay(new Date(2026, 0, 1, 23, 59))).toBe('2026-01-01');
    });

    it('warns when an active project is past its planned delivery', async () => {
      withDelivery('2026-03-14');
      renderSummary();

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(
        'Delivery overdue. The planned delivery (2026-03-14) has passed and the project is still active.',
      );
      expect(within(screen.getByRole('region', { name: 'Planning' })).getByRole('alert')).toBe(
        alert,
      );
    });

    it.each([
      ['without a delivery day', null],
      ['on the delivery day', '2026-03-15'],
      ['before the delivery day', '2026-04-01'],
    ])('does not warn %s', async (_case, date) => {
      withDelivery(date);
      renderSummary();

      await screen.findByRole('heading', { name: 'Planning' });
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('does not warn on an archived project', async () => {
      withDelivery('2026-03-01', 'archived');
      renderSummary();

      await screen.findByRole('heading', { name: 'Planning' });
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('goes away once the delivery is moved to a later day', async () => {
      state.granted = ['members.read', 'project.manage'];
      withDelivery('2026-03-14');
      update.mockResolvedValue({ ...project, plannedDeliveryDate: '2026-03-20' });
      const user = userEvent.setup();
      renderSummary();

      await screen.findByRole('alert');
      await user.click(screen.getByRole('button', { name: 'Edit planning' }));
      fireEvent.change(screen.getByLabelText('Planned delivery'), {
        target: { value: '2026-03-20' },
      });
      await user.click(screen.getByRole('button', { name: 'Save planning' }));

      expect(await screen.findByText('2026-03-20')).toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('shows the same warning to a member who can only read the project', async () => {
      state.granted = [];
      withDelivery('2026-03-14');
      renderSummary();

      expect(await screen.findByRole('alert')).toHaveTextContent('Delivery overdue.');
      expect(screen.queryByRole('button', { name: 'Edit planning' })).not.toBeInTheDocument();
    });

    it('is translated into Spanish', async () => {
      localStorage.setItem(LOCALE_STORAGE_KEY, 'es');
      withDelivery('2026-03-14');
      renderSummary();

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Entrega vencida. La entrega planificada (2026-03-14) ya pasó y el proyecto sigue activo.',
      );
    });
  });

  describe('progress', () => {
    const section = () => screen.getByRole('region', { name: 'Progress' });

    beforeEach(() => {
      state.granted = ['work_items.read'];
    });

    it('says there are no work items instead of a 100%', async () => {
      renderSummary();

      expect(await screen.findByText('No work items')).toBeInTheDocument();
      expect(progress).toHaveBeenCalledWith('proj_1');
      expect(within(section()).queryByText(/%/)).not.toBeInTheDocument();
      expect(within(section()).queryByRole('progressbar')).not.toBeInTheDocument();
    });

    it.each([
      [0, 4, '0%', '0 of 4 work items done (4 pending)'],
      [3, 1, '75%', '3 of 4 work items done (1 pending)'],
      [4, 0, '100%', '4 of 4 work items done (0 pending)'],
    ])('shows %i done and %i pending as a figure and a bar', async (done, pending, pct, text) => {
      progress.mockResolvedValue(counts(done, pending));
      renderSummary();

      expect(await screen.findByText(pct)).toBeInTheDocument();
      expect(within(section()).getByText(text)).toBeInTheDocument();
      const bar = within(section()).getByRole('progressbar', { name: 'Progress' });
      expect(bar).toHaveAttribute('max', String(done + pending));
      expect(bar).toHaveAttribute('value', String(done));
      expect(within(section()).getByText(/except cancelled and deleted/)).toBeInTheDocument();
    });

    it('shows not available without work_items.read and asks for nothing', async () => {
      state.granted = ['members.read'];
      renderSummary();

      await screen.findByRole('heading', { name: 'Progress' });
      expect(
        within(section()).getByText(
          'Not available: your role in this project cannot see its work items.',
        ),
      ).toBeInTheDocument();
      expect(progress).not.toHaveBeenCalled();
      expect(within(section()).queryByText(/\d/)).not.toBeInTheDocument();
      expect(within(section()).queryByRole('progressbar')).not.toBeInTheDocument();
    });

    it('shows the API error instead of a figure', async () => {
      progress.mockRejectedValue(new ApiError(500, 'INTERNAL', 'Something went wrong'));
      renderSummary();

      expect(
        await within(await screen.findByRole('region', { name: 'Progress' })).findByText(
          'Something went wrong',
        ),
      ).toBeInTheDocument();
      expect(within(section()).queryByRole('progressbar')).not.toBeInTheDocument();
    });

    it('is translated into Spanish', async () => {
      localStorage.setItem(LOCALE_STORAGE_KEY, 'es');
      renderSummary();
      expect(await screen.findByText('Sin elementos')).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Progreso' })).toBeInTheDocument();
    });

    it('is translated into Spanish when not available', async () => {
      localStorage.setItem(LOCALE_STORAGE_KEY, 'es');
      state.granted = [];
      renderSummary();
      expect(
        await screen.findByText(
          'No disponible: tu rol en este proyecto no permite ver sus elementos de trabajo.',
        ),
      ).toBeInTheDocument();
    });
  });
});
