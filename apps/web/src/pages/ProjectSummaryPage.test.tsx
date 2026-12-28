import type { Permission, ProjectMemberView, ProjectView, ReleaseView } from '@qa-flow-hub/shared';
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
const milestones = vi.fn();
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
  plannedBudgetAvailable: false,
  plannedBudget: null,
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
  releasesApi: {
    milestones: (...args: unknown[]) => milestones(...args) as unknown,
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
      <Route path="/releases" element={<p>releases screen</p>} />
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

function release(overrides: Partial<ReleaseView>): ReleaseView {
  return {
    id: 'rel_x',
    projectId: 'proj_1',
    name: 'Release',
    version: '1.0.0',
    tag: null,
    description: null,
    status: 'planned',
    startDate: null,
    targetDate: null,
    releasedAt: null,
    archivedAt: null,
    createdById: null,
    createdAt: '2026-01-01T10:00:00.000Z',
    updatedAt: '2026-01-01T10:00:00.000Z',
    runCount: 0,
    ...overrides,
  };
}

const page = (data: ReleaseView[], total = data.length) => ({
  data,
  meta: { page: 1, pageSize: 20, total },
});

beforeEach(() => {
  get.mockResolvedValue(project);
  progress.mockResolvedValue(counts(0, 0));
  milestones.mockResolvedValue(page([]));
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

  describe('planned budget', () => {
    const planning = () => screen.findByRole('region', { name: 'Planning' });
    const manager = (plannedBudget: ProjectView['plannedBudget']) => {
      state.granted = ['members.read', 'project.manage'];
      get.mockResolvedValue({ ...project, plannedBudgetAvailable: true, plannedBudget });
    };

    it('shows the exact amount in the local currency format, with the planning note', async () => {
      manager({ amount: '12345.50', currency: 'EUR' });
      renderSummary();

      expect(await within(await planning()).findByText('€12,345.50')).toBeInTheDocument();
      expect(
        within(await planning()).getByText(
          'A planning figure only: not actual spending, billing, subscription costs or charges.',
        ),
      ).toBeInTheDocument();
    });

    it('shows a zero budget as zero, not as no budget', async () => {
      manager({ amount: '0.00', currency: 'EUR' });
      renderSummary();

      expect(await within(await planning()).findByText('€0.00')).toBeInTheDocument();
      expect(within(await planning()).queryByText('No budget')).not.toBeInTheDocument();
    });

    it('shows No budget when none was planned', async () => {
      manager(null);
      renderSummary();
      expect(await within(await planning()).findByText('No budget')).toBeInTheDocument();
    });

    it('shows Not available without project.manage, never a figure', async () => {
      state.granted = ['members.read'];
      renderSummary();

      expect(
        await within(await planning()).findByText(
          'Not available: only who can manage this project sees its budget.',
        ),
      ).toBeInTheDocument();
      expect(within(await planning()).queryByText('No budget')).not.toBeInTheDocument();
      expect(within(await planning()).queryByText(/€|0\.00/)).not.toBeInTheDocument();
    });

    it('saves an exact amount with its currency, accepting a decimal comma', async () => {
      manager(null);
      update.mockResolvedValue({
        ...project,
        plannedBudgetAvailable: true,
        plannedBudget: { amount: '1500.50', currency: 'EUR' },
      });
      const user = userEvent.setup();
      renderSummary();

      await user.click(await screen.findByRole('button', { name: 'Edit planning' }));
      await user.type(screen.getByLabelText('Amount'), '1500,50');
      await user.type(screen.getByLabelText('Currency (ISO 4217, e.g. EUR)'), 'eur');
      await user.click(screen.getByRole('button', { name: 'Save planning' }));

      expect(update).toHaveBeenCalledWith('proj_1', {
        leadId: null,
        plannedStartDate: null,
        plannedDeliveryDate: null,
        plannedBudget: { amount: '1500.50', currency: 'EUR' },
      });
      expect(await within(await planning()).findByText('€1,500.50')).toBeInTheDocument();
    });

    it('refuses an incomplete or invalid budget before sending it', async () => {
      manager(null);
      const user = userEvent.setup();
      renderSummary();

      await user.click(await screen.findByRole('button', { name: 'Edit planning' }));
      await user.type(screen.getByLabelText('Amount'), '10');
      expect(
        screen.getByText('Enter both the amount and the currency, or leave both empty.'),
      ).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Save planning' })).toBeDisabled();

      const invalid = async (amount: string, currency: string) => {
        await user.clear(screen.getByLabelText('Amount'));
        await user.clear(screen.getByLabelText('Currency (ISO 4217, e.g. EUR)'));
        await user.type(screen.getByLabelText('Amount'), amount);
        await user.type(screen.getByLabelText('Currency (ISO 4217, e.g. EUR)'), currency);
        expect(screen.getByLabelText('Amount')).toHaveAttribute('aria-invalid', 'true');
        expect(screen.getByRole('button', { name: 'Save planning' })).toBeDisabled();
      };
      await invalid('-5', 'EUR');
      await invalid('1.234', 'EUR');
      await invalid('1000000000000', 'EUR');
      await invalid('10', 'ZZZ');
      await invalid('1.5', 'JPY');
      expect(update).not.toHaveBeenCalled();
    });

    it('clears both the amount and the currency', async () => {
      manager({ amount: '0.00', currency: 'EUR' });
      update.mockResolvedValue({ ...project, plannedBudgetAvailable: true, plannedBudget: null });
      const user = userEvent.setup();
      renderSummary();

      await user.click(await screen.findByRole('button', { name: 'Edit planning' }));
      expect(screen.getByLabelText('Amount')).toHaveValue('0.00');
      await user.click(screen.getByRole('button', { name: 'Clear fields' }));
      await user.click(screen.getByRole('button', { name: 'Save planning' }));

      expect(update).toHaveBeenCalledWith(
        'proj_1',
        expect.objectContaining({ plannedBudget: null }),
      );
      expect(await within(await planning()).findByText('No budget')).toBeInTheDocument();
    });

    it('does not send a budget the viewer cannot see', async () => {
      state.granted = ['members.read', 'project.manage'];
      update.mockResolvedValue(project);
      const user = userEvent.setup();
      renderSummary();

      await user.click(await screen.findByRole('button', { name: 'Edit planning' }));
      expect(screen.queryByLabelText('Amount')).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Save planning' }));
      expect(update).toHaveBeenCalledWith('proj_1', {
        leadId: null,
        plannedStartDate: null,
        plannedDeliveryDate: null,
      });
    });

    it('is translated into Spanish with the Spanish number format', async () => {
      localStorage.setItem(LOCALE_STORAGE_KEY, 'es');
      manager({ amount: '12345.50', currency: 'EUR' });
      renderSummary();

      const section = await screen.findByRole('region', { name: 'Planificación' });
      expect(await within(section).findByText('12.345,50 €')).toBeInTheDocument();
      expect(within(section).getByText('Presupuesto previsto')).toBeInTheDocument();
      expect(
        within(section).getByText(
          'Es solo una cifra de planificación: no son gastos reales, facturación, costes de suscripción ni cobros.',
        ),
      ).toBeInTheDocument();
    });

    it('says Sin presupuesto and No disponible in Spanish', async () => {
      localStorage.setItem(LOCALE_STORAGE_KEY, 'es');
      state.granted = ['members.read'];
      renderSummary();
      const section = await screen.findByRole('region', { name: 'Planificación' });
      expect(
        await within(section).findByText(
          'No disponible: solo quien puede gestionar este proyecto ve su presupuesto.',
        ),
      ).toBeInTheDocument();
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

  describe('milestones', () => {
    const section = () => screen.getByRole('region', { name: 'Milestones' });

    beforeEach(() => {
      state.granted = ['releases.read'];
    });

    it('lists the releases of the project in the order the API sorts them', async () => {
      milestones.mockResolvedValue(
        page([
          release({
            id: 'r1',
            name: 'Spring',
            version: '2.0.0',
            status: 'in_progress',
            targetDate: '2026-04-01',
          }),
          release({
            id: 'r2',
            name: 'Summer',
            version: '2.1.0',
            status: 'planned',
            targetDate: '2026-06-30',
          }),
          release({ id: 'r3', name: 'Someday', version: '3.0.0', status: 'planned' }),
        ]),
      );
      renderSummary();

      const table = await within(
        await screen.findByRole('region', { name: 'Milestones' }),
      ).findByRole('table');
      expect(milestones).toHaveBeenCalledWith('proj_1');
      const rows = within(table).getAllByRole('row').slice(1);
      expect(rows.map((row) => within(row).getAllByRole('cell')[0]?.textContent)).toEqual([
        'Spring2.0.0',
        'Summer2.1.0',
        'Someday3.0.0',
      ]);
      expect(within(rows[0]!).getByText('2026-04-01')).toBeInTheDocument();
      expect(within(rows[0]!).getByText('in progress')).toBeInTheDocument();
      expect(within(rows[2]!).getByText('No date')).toBeInTheDocument();
      expect(within(section()).queryByText(/Showing the/)).not.toBeInTheDocument();
    });

    it('says how many are shown when the project has more', async () => {
      milestones.mockResolvedValue(page([release({ id: 'r1', name: 'Spring' })], 21));
      renderSummary();

      expect(await screen.findByText('Showing the 1 nearest of 21.')).toBeInTheDocument();
    });

    it('says there are no milestones when the project has none', async () => {
      renderSummary();

      expect(
        await within(await screen.findByRole('region', { name: 'Milestones' })).findByText(
          'No milestones',
        ),
      ).toBeInTheDocument();
      expect(within(section()).queryByText(/Not available/)).not.toBeInTheDocument();
    });

    it('shows not available without releases.read and asks for nothing', async () => {
      state.granted = [];
      renderSummary();

      await screen.findByRole('heading', { name: 'Milestones' });
      expect(
        within(section()).getByText(
          'Not available: your role in this project cannot see its releases.',
        ),
      ).toBeInTheDocument();
      expect(within(section()).queryByText('No milestones')).not.toBeInTheDocument();
      expect(milestones).not.toHaveBeenCalled();
    });

    it('shows the API error instead of an empty list', async () => {
      milestones.mockRejectedValue(new ApiError(500, 'INTERNAL', 'Releases are down'));
      renderSummary();

      expect(await screen.findByText('Releases are down')).toBeInTheDocument();
      expect(within(section()).queryByText('No milestones')).not.toBeInTheDocument();
    });

    it('opens the existing Releases screen only with releases.manage', async () => {
      renderSummary();
      await screen.findByText('No milestones');
      expect(screen.queryByRole('button', { name: 'Manage releases' })).not.toBeInTheDocument();
    });

    it('opens the existing Releases screen on this project', async () => {
      state.granted = ['releases.read', 'releases.manage'];
      const user = userEvent.setup();
      renderSummary();

      await user.click(await screen.findByRole('button', { name: 'Manage releases' }));
      expect(selectProject).toHaveBeenCalledWith('proj_1');
      expect(await screen.findByText('releases screen')).toBeInTheDocument();
    });

    it('is translated into Spanish', async () => {
      localStorage.setItem(LOCALE_STORAGE_KEY, 'es');
      state.granted = ['releases.read', 'releases.manage'];
      milestones.mockResolvedValue(page([release({ id: 'r3', name: 'Someday' })]));
      renderSummary();

      const hitos = await screen.findByRole('region', { name: 'Hitos' });
      expect(await within(hitos).findByText('Sin fecha')).toBeInTheDocument();
      expect(within(hitos).getByText('Fecha prevista')).toBeInTheDocument();
      expect(within(hitos).getByRole('button', { name: 'Gestionar releases' })).toBeInTheDocument();
    });

    it('is translated into Spanish when empty and when not available', async () => {
      localStorage.setItem(LOCALE_STORAGE_KEY, 'es');
      const view = renderSummary();
      expect(await screen.findByText('Sin hitos')).toBeInTheDocument();
      view.unmount();

      state.granted = [];
      renderSummary();
      expect(
        await screen.findByText(
          'No disponible: tu rol en este proyecto no permite ver sus releases.',
        ),
      ).toBeInTheDocument();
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
