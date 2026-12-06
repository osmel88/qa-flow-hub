import { DEFAULT_COVERAGE_GAP_SETTINGS, computeEffectivePermissions } from '@qa-flow-hub/shared';
import type { CoverageGapListView, OrganizationRoleName } from '@qa-flow-hub/shared';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOCALE_STORAGE_KEY } from '../i18n/locales';
import { renderScreen } from '../test/render';
import { CoverageGapsPage } from './CoverageGapsPage';

vi.mock('../project/project-context', () => ({
  useProject: () => ({ activeProjectId: 'proj_1', activeProject: { id: 'proj_1', key: 'WEB' } }),
}));

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const evidence = {
  linkedCases: 0,
  effectiveCases: 0,
  executedCases: 0,
  lastExecutedAt: null,
  lastStatus: null,
  cases: [],
};
const list: CoverageGapListView = {
  data: [
    {
      id: 'critical_risk_uncovered:requirement:req_1',
      type: 'critical_risk_uncovered',
      severity: 'critical',
      entityType: 'requirement',
      entity: { id: 'req_1', key: 'WEB-R-1', title: 'Refunds', status: 'draft' },
      project: { id: 'proj_1', key: 'WEB', name: 'Web' },
      risk: { level: 'critical', score: 72, priority: 'P1' },
      reason: { code: 'no_cases', values: { linked: 0 }, message: 'No test case is linked.' },
      evidence,
      acceptance: {
        id: 'acc_1',
        gapId: 'critical_risk_uncovered:requirement:req_1',
        gapType: 'critical_risk_uncovered',
        entityType: 'requirement',
        entityId: 'req_1',
        justification: 'Refunds ship behind a flag',
        acceptedBy: { id: 'u1', name: 'Lead' },
        acceptedAt: '2026-12-01T00:00:00.000Z',
        expiresAt: null,
        revokedAt: null,
        revokedBy: null,
        status: 'active',
      },
      detectedAt: '2026-12-01T00:00:00.000Z',
    },
    {
      id: 'coverage_failing:work_item:wi_1',
      type: 'coverage_failing',
      severity: 'high',
      entityType: 'work_item',
      entity: { id: 'wi_1', key: 'WEB-1', title: 'Checkout', status: 'backlog' },
      project: { id: 'proj_1', key: 'WEB', name: 'Web' },
      risk: null,
      reason: { code: 'failed', values: { cases: 1 }, message: '1 covering case(s) failed.' },
      evidence: {
        ...evidence,
        linkedCases: 2,
        effectiveCases: 2,
        executedCases: 2,
        cases: [{ id: 'tc_1', key: 'WEB-TC-1', title: 'Pay' }],
      },
      acceptance: null,
      detectedAt: '2026-12-01T00:00:00.000Z',
    },
  ],
  meta: { page: 1, pageSize: 100, total: 2, totalPages: 1 },
  summary: {
    accepted: 1,
    total: 2,
    byType: {
      requirement_uncovered: 0,
      work_item_uncovered: 0,
      covered_not_executed: 0,
      coverage_failing: 1,
      high_risk_uncovered: 0,
      critical_risk_uncovered: 1,
      high_risk_not_executed: 0,
      critical_risk_not_executed: 0,
    },
    bySeverity: { low: 0, medium: 0, high: 1, critical: 1 },
  },
  settings: { ...DEFAULT_COVERAGE_GAP_SETTINGS, reviewRequired: false },
  computedAt: '2026-12-01T00:00:00.000Z',
};
const settings = {
  projectId: 'proj_1',
  ...DEFAULT_COVERAGE_GAP_SETTINGS,
  customized: false,
  defaults: DEFAULT_COVERAGE_GAP_SETTINGS,
  updatedAt: null,
};

