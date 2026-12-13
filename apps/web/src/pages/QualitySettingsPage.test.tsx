import { DEFAULT_PROJECT_QUALITY_CONFIG } from '@qa-flow-hub/shared';
import type { ProjectQualitySettingsView } from '@qa-flow-hub/shared';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { qualitySettingsApi } from '../api/endpoints';
import { LOCALE_STORAGE_KEY } from '../i18n/locales';
import { renderScreen } from '../test/render';
import { QualitySettingsPage } from './QualitySettingsPage';

const permissions = { manage: true };

vi.mock('../api/endpoints', () => ({
  qualitySettingsApi: { get: vi.fn(), update: vi.fn() },
  environmentsApi: {
    list: () =>
      Promise.resolve([
        { id: 'env_1', name: 'Staging', archivedAt: null },
        { id: 'env_2', name: 'Old', archivedAt: '2027-01-01T00:00:00.000Z' },
      ]),
  },
}));
vi.mock('../components/use-project-permissions', () => ({
  useProjectPermissions: () => ({
    can: (permission: string) => permission !== 'risk.manage' || permissions.manage,
    isPending: false,
  }),
}));
vi.mock('../project/project-context', () => ({
  useProject: () => ({ activeProjectId: 'proj_1' }),
}));
vi.mock('../components/Risk', () => ({ RiskSettingsCard: () => <p>risk settings card</p> }));
vi.mock('../components/TestCaseReview', () => ({
  ReviewSettingsCard: () => <p>review settings card</p>,
}));
vi.mock('./CoverageGapsPage', () => ({
  CoverageGapSettingsCard: () => <p>coverage gap settings card</p>,
}));

function view(overrides: Partial<ProjectQualitySettingsView> = {}): ProjectQualitySettingsView {
  return {
    projectId: 'proj_1',
    version: 0,
    config: structuredClone(DEFAULT_PROJECT_QUALITY_CONFIG),
    customized: false,
    defaults: structuredClone(DEFAULT_PROJECT_QUALITY_CONFIG),
    gateEnvironment: null,
    gateEnvironmentUnavailable: false,
    updatedAt: null,
    updatedBy: null,
    ...overrides,
  };
}

describe('QualitySettingsPage', () => {
  beforeEach(() => {
    permissions.manage = true;
    vi.mocked(qualitySettingsApi.get).mockResolvedValue(view());
  });
  afterEach(() => {
    localStorage.removeItem(LOCALE_STORAGE_KEY);
    vi.clearAllMocks();
  });

  it('shows current values, defaults and descriptions, and groups the other settings', async () => {
    renderScreen(<QualitySettingsPage />);
    expect(
      await screen.findByText('Using the defaults: nothing has been changed yet.'),
    ).toBeInTheDocument();
    const minVerdicts = screen.getByLabelText('Minimum verdicts');
    expect(minVerdicts).toHaveValue(5);
    expect(screen.getByLabelText('Results considered per case')).toHaveValue(20);
    expect(screen.getByLabelText('Default period (days)')).toHaveValue(30);
    expect(screen.getAllByText(/Default: 5/).length).toBeGreaterThan(0);
    expect(await screen.findByRole('option', { name: 'Staging' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Old' })).toBeNull();
    expect(screen.getByText('risk settings card')).toBeInTheDocument();
    expect(screen.getByText('coverage gap settings card')).toBeInTheDocument();
    expect(screen.getByText('review settings card')).toBeInTheDocument();
  });

  it('validates before saving and sends the version it read', async () => {
    const user = userEvent.setup();
    vi.mocked(qualitySettingsApi.update).mockResolvedValue(
      view({ version: 1, customized: true, updatedAt: '2027-01-02T10:00:00.000Z' }),
    );
    renderScreen(<QualitySettingsPage />);
    const window = await screen.findByLabelText('Results considered per case');
    await user.clear(window);
    await user.type(window, '3');
    expect(screen.getByText('Allowed: 5 to 100.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save configuration' })).toBeDisabled();
    await user.clear(window);
    await user.type(window, '10');
    const tail = screen.getByLabelText('Consecutive failures for "failing"');
    await user.clear(tail);
    await user.type(tail, '12');
    expect(
      screen.getByText('Cannot be more than the results considered (10).'),
    ).toBeInTheDocument();
    await user.clear(tail);
    await user.type(tail, '4');
    await user.selectOptions(screen.getByLabelText('Test cases are blocked'), 'blocker');
    await user.click(screen.getByRole('button', { name: 'Save configuration' }));
    await waitFor(() => {
      expect(qualitySettingsApi.update).toHaveBeenCalled();
    });
    const [projectId, body] = vi.mocked(qualitySettingsApi.update).mock.calls[0]!;
    expect(projectId).toBe('proj_1');
    expect(body.version).toBe(0);
    expect(body.config.flaky).toMatchObject({ window: 10, failingTail: 4 });
    expect(body.config.readiness.severities.tests_blocked).toBe('blocker');
    expect(await screen.findByText('Configuration saved (version 1).')).toBeInTheDocument();
  });

  it('is read-only without the risk management permission', async () => {
    permissions.manage = false;
    vi.mocked(qualitySettingsApi.get).mockResolvedValue(
      view({
        version: 3,
        customized: true,
        updatedAt: '2027-01-02T10:00:00.000Z',
        updatedBy: { id: 'u1', fullName: 'Lead QA' },
      }),
    );
    renderScreen(<QualitySettingsPage />);
    expect(await screen.findByText(/Version 3, saved .* by Lead QA\./)).toBeInTheDocument();
    expect(
      screen.getByText(
        'You can see this configuration; changing it needs the risk management permission.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Minimum verdicts')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save configuration' })).toBeNull();
  });

  it('explains an archived gate environment', async () => {
    vi.mocked(qualitySettingsApi.get).mockResolvedValue(
      view({
        version: 1,
        customized: true,
        config: {
          ...structuredClone(DEFAULT_PROJECT_QUALITY_CONFIG),
          readiness: { ...DEFAULT_PROJECT_QUALITY_CONFIG.readiness, gateEnvironmentId: 'env_2' },
        },
        gateEnvironmentUnavailable: true,
      }),
    );
    renderScreen(<QualitySettingsPage />);
    expect(
      await screen.findByText(/The configured environment was archived or deleted/),
    ).toBeInTheDocument();
  });

  it('is fully translated to Spanish', async () => {
    localStorage.setItem(LOCALE_STORAGE_KEY, 'es');
    renderScreen(<QualitySettingsPage />);
    expect(
      await screen.findByText('Usa los valores por defecto: todavía no se ha cambiado nada.'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 1, name: 'Configuración de calidad' }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Veredictos mínimos')).toHaveValue(5);
    expect(screen.getByLabelText('Resultados considerados por caso')).toHaveValue(20);
    expect(screen.getByRole('button', { name: 'Guardar configuración' })).toBeInTheDocument();
    expect(screen.getByLabelText('Hay casos de prueba bloqueados')).toHaveTextContent('Aviso');
  });
});
