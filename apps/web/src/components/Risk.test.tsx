import { DEFAULT_RISK_CONFIG, computeEffectivePermissions, computeRisk } from '@qa-flow-hub/shared';
import type { OrganizationRoleName, RiskView, ScopeRiskView } from '@qa-flow-hub/shared';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOCALE_STORAGE_KEY } from '../i18n/locales';
import { RiskPage } from '../pages/RiskPage';
import { renderScreen } from '../test/render';
import { RiskPanel, RiskSettingsCard, ScopeRiskSection } from './Risk';

vi.mock('../project/project-context', () => ({
  useProject: () => ({ activeProjectId: 'proj_1', activeProject: { id: 'proj_1', key: 'WEB' } }),
}));

const NOW = new Date('2026-12-01T00:00:00.000Z');

const riskView: RiskView = {
  ...computeRisk(
    {
      entityType: 'requirement',
      priority: 'critical',
      impact: null,
      probability: 3,
      manualLevel: null,
      recentDefects: 1,
      openDefectSeverities: ['major'],
      linkedCases: 0,
      latestStatuses: ['failed'],
      flakyStatuses: ['suspect'],
      changedAt: new Date('2026-11-28T00:00:00.000Z'),
      changeSource: 'requirement_version',
    },
    NOW,
  ),
  entity: { type: 'requirement', id: 'req_1', key: 'WEB-R-1', title: 'Checkout pays' },
  assessment: {
    impact: null,
    probability: 3,
    manualLevel: null,
    rationale: null,
    updatedAt: '2026-11-30T00:00:00.000Z',
    updatedBy: null,
  },
  linkedCases: 0,
};

const scope: ScopeRiskView = {
  scope: { type: 'test_plan', id: 'plan_1', name: 'Plan' },
  cases: [
    {
      testCaseId: 'tc_1',
      key: 'WEB-TC-1',
      title: 'Pay by card',
      status: 'untested',
      score: 72,
      level: 'critical',
      priority: 'P1',
    },
    {
      testCaseId: 'tc_2',
      key: 'WEB-TC-2',
      title: 'Browse catalog',
      status: 'passed',
      score: 10,
      level: 'low',
      priority: 'P4',
    },
  ],
  coverage: { highRisk: 1, executed: 0, percent: 0 },
  unexecutedHighRisk: [
    {
      testCaseId: 'tc_1',
      key: 'WEB-TC-1',
      title: 'Pay by card',
      status: 'untested',
      score: 72,
      level: 'critical',
      priority: 'P1',
    },
  ],
  uncoveredHighRiskRequirements: [
    { type: 'requirement', id: 'req_1', key: 'WEB-R-1', title: 'Checkout pays' },
  ],
  computedAt: NOW.toISOString(),
};

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const settings = {
  projectId: 'proj_1',
  config: DEFAULT_RISK_CONFIG,
  customized: false,
  defaults: DEFAULT_RISK_CONFIG,
  updatedAt: null,
  updatedBy: null,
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
    if (url.includes('/history')) {
      return json({
        entity: riskView.entity,
        points: [
          { recordedAt: '2026-11-20T10:00:00Z', score: 45, computedLevel: 'high', level: 'high' },
          {
            recordedAt: '2026-11-28T10:00:00Z',
            score: 70,
            computedLevel: 'critical',
            level: 'critical',
          },
        ],
      });
    }
    if (url.includes('/risk/settings') && init?.method === 'PUT') {
      const config = JSON.parse(init.body as string) as typeof DEFAULT_RISK_CONFIG;
      return json({ ...settings, config, customized: true, updatedAt: '2026-11-29T10:00:00Z' });
    }
    if (url.includes('/risk/settings')) return json(settings);
    if (url.includes('/risk/trend')) return json({ projectId: 'proj_1', days: 30, points: [] });
    if (url.includes('/risk/test-plans/')) return json(scope);
    if (url.includes('/risk/requirement/') && init?.method === 'PUT') {
      return json({ ...riskView, manualLevel: 'critical', level: 'critical', priority: 'P1' });
    }
    if (url.includes('/risk/requirement/')) return json(riskView);
    if (url.includes('/risk?')) {
      return json({ data: [riskView], meta: { page: 1, pageSize: 100, total: 1, totalPages: 1 } });
    }
    return json({});
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.removeItem(LOCALE_STORAGE_KEY);
});

