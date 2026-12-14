import type { NotificationPreferencesView } from '@qa-flow-hub/shared';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOCALE_STORAGE_KEY } from '../i18n/locales';
import { renderScreen } from '../test/render';

const updatePreferences = vi.fn();
const preferences: NotificationPreferencesView = {
  emailEnabled: true,
  testRunAssignments: true,
  defectAssignments: true,
  statusChanges: true,
  testCaseReviews: true,
  qualityAlerts: true,
  updatedAt: null,
};

vi.mock('../api/endpoints', () => ({
  authApi: { memberships: () => Promise.resolve([]) },
  notificationsApi: {
    preferences: () => Promise.resolve(preferences),
    updatePreferences: (body: unknown) => updatePreferences(body),
  },
}));
vi.mock('../auth/auth-context', () => ({
  useAuth: () => ({
    user: { fullName: 'Ana García', email: 'ana@example.com', avatarUrl: null },
    logout: vi.fn(),
    refreshOrganizations: vi.fn(),
  }),
}));
vi.mock('../components/MfaSettings', () => ({ MfaSettings: () => null }));

afterEach(() => {
  window.localStorage.clear();
  updatePreferences.mockReset();
});

describe('Profile — quality alerts preference (S8-F5)', () => {
  it('turns quality alerts off through the preferences endpoint', async () => {
    updatePreferences.mockResolvedValue({ ...preferences, qualityAlerts: false });
    const { ProfilePage } = await import('./ProfilePage');
    renderScreen(<ProfilePage />);
    const toggle = await screen.findByRole('checkbox', { name: /Quality alerts/ });
    expect(toggle).toBeChecked();
    await userEvent.click(toggle);
    await waitFor(() => {
      expect(updatePreferences).toHaveBeenCalledWith({ qualityAlerts: false });
    });
    expect(toggle).not.toBeChecked();
  });

  it('labels it in Spanish', async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, 'es');
    const { ProfilePage } = await import('./ProfilePage');
    renderScreen(<ProfilePage />);
    expect(await screen.findByRole('checkbox', { name: /Alertas de calidad/ })).toBeChecked();
  });
});
