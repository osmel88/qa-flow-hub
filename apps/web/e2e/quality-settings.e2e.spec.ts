import { expect, test } from '@playwright/test';

/**
 * Project quality configuration (S8-F3): the defaults of a new project, a
 * validated change saved as version 1, the same page in Spanish, readiness
 * reporting the configuration it used, and a plan marked as required for
 * readiness. Rules, permissions and snapshots are covered by the integration
 * suite.
 */
const unique = Date.now();
const owner = {
  email: `e2e-quality-owner-${unique}@example.com`,
  password: 'Str0ngPassword!',
  fullName: 'Quality Owner',
};

test('quality configuration, readiness and required plans', async ({ page }) => {
  await test.step('the owner sets up a project', async () => {
    await page.goto('/register');
    await page.getByLabel('Full name').fill(owner.fullName);
    await page.getByLabel('Email').fill(owner.email);
    await page.getByLabel('Password', { exact: true }).fill(owner.password);
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('heading', { name: 'Your organizations' })).toBeVisible();
    await page.getByLabel('Name').fill(`Quality ${unique}`);
    await page.getByLabel('Slug').fill(`quality-${unique}`);
    await page.getByRole('button', { name: 'Create' }).click();
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();

    await page.getByRole('link', { name: 'Projects' }).click();
    await page.getByLabel('Name').fill('Quality');
    await page.getByLabel('Key').fill('QLT');
    await page.getByRole('button', { name: 'Create project' }).click();
    await expect(page.getByRole('cell', { name: 'QLT', exact: true })).toBeVisible();
  });

  const form = page.getByTestId('quality-settings');

  await test.step('a new project uses the defaults', async () => {
    await page.getByRole('link', { name: 'Quality configuration' }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Quality configuration' }),
    ).toBeVisible();
    await expect(form.getByTestId('quality-settings-status')).toHaveText(
      'Using the defaults: nothing has been changed yet.',
    );
    await expect(form.getByLabel('Minimum verdicts', { exact: true })).toHaveValue('5');
    await expect(form.getByLabel('Maximum failed rate (%)')).toHaveValue('10');
  });

  await test.step('an invalid value is refused, a valid one saved as version 1', async () => {
    const minVerdicts = form.getByLabel('Minimum verdicts', { exact: true });
    await minVerdicts.fill('0');
    await expect(form.getByText('Allowed: 1 to 1000.', { exact: true })).toBeVisible();
    await expect(form.getByRole('button', { name: 'Save configuration' })).toBeDisabled();
    await minVerdicts.fill('8');
    await form.getByLabel('Test cases are blocked').selectOption('blocker');
    await form.getByRole('button', { name: 'Save configuration' }).click();
    await expect(form.getByText('Configuration saved (version 1).')).toBeVisible();
    await expect(form.getByTestId('quality-settings-status')).toContainText(`Version 1, saved`);
    await expect(form.getByTestId('quality-settings-status')).toContainText(owner.fullName);
    await page.reload();
    await expect(form.getByLabel('Minimum verdicts', { exact: true })).toHaveValue('8');
  });

  await test.step('the same page in Spanish', async () => {
    await page.getByRole('combobox', { name: 'Language' }).selectOption('es');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Configuración de calidad' }),
    ).toBeVisible();
    await expect(form.getByLabel('Veredictos mínimos', { exact: true })).toHaveValue('8');
    await expect(form.getByLabel('Hay casos de prueba bloqueados')).toHaveValue('blocker');
    await page.getByRole('combobox', { name: 'Idioma' }).selectOption('en');
  });

  await test.step('readiness reports the configuration it used', async () => {
    await page.getByRole('link', { name: 'Releases', exact: true }).click();
    await page.getByLabel('Release name').fill('Winter launch');
    await page.getByLabel('Version').fill('4.0.0');
    await page.getByRole('button', { name: 'Create release' }).click();
    await page.getByRole('link', { name: 'Winter launch' }).click();
    await expect(page.getByTestId('readiness-configuration')).toContainText(
      'Project quality configuration: version 1.',
    );
    await expect(page.getByText(/at least 8 verdicts/)).toBeVisible();
  });

  await test.step('a plan is marked as required for release readiness', async () => {
    await page.getByRole('link', { name: 'Test plans' }).click();
    await page.getByLabel('Plan name').fill('Regression plan');
    await page.getByRole('button', { name: 'Create test plan' }).click();
    await page.getByRole('link', { name: 'Regression plan' }).click();
    const fact = page.getByTestId('readiness-required');
    await expect(fact).toHaveText('Release readiness: optional (warns while unfinished)');
    await page.getByLabel('Required for release readiness').click();
    await expect(fact).toHaveText('Release readiness: required (blocks while unfinished)');
    await page.reload();
    await expect(page.getByLabel('Required for release readiness')).toBeChecked();
  });
});