describe('Risk panel', () => {
  it('explains the score factor by factor and lets a QA lead override the level', async () => {
    const fetchMock = stubApi('qa_lead');
    renderScreen(<RiskPanel type="requirement" id="req_1" projectId="proj_1" />);
    expect(
      await screen.findByText(/Score 70\/100 · priority P1 · computed level Critical/),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Impact 4/4 (from priority) × probability 3/4 (set manually).'),
    ).toBeInTheDocument();
    expect(screen.getByText('No test case covers it.')).toBeInTheDocument();
    expect(screen.getByText('1 latest result failed.')).toBeInTheDocument();
    expect(screen.getByText('1 case is suspect.')).toBeInTheDocument();
    expect(
      screen.getByText('Content changed in the last 14 days (new requirement version).'),
    ).toBeInTheDocument();
    expect(await screen.findByText(/score 45/)).toBeInTheDocument();
    expect(screen.getByText(/score 70/)).toBeInTheDocument();

    const user = userEvent.setup();
    await user.selectOptions(await screen.findByLabelText('Manual level'), 'critical');
    await user.type(screen.getByLabelText('Rationale'), 'Payments');
    await user.click(screen.getByRole('button', { name: 'Save risk' }));
    await waitFor(() => {
      const put = fetchMock.mock.calls.find(([, init]) => (init as RequestInit)?.method === 'PUT');
      expect(put).toBeDefined();
      expect(JSON.parse((put?.[1] as RequestInit).body as string)).toEqual({
        impact: null,
        probability: 3,
        manualLevel: 'critical',
        rationale: 'Payments',
      });
    });
    expect(await screen.findByText('Level set manually to Critical.')).toBeInTheDocument();
  });

  it('is read-only in Spanish for a viewer', async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, 'es');
    stubApi('viewer');
    renderScreen(<RiskPanel type="requirement" id="req_1" projectId="proj_1" />);
    expect(await screen.findByRole('heading', { name: 'Riesgo' })).toBeInTheDocument();
    expect(await screen.findByText('Ningún caso de prueba lo cubre.')).toBeInTheDocument();
    expect(screen.getByText('Historial de defectos')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Guardar riesgo' })).not.toBeInTheDocument();
  });

  it('translates severities and change sources without changing the enum', async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, 'es');
    stubApi('viewer');
    renderScreen(<RiskPanel type="requirement" id="req_1" projectId="proj_1" />);
    expect(await screen.findByText(/1 .*grave/)).toBeInTheDocument();
    expect(screen.queryByText(/\bmajor\b/)).not.toBeInTheDocument();
    expect(
      screen.getByText(
        'Contenido modificado en los últimos 14 días (nueva versión del requisito).',
      ),
    ).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Histórico de riesgo' })).toBeInTheDocument();
  });
});

describe('Risk settings', () => {
  it('validates the weights and saves a project configuration', async () => {
    const fetchMock = stubApi('qa_lead');
    renderScreen(<RiskSettingsCard projectId="proj_1" />);
    expect(
      await screen.findByText('This project uses the default configuration.'),
    ).toBeInTheDocument();
    const user = userEvent.setup();
    const coverage = screen.getByLabelText('Test coverage');
    await user.clear(coverage);
    await user.type(coverage, '20');
    expect(screen.getByText('Total: 110/100. Weights must add up to 100.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save configuration' })).toBeDisabled();
    const impact = screen.getByLabelText('Impact × probability');
    await user.clear(impact);
    await user.type(impact, '30');
    await user.click(screen.getByRole('button', { name: 'Save configuration' }));
    await waitFor(() => {
      const put = fetchMock.mock.calls.find(([, init]) => (init as RequestInit)?.method === 'PUT');
      expect(put).toBeDefined();
      const body = JSON.parse((put?.[1] as RequestInit).body as string) as {
        weights: Record<string, number>;
      };
      expect(body.weights).toMatchObject({ coverage: 20, impact_probability: 30 });
    });
    expect(
      await screen.findByText('This project uses a custom configuration.'),
    ).toBeInTheDocument();
  });

  it('is read-only in Spanish without risk.manage', async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, 'es');
    stubApi('viewer');
    renderScreen(<RiskSettingsCard projectId="proj_1" />);
    expect(
      await screen.findByText('Este proyecto usa la configuración por defecto.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Guardar configuración' })).not.toBeInTheDocument();
  });
});

describe('Scope risk', () => {
  it('lists high/critical cases, unexecuted ones and uncovered requirements', async () => {
    stubApi('tester');
    renderScreen(<ScopeRiskSection kind="plan" id="plan_1" projectId="proj_1" />);
    expect(
      await screen.findByText('0 of 1 high/critical cases executed (0%).'),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'WEB-TC-1: Pay by card' })).toHaveLength(2);
    expect(screen.queryByText(/Browse catalog/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'WEB-R-1: Checkout pays' })).toHaveAttribute(
      'href',
      '/requirements/req_1',
    );
  });
});

describe('Risk page', () => {
  it('sends the risk filters and sort to the API', async () => {
    const fetchMock = stubApi('tester');
    renderScreen(<RiskPage />);
    expect(await screen.findByTestId('risk-WEB-R-1')).toHaveTextContent('Critical');
    const user = userEvent.setup();
    await user.selectOptions(screen.getByLabelText('Minimum level'), 'high');
    await user.selectOptions(screen.getByLabelText('Type'), 'requirement');
    await waitFor(() => {
      const urls = fetchMock.mock.calls.map(([input]) => String(input));
      expect(
        urls.some(
          (url) =>
            url.includes('/risk?') &&
            url.includes('minLevel=high') &&
            url.includes('entityType=requirement') &&
            url.includes('sort=score'),
        ),
      ).toBe(true);
    });
  });
});
