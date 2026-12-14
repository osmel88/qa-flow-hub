import type { NotificationView, OrganizationRoleName } from '@qa-flow-hub/shared';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOCALE_STORAGE_KEY } from '../i18n/locales';

const selectProject = vi.fn();
vi.mock('../project/project-context', () => ({
  useProject: () => ({
    projects: [{ id: 'proj_1', key: 'WEB', name: 'Website' }],
    activeProjectId: 'proj_1',
    selectProject: (id: string) => selectProject(id),
  }),
}));

/**
 * Owners and admins can force a failed delivery from the organization ledger;
 * everyone else only reads their own rows and never sees the action.
 */
const failed: NotificationView = {
  id: 'ntf_1',
  type: 'defect_assignment',
  category: 'defect_assignments',
  channel: 'email',
  subject: 'Defect assigned: Checkout is broken',
  recipientUserId: 'u_2',
  recipientEmail: 'tester@example.test',
  status: 'failed',
  provider: 'mock',
  attempts: 1,
  attemptedAt: '2026-10-04T10:00:00.000Z',
  deliveredAt: null,
  nextAttemptAt: '2026-10-04T10:01:00.000Z',
  failureReason: 'provider_unavailable',
  skipReason: null,
  createdAt: '2026-10-04T10:00:00.000Z',
  metadata: {},
  readAt: null,
  projectId: null,
  link: null,
};

const gapAlert: NotificationView = {
  ...failed,
  id: 'ntf_gap',
  type: 'coverage_gap_critical_opened',
  category: 'quality_alerts',
  subject: '[Website] Critical coverage gap: REQ-1 — Login',
  status: 'sent',
  failureReason: null,
  nextAttemptAt: null,
  metadata: {
    projectId: 'proj_1',
    gapType: 'critical_risk_uncovered',
    gapEntityKey: 'REQ-1',
    gapEntityTitle: 'Login',
    occurrence: 'opened',
  },
  projectId: 'proj_1',
  link: '/coverage-gaps?severity=critical&type=critical_risk_uncovered',
};

const readinessAlert: NotificationView = {
  ...gapAlert,
  id: 'ntf_ready',
  type: 'release_readiness_degraded',
  subject: '[Website] Release R1 readiness: GO → NO-GO',
  metadata: {
    projectId: 'proj_1',
    releaseId: 'rel_1',
    releaseName: 'R1 (1.0)',
    fromDecision: 'go',
    toDecision: 'no_go',
    blockers: '2',
    warnings: '1',
  },
  readAt: '2026-10-04T11:00:00.000Z',
  link: '/releases/rel_1',
};

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function stubApi(rows: NotificationView[] = [failed]): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/read') && init?.method === 'PATCH') {
      const id = url.split('/notifications/')[1]?.split('/')[0];
      const read = (JSON.parse(init.body as string) as { read: boolean }).read;
      const row = rows.find((candidate) => candidate.id === id) ?? failed;
      return json({ ...row, readAt: read ? '2026-10-05T00:00:00.000Z' : null });
    }
    if (url.includes('/retry') && init?.method === 'POST') {
      return json({ ...failed, status: 'sent', attempts: 2, nextAttemptAt: null });
    }
    if (url.includes('/notifications/provider')) {
      return json({ provider: 'mock', mode: 'mock', inspectable: false, fromAddress: 'qa@x' });
    }
    if (url.includes('/notifications')) {
      return json({
        data: rows,
        meta: { page: 1, pageSize: 50, total: rows.length, totalPages: 1 },
      });
    }
    return json({});
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function renderAs(role: OrganizationRoleName): Promise<void> {
  vi.doMock('../auth/auth-context', () => ({
    useAuth: () => ({
      user: { id: 'u_1', email: 'me@example.test', fullName: 'Me', avatarUrl: null },
      activeOrganization: { id: 'org_1', name: 'Acme', slug: 'acme', role },
    }),
  }));
  const { NotificationsPage } = await import('./NotificationsPage');
  // Same module graph as the page, so the provider and `t` share one locale.
  const { renderScreen } = await import('../test/render');
  renderScreen(<NotificationsPage />);
}

