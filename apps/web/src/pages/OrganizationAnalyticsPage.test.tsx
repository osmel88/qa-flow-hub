import type { OrganizationPortfolioView, PortfolioProjectRow } from '@qa-flow-hub/shared';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOCALE_STORAGE_KEY } from '../i18n/locales';
import { renderScreen } from '../test/render';
import { OrganizationAnalyticsPage } from './OrganizationAnalyticsPage';

const get = vi.fn();
const exportCsv = vi.fn();

vi.mock('../api/endpoints', () => ({
  portfolioApi: {
    get: (...args: unknown[]) => get(...args),
    export: (...args: unknown[]) => exportCsv(...args),
  },
}));

vi.mock('../project/project-context', () => ({
  useProject: () => ({
    projects: [
      { id: 'p_web', key: 'WEB', name: 'Website' },
      { id: 'p_ops', key: 'OPS', name: 'Operations' },
    ],
    selectProject: vi.fn(),
  }),
}));

const web: PortfolioProjectRow = {
  projectId: 'p_web',
  key: 'WEB',
  name: 'Website',
  health: {
    status: 'critical',
    reasons: [
      { code: 'critical_defects_open', level: 'critical', count: 2 },
      { code: 'few_verdicts', level: 'insufficient_data', value: 3, threshold: 5 },
    ],
  },
  trackedAt: '2027-01-30T10:00:00.000Z',
  configurationVersion: 0,
  release: {
    id: 'r1',
    name: 'Spring',
    version: '1.0',
    status: 'planned',
    targetDate: '2027-02-01',
    releasedAt: null,
  },
  readiness: {
    state: 'value',
    value: {
      decision: 'no_go',
      trigger: 'manual',
      capturedAt: '2027-01-29T10:00:00.000Z',
      blockers: 2,
      warnings: 1,
      reasons: ['critical_defects_open'],
    },
  },
  defects: { open: 3, critical: 2, high: 0 },
  risk: { state: 'value', value: { high: 0, critical: 0 } },
  gaps: { state: 'value', value: { total: 0, critical: 0, high: 0, accepted: 0 } },
  passRate: { state: 'insufficient_data', sample: 3, required: 5 },
  flaky: { state: 'value', value: { flaky: 0, suspect: 0 } },
  lastActivityAt: null,
  trend: { state: 'insufficient_data', sample: 1, required: 2 },
};

const ops: PortfolioProjectRow = {
  ...web,
  projectId: 'p_ops',
  key: 'OPS',
  name: 'Operations',
  health: {
    status: 'insufficient_data',
    reasons: [{ code: 'not_tracked_yet', level: 'insufficient_data' }],
  },
  trackedAt: null,
  configurationVersion: null,
  release: null,
  readiness: { state: 'unavailable', reason: 'no_release' },
  defects: { open: 0, critical: 0, high: 0 },
  risk: { state: 'unavailable', reason: 'not_tracked_yet' },
  gaps: { state: 'unavailable', reason: 'not_tracked_yet' },
  passRate: { state: 'unavailable', reason: 'not_tracked_yet' },
  flaky: { state: 'unavailable', reason: 'not_tracked_yet' },
  trend: { state: 'unavailable', reason: 'not_tracked_yet' },
};

function view(overrides: Partial<OrganizationPortfolioView> = {}): OrganizationPortfolioView {
  return {
    range: { from: '2027-01-01', to: '2027-01-30' },
    granularity: 'day',
    filters: { projectId: null, readiness: null, health: null, releaseStatus: null },
    computedAt: '2027-01-30T12:00:00.000Z',
    summary: {
      visibleProjects: 2,
      projects: 2,
      byHealth: { critical: 1, needs_attention: 0, insufficient_data: 1, healthy: 0 },
      releases: { open: 1, publishedInRange: 0, noGo: 1, goWithRisks: 0, notCaptured: 0 },
      criticalDefects: 2,
      criticalGaps: 0,
      highCriticalRisk: 0,
      flaky: 0,
      suspect: 0,
      insufficientEvidence: 1,
      notTracked: 1,
    },
    projects: [web, ops],
    releases: [
      {
        ...web.release!,
        project: { id: 'p_web', key: 'WEB', name: 'Website' },
        readiness: web.readiness,
      },
    ],
    trend: [],
    ...overrides,
  };
}

describe('OrganizationAnalyticsPage', () => {
  beforeEach(() => {
    get.mockResolvedValue(view());
  });
  afterEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('shows status, reasons and missing data without turning it into zero', async () => {
    renderScreen(<OrganizationAnalyticsPage />);
    const webRow = await screen.findByTestId('portfolio-row-WEB');
    expect(within(webRow).getByText('Critical')).toBeInTheDocument();
    expect(within(webRow).getByText('2 critical defects open')).toBeInTheDocument();
    expect(within(webRow).getByText('3 of 5 verdicts needed')).toBeInTheDocument();
    expect(within(webRow).getByText('NO-GO')).toBeInTheDocument();
    expect(within(webRow).getByText('Not enough data (3/5)')).toBeInTheDocument();

    const opsRow = screen.getByTestId('portfolio-row-OPS');
    expect(within(opsRow).getAllByText('Not tracked yet').length).toBeGreaterThan(1);
    expect(within(opsRow).getAllByText('No release').length).toBeGreaterThan(0);
    expect(
      screen.getByText('2 of 2 visible projects shown.', { exact: false }),
    ).toBeInTheDocument();
    expect(screen.getByText(/No history in this period yet/)).toBeInTheDocument();
  });

  it('sends the filters to the API and the export', async () => {
    const user = userEvent.setup();
    exportCsv.mockResolvedValue({ blob: new Blob(['x']), fileName: 'portfolio.csv' });
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:x');
    globalThis.URL.revokeObjectURL = vi.fn();
    renderScreen(<OrganizationAnalyticsPage />);
    await screen.findByTestId('portfolio-row-WEB');
    await user.selectOptions(screen.getByLabelText('Status'), 'critical');
    await user.selectOptions(screen.getByLabelText('Project'), 'p_web');
    expect(get).toHaveBeenLastCalledWith({ health: 'critical', projectId: 'p_web' });
    await user.click(screen.getByRole('button', { name: 'Export CSV' }));
    expect(exportCsv).toHaveBeenCalledWith({ health: 'critical', projectId: 'p_web' });
  });

  it('stays useful with no project and no release', async () => {
    get.mockResolvedValue(
      view({
        projects: [],
        releases: [],
        summary: { ...view().summary, projects: 0, visibleProjects: 0 },
      }),
    );
    renderScreen(<OrganizationAnalyticsPage />);
    expect(await screen.findByText(/No project matches/)).toBeInTheDocument();
    expect(
      screen.getByText('No open release and none published in the period.'),
    ).toBeInTheDocument();
  });

  it('renders in Spanish', async () => {
    localStorage.setItem(LOCALE_STORAGE_KEY, 'es');
    renderScreen(<OrganizationAnalyticsPage />);
    const webRow = await screen.findByTestId('portfolio-row-WEB');
    expect(
      screen.getByRole('heading', { name: 'Analítica de la organización' }),
    ).toBeInTheDocument();
    expect(within(webRow).getByText('Crítico')).toBeInTheDocument();
    expect(within(webRow).getByText('2 defects críticos abiertos')).toBeInTheDocument();
    expect(
      within(screen.getByTestId('portfolio-row-OPS')).getAllByText('Sin seguimiento todavía')
        .length,
    ).toBeGreaterThan(1);
  });
});