function stubApi(role: OrganizationRoleName): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/permissions/me')) {
      return json({
        projectId: 'proj_1',
        userId: 'u_1',
        organizationRole: role,
        projectRole: null,
        hasAccess: true,
        effectiveRole: role,
        overrides: [],
        permissions: computeEffectivePermissions(role, []),
      });
    }
    if (url.includes('/coverage-gaps/settings') && init?.method === 'PUT') {
      const body = JSON.parse(init.body as string) as typeof DEFAULT_COVERAGE_GAP_SETTINGS;
      return json({ ...settings, ...body, customized: true, updatedAt: '2026-12-01T10:00:00Z' });
    }
    if (url.includes('/coverage-gaps/settings')) return json(settings);
    if (url.includes('/coverage-gaps')) return json(list);
    if (url.includes('/environments')) return json([]);
    return json({});
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.removeItem(LOCALE_STORAGE_KEY);
});

describe('Coverage gaps page', () => {
  it('lists gaps with localized reasons and saves the settings', async () => {
    const fetchMock = stubApi('qa_lead');
    renderScreen(<CoverageGapsPage />);
    const critical = await screen.findByTestId('gap-critical_risk_uncovered-WEB-R-1');
    expect(critical).toHaveTextContent('Critical risk without coverage');
    expect(critical).toHaveTextContent('No test case is linked.');
    expect(critical).toHaveTextContent('Accepted');
    expect(critical).toHaveTextContent('Refunds ship behind a flag');
    expect(critical).toHaveTextContent('Still blocks the release (NO-GO) even when accepted.');
    expect(screen.getByRole('button', { name: 'Revoke acceptance' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Accept gap' })).toBeInTheDocument();
    const failing = screen.getByTestId('gap-coverage_failing-WEB-1');
    expect(failing).toHaveTextContent('1 covering case(s) failed in the latest execution.');
    expect(failing).toHaveTextContent('WEB-TC-1');
    expect(screen.getByTestId('coverage-gaps-summary')).toHaveTextContent('2 gaps.');

    const user = userEvent.setup();
    await user.selectOptions(screen.getByLabelText('Severity'), 'critical');
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes('severity=critical'))).toBe(
        true,
      );
    });

    const days = await screen.findByLabelText('Recent execution window (days)');
    await user.clear(days);
    await user.type(days, '0');
    expect(screen.getByRole('button', { name: 'Save settings' })).toBeDisabled();
    await user.clear(days);
    await user.type(days, '14');
    await user.click(screen.getByLabelText('Blocked counts as valid evidence'));
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => {
      const put = fetchMock.mock.calls.find(([, init]) => (init as RequestInit)?.method === 'PUT');
      expect(JSON.parse((put?.[1] as RequestInit).body as string)).toEqual({
        recentExecutionDays: 14,
        blockedCountsAsEvidence: true,
        unapprovedCountsAsCoverage: false,
      });
    });
    expect(await screen.findByText('Coverage gap settings saved.')).toBeInTheDocument();
  });

  it('is read-only in Spanish for a viewer', async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, 'es');
    stubApi('viewer');
    renderScreen(<CoverageGapsPage />);
    const critical = await screen.findByTestId('gap-critical_risk_uncovered-WEB-R-1');
    expect(critical).toHaveTextContent('Riesgo crítico sin cobertura');
    expect(critical).toHaveTextContent('No tiene ningún caso de prueba vinculado.');
    expect(critical).toHaveTextContent('Aceptado');
    expect(critical).toHaveTextContent('Sigue bloqueando la release (NO-GO) aunque esté aceptado.');
    expect(screen.queryByRole('button', { name: 'Aceptar hueco' })).not.toBeInTheDocument();
    expect(screen.getByTestId('gap-coverage_failing-WEB-1')).toHaveTextContent('Cobertura fallida');
    expect(
      await screen.findByText('Necesitas el permiso de gestión de riesgo para cambiarla.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Guardar configuración' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Ventana de ejecución reciente (días)')).toBeDisabled();
  });
});