afterEach(() => {
  localStorage.clear();
  selectProject.mockReset();
  vi.unstubAllGlobals();
  vi.resetModules();
  vi.doUnmock('../auth/auth-context');
});

describe('NotificationsPage', () => {
  it('shows when a failed row is retried next', async () => {
    stubApi();
    await renderAs('tester');
    expect(await screen.findByText(/provider unavailable — retry/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Retry/ })).not.toBeInTheDocument();
  });

  it('lets an owner retry a failed row from the organization ledger', async () => {
    const fetchMock = stubApi();
    await renderAs('organization_owner');
    await screen.findByText(failed.subject);
    expect(
      screen.queryByRole('button', { name: `Retry ${failed.subject}` }),
    ).not.toBeInTheDocument();

    await userEvent.selectOptions(screen.getByLabelText('Scope'), 'organization');
    await userEvent.click(await screen.findByRole('button', { name: `Retry ${failed.subject}` }));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) =>
            String(url).endsWith('/notifications/ntf_1/retry') && init?.method === 'POST',
        ),
      ).toBe(true);
    });
  });

  it('shows quality alerts with title, description, project, read state and link', async () => {
    stubApi([gapAlert, readinessAlert]);
    await renderAs('tester');
    expect(await screen.findByText(/^REQ-1 — Login: .+ \(new\)\.$/)).toBeInTheDocument();
    expect(screen.getAllByText('Critical coverage gap').length).toBeGreaterThan(1);
    expect(screen.getByText('R1 (1.0): GO → NO-GO (2 blockers, 1 warnings).')).toBeInTheDocument();
    expect(screen.getAllByText('Website')).toHaveLength(2);
    expect(screen.getByText('Unread')).toBeInTheDocument();
    expect(screen.getByText('Read')).toBeInTheDocument();
  });

  it('marks a notification read and unread', async () => {
    const fetchMock = stubApi([gapAlert, readinessAlert]);
    await renderAs('tester');
    await userEvent.click(
      await screen.findByRole('button', { name: 'Mark “Critical coverage gap” as read' }),
    );
    await userEvent.click(
      screen.getByRole('button', { name: 'Mark “Release readiness degraded” as unread' }),
    );
    await waitFor(() => {
      const bodies = fetchMock.mock.calls
        .filter(([url, init]) => String(url).includes('/read') && init?.method === 'PATCH')
        .map(([url, init]) => `${String(url).split('/notifications/')[1]} ${String(init?.body)}`);
      expect(bodies).toEqual(['ntf_gap/read {"read":true}', 'ntf_ready/read {"read":false}']);
    });
  });

  it('opens the subject in its project and marks it read', async () => {
    const fetchMock = stubApi([gapAlert]);
    await renderAs('tester');
    await userEvent.click(
      await screen.findByRole('button', { name: 'Open “Critical coverage gap”' }),
    );
    expect(selectProject).toHaveBeenCalledWith('proj_1');
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) => String(url).endsWith('/ntf_gap/read') && init?.method === 'PATCH',
        ),
      ).toBe(true);
    });
  });

  it('filters by the quality alerts category', async () => {
    const fetchMock = stubApi([gapAlert]);
    await renderAs('tester');
    await screen.findByText(/^REQ-1 — Login/);
    await userEvent.selectOptions(screen.getByLabelText('Category'), 'quality_alerts');
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([url]) => String(url).includes('category=quality_alerts')),
      ).toBe(true);
    });
  });

  it('speaks Spanish', async () => {
    localStorage.setItem(LOCALE_STORAGE_KEY, 'es');
    stubApi([gapAlert, readinessAlert]);
    await renderAs('tester');
    expect(await screen.findByText(/^REQ-1 — Login: .+ \(nuevo\)\.$/)).toBeInTheDocument();
    expect(screen.getAllByText('Gap de cobertura crítico').length).toBeGreaterThan(1);
    expect(screen.getByText('Sin leer')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Abrir “Gap de cobertura crítico”' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Alertas de calidad' })).toBeInTheDocument();
  });
});
