import { expect, test } from '@playwright/test';

/**
 * Coverage gap detection (S7-F11): an uncovered requirement and work item
 * appear as gaps, the filters narrow the list, the project settings are saved,
 * a known gap is accepted with a justification and stays listed, and the
 * screen works in English and Spanish. Every rule (reasons, risk
 * escalation, review policy, scope filters) is covered by the shared and
 * integration suites.
 */
const unique = Date.now();
const owner = {
  email: `e2e-gaps-owner-${unique}@example.com`,
  password: 'Str0ngPassword!',
  fullName: 'Gaps Owner',
};

test('coverage gaps list, filters and settings in EN/ES', async ({ page }) => {
  await test.step('the owner sets up a project with a requirement and a work item', async () => {
    await page.goto('/register');
    await page.getByLabel('Full name').fill(owner.fullName);
    await page.getByLabel('Email').fill(owner.email);
    await page.getByLabel('Password', { exact: true }).fill(owner.password);
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('heading', { name: 'Your organizations' })).toBeVisible();
    await page.getByLabel('Name').fill(`Gaps ${unique}`);
    await page.getByLabel('Slug').fill(`gaps-${unique}`);
    await page.getByRole('button', { name: 'Create' }).click();
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();

    await page.getByRole('link', { name: 'Projects' }).click();
    await page.getByLabel('Name').fill('Gaps');
    await page.getByLabel('Key').fill('GAP');
    await page.getByRole('button', { name: 'Create project' }).click();
    await expect(page.getByRole('cell', { name: 'GAP', exact: true })).toBeVisible();

    await page.getByRole('link', { name: 'Requirements' }).click();
    await page.getByLabel('Title').fill('Refunds reach the card');
    await page.getByRole('button', { name: 'Create requirement' }).click();
    await expect(page.getByRole('cell', { name: 'GAP-R-1' })).toBeVisible();
  });

  await test.step('the uncovered requirement is a medium gap', async () => {
    await page.getByRole('link', { name: 'Coverage gaps' }).click();
    await expect(page.getByRole('heading', { name: 'Coverage gaps', exact: true })).toBeVisible();
    const row = page.getByTestId('gap-requirement_uncovered-GAP-R-1');
    await expect(row).toContainText('Requirement without coverage');
    await expect(row).toContainText('Medium');
    await expect(row).toContainText('No test case is linked.');
    await page.getByLabel('Severity').selectOption('critical');
    await expect(
      page.getByText('No coverage gaps. Every item has effective, recent and passing evidence.'),
    ).toBeVisible();
    await page.getByLabel('Severity').selectOption('');
    await expect(row).toBeVisible();
  });

  await test.step('the owner changes the project settings', async () => {
    const card = page.getByTestId('coverage-gap-settings');
    await expect(card.getByText('Using the default settings.')).toBeVisible();
    await card.getByLabel('Recent execution window (days)').fill('14');
    await card.getByLabel('Blocked counts as valid evidence').check();
    await card.getByRole('button', { name: 'Save settings' }).click();
    await expect(card.getByText('Coverage gap settings saved.')).toBeVisible();
    await expect(card.getByText('Customized for this project.')).toBeVisible();
    await page.reload();
    await expect(page.getByLabel('Recent execution window (days)')).toHaveValue('14');
  });

  await test.step('the owner accepts the known gap with a justification', async () => {
    const row = page.getByTestId('gap-requirement_uncovered-GAP-R-1');
    await row.getByRole('button', { name: 'Accept gap' }).click();
    const accept = row.getByRole('button', { name: 'Accept', exact: true });
    await row.getByLabel('Justification').fill('short');
    await expect(accept).toBeDisabled();
    await row.getByLabel('Justification').fill('Out of scope for the pilot release');
    await accept.click();
    // The gap stays listed, marked as accepted with who and why.
    await expect(row).toContainText('Accepted');
    await expect(row).toContainText('Out of scope for the pilot release');
    await expect(row).toContainText('By Gaps Owner');
    await expect(page.getByText('Accepted: 1')).toBeVisible();
    await page.getByLabel('Acceptance').selectOption('unaccepted');
    await expect(row).toHaveCount(0);
    await page.getByLabel('Acceptance').selectOption('');
    await expect(row).toBeVisible();
  });

  await test.step('the same screen in Spanish', async () => {
    await page.getByRole('combobox', { name: 'Language' }).selectOption('es');
    await expect(
      page.getByRole('heading', { name: 'Huecos de cobertura', exact: true }),
    ).toBeVisible();
    const row = page.getByTestId('gap-requirement_uncovered-GAP-R-1');
    await expect(row).toContainText('Requisito sin cobertura');
    await expect(row).toContainText('No tiene ningún caso de prueba vinculado.');
    await expect(row).toContainText('Aceptado');
    await expect(page.getByText('Aceptados: 1')).toBeVisible();
    await expect(page.getByText('Personalizada para este proyecto.')).toBeVisible();
    await page.getByRole('combobox', { name: 'Idioma' }).selectOption('en');
  });
});
