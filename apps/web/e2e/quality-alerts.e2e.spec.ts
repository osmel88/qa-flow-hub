import { expect, test } from '@playwright/test';

/**
 * Operational quality alerts (S8-F5): a requirement turns critical and
 * uncovered, the history worker records the gap, the alert scan announces it
 * through the existing ledger, and the owner sees it on Notifications with its
 * project, read state, Spanish title and a link to the filtered coverage gaps.
 * The profile turns the category off and on. Dedupe, expiries, readiness and
 * stale reviews are covered by the integration suite.
 */
const unique = Date.now();
const owner = {
  email: `e2e-alerts-owner-${unique}@example.com`,
  password: 'Str0ngPassword!',
  fullName: 'Alerts Owner',
};

test('a critical coverage gap reaches Notifications and links to the gap', async ({ page }) => {
  await test.step('the owner sets up a project with one requirement', async () => {
    await page.goto('/register');
    await page.getByLabel('Full name').fill(owner.fullName);
    await page.getByLabel('Email').fill(owner.email);
    await page.getByLabel('Password', { exact: true }).fill(owner.password);
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('heading', { name: 'Your organizations' })).toBeVisible();
    await page.getByLabel('Name').fill(`Alerts ${unique}`);
    await page.getByLabel('Slug').fill(`alerts-${unique}`);
    await page.getByRole('button', { name: 'Create' }).click();
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();

    await page.getByRole('link', { name: 'Projects' }).click();
    await page.getByLabel('Name').fill('Alerting');
    await page.getByLabel('Key').fill('ALR');
    await page.getByRole('button', { name: 'Create project' }).click();
    await expect(page.getByRole('cell', { name: 'ALR', exact: true })).toBeVisible();

    await page.getByRole('link', { name: 'Requirements' }).click();
    await page.getByLabel('Title').fill('Refunds reach the card');
    await page.getByRole('button', { name: 'Create requirement' }).click();
    await expect(page.getByRole('cell', { name: 'ALR-R-1' })).toBeVisible();
  });

  await test.step('the requirement becomes critical once the worker has a baseline', async () => {
    await page.getByRole('link', { name: 'Risk', exact: true }).click();
    await page.getByRole('link', { name: 'ALR-R-1 · Refunds reach the card' }).click();
    const panel = page.getByRole('region', { name: 'Risk', exact: true });
    const points = panel.getByRole('list', { name: 'Risk history' }).getByRole('listitem');
    await expect(async () => {
      await page.reload();
      await expect(points).toHaveCount(1, { timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
    await panel.getByLabel('Manual level').selectOption('critical');
    await panel.getByLabel('Rationale').fill('Money movement');
    await panel.getByRole('button', { name: 'Save risk' }).click();
    await expect(panel.getByText('Level set manually to Critical. — Money movement')).toBeVisible();
  });

  const row = page.getByRole('row', { name: /Critical coverage gap/ });

  await test.step('the alert shows up, unread, with its project and entity', async () => {
    await page.getByRole('link', { name: 'Notifications' }).click();
    await expect(page.getByRole('heading', { name: 'Notifications', level: 1 })).toBeVisible();
    await expect(async () => {
      await page.reload();
      await expect(row).toHaveCount(1, { timeout: 2_000 });
    }).toPass({ timeout: 45_000 });
    await expect(row).toContainText('ALR-R-1');
    await expect(row).toContainText('Alerting');
    await expect(row).toContainText('Unread');
    await expect(row.locator('.ui-badge').filter({ hasText: 'sent' })).toBeVisible();

    await page.getByLabel('Category').selectOption('quality_alerts');
    await expect(row).toHaveCount(1);
    await page.getByLabel('Category').selectOption('test_case_reviews');
    await expect(page.getByText('No notifications yet.')).toBeVisible();
    await page.getByLabel('Category').selectOption('quality_alerts');
  });

  await test.step('it can be marked read and unread', async () => {
    await page.getByRole('button', { name: 'Mark “Critical coverage gap” as read' }).click();
    await expect(row).toContainText('Read');
    await expect(row).not.toContainText('Unread');
    await page.getByRole('button', { name: 'Mark “Critical coverage gap” as unread' }).click();
    await expect(row).toContainText('Unread');
  });

  await test.step('the same alert in Spanish', async () => {
    await page.getByRole('combobox', { name: 'Language' }).selectOption('es');
    const fila = page.getByRole('row', { name: /Gap de cobertura crítico/ });
    await expect(fila).toContainText('Sin leer');
    await page.getByRole('combobox', { name: 'Idioma' }).selectOption('en');
  });

  await test.step('opening it lands on the filtered coverage gaps and marks it read', async () => {
    await page.getByRole('button', { name: 'Open “Critical coverage gap”' }).click();
    await expect(page).toHaveURL(/\/coverage-gaps\?severity=critical&type=critical_risk_uncovered/);
    await expect(page.getByRole('heading', { name: 'Coverage gaps', level: 1 })).toBeVisible();
    await expect(page.getByText('ALR-R-1').first()).toBeVisible();
    await page.getByRole('link', { name: 'Notifications' }).click();
    await page.getByLabel('Category').selectOption('quality_alerts');
    await expect(row).not.toContainText('Unread');
  });

  await test.step('the profile turns quality alerts off and on', async () => {
    await page.getByRole('link', { name: 'Profile' }).click();
    const preferences = page.getByRole('region', { name: 'Notification preferences' });
    const alerts = preferences.getByLabel('Quality alerts');
    await expect(alerts).toBeChecked();
    await alerts.click();
    await expect(alerts).not.toBeChecked();
    await page.reload();
    await expect(preferences.getByLabel('Quality alerts')).not.toBeChecked();
    await preferences.getByLabel('Quality alerts').click();
    await expect(preferences.getByLabel('Quality alerts')).toBeChecked();
  });
});
