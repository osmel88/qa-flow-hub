import { expect, test } from '@playwright/test';

/**
 * Risk-based testing (S7-F9): the risk ranking lists a new requirement with
 * its derived score, the requirement detail explains every factor, a manual
 * level overrides the computed one, and the screens work in English and
 * Spanish. The project configuration changes the computed level, the history
 * worker records it in the risk history, and a test case linked directly to a work item counts
 * as its coverage. The scoring and readiness rules are covered by the shared and
 * integration suites.
 */
const unique = Date.now();
const owner = {
  email: `e2e-risk-owner-${unique}@example.com`,
  password: 'Str0ngPassword!',
  fullName: 'Risk Owner',
};

test('risk ranking, explainable factors and a manual override in EN/ES', async ({ page }) => {
  await test.step('the owner sets up a project with one requirement', async () => {
    await page.goto('/register');
    await page.getByLabel('Full name').fill(owner.fullName);
    await page.getByLabel('Email').fill(owner.email);
    await page.getByLabel('Password', { exact: true }).fill(owner.password);
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('heading', { name: 'Your organizations' })).toBeVisible();
    await page.getByLabel('Name').fill(`Risk ${unique}`);
    await page.getByLabel('Slug').fill(`risk-${unique}`);
    await page.getByRole('button', { name: 'Create' }).click();
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();

    await page.getByRole('link', { name: 'Projects' }).click();
    await page.getByLabel('Name').fill('Risky');
    await page.getByLabel('Key').fill('RSK');
    await page.getByRole('button', { name: 'Create project' }).click();
    await expect(page.getByRole('cell', { name: 'RSK', exact: true })).toBeVisible();

    await page.getByRole('link', { name: 'Requirements' }).click();
    await page.getByLabel('Title').fill('Refunds reach the card');
    await page.getByRole('button', { name: 'Create requirement' }).click();
    await expect(page.getByRole('cell', { name: 'RSK-R-1' })).toBeVisible();
  });

  await test.step('the risk ranking derives a Medium P3 risk for an uncovered requirement', async () => {
    await page.getByRole('link', { name: 'Risk', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Risk-based testing' })).toBeVisible();
    const row = page.getByTestId('risk-RSK-R-1');
    await expect(row).toContainText('Medium');
    await expect(row).toContainText('20');
    await expect(row).toContainText('P3');
    await page.getByLabel('Minimum level').selectOption('high');
    await expect(page.getByText('No items match these filters.')).toBeVisible();
    await page.getByLabel('Minimum level').selectOption('');
    await page.getByRole('link', { name: 'RSK-R-1 · Refunds reach the card' }).click();
  });

  /**
   * The history worker records a change on its next pass, not the save, so
   * wait for each point before the next change (one pass could merge two).
   */
  const expectRiskHistory = async (count: number) => {
    const points = page
      .getByRole('region', { name: 'Risk', exact: true })
      .getByRole('list', { name: 'Risk history' })
      .getByRole('listitem');
    await expect(async () => {
      await page.reload();
      await expect(points).toHaveCount(count, { timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
  };

  await test.step('the requirement explains its factors and accepts a manual level', async () => {
    const panel = page.getByRole('region', { name: 'Risk', exact: true });
    await expect(
      panel.getByText(/Score 20\/100 · priority P3 · computed level Medium/),
    ).toBeVisible();
    await expect(
      panel.getByText('Impact 2/4 (from priority) × probability 2/4 (default).'),
    ).toBeVisible();
    await expect(panel.getByText('No test case covers it.')).toBeVisible();
    await expectRiskHistory(1);
    await panel.getByLabel('Manual level').selectOption('critical');
    await panel.getByLabel('Rationale').fill('Money movement');
    await panel.getByRole('button', { name: 'Save risk' }).click();
    await expect(panel.getByText('Level set manually to Critical. — Money movement')).toBeVisible();
    await expectRiskHistory(2);
  });

  await test.step('the same screens in Spanish', async () => {
    await page.getByRole('combobox', { name: 'Language' }).selectOption('es');
    const panel = page.getByRole('region', { name: 'Riesgo', exact: true });
    await expect(panel.getByText('Ningún caso de prueba lo cubre.')).toBeVisible();
    await expect(panel.getByText(/Nivel fijado manualmente en Crítico/)).toBeVisible();
    await page.getByRole('link', { name: 'Riesgo', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Pruebas basadas en riesgo' })).toBeVisible();
    const row = page.getByTestId('risk-RSK-R-1');
    await expect(row).toContainText('Crítico');
    await expect(row).toContainText('P1');
    await page.getByRole('combobox', { name: 'Idioma' }).selectOption('en');
  });

  await test.step('a project configuration changes the computed level and the history shows it', async () => {
    const settings = page.getByRole('region', { name: 'Risk configuration' });
    await expect(settings.getByText('This project uses the default configuration.')).toBeVisible();
    await settings.getByLabel('Medium', { exact: true }).fill('25');
    await settings.getByRole('button', { name: 'Save configuration' }).click();
    await expect(settings.getByText('This project uses a custom configuration.')).toBeVisible();
    await page.getByRole('link', { name: 'RSK-R-1 · Refunds reach the card' }).click();
    const panel = page.getByRole('region', { name: 'Risk', exact: true });
    await expect(panel.getByText(/Score 20\/100 · priority P1 · computed level Low/)).toBeVisible();
    await expect(panel.getByRole('heading', { name: 'Risk history' })).toBeVisible();
    await expectRiskHistory(3);
  });

  await test.step('a test case linked directly to a work item covers it', async () => {
    await page.getByRole('link', { name: 'Test cases' }).click();
    await page.getByLabel('New suite').fill('Refunds');
    await page.getByRole('button', { name: 'Add suite' }).click();
    await expect(page.getByRole('button', { name: /Refunds/ })).toBeVisible();
    await page.getByLabel('Title').fill('Refund a card payment');
    await page.getByRole('button', { name: 'Create case' }).click();
    await expect(page.getByRole('link', { name: 'Refund a card payment' })).toBeVisible();

    await page.getByRole('link', { name: 'Work items' }).click();
    await expect(page.getByRole('heading', { name: 'New work item' })).toBeVisible();
    await page.getByLabel('Title').fill('Refund endpoint');
    await page.getByRole('button', { name: 'Add work item' }).click();
    await page.getByRole('link', { name: 'Refund endpoint' }).click();

    const risk = page.getByRole('region', { name: 'Risk', exact: true });
    await expect(risk.getByText('No test case covers it.')).toBeVisible();
    const linked = page.getByRole('region', { name: 'Linked test cases' });
    await linked
      .getByLabel('Link test case')
      .selectOption({ label: 'RSK-C-1 · Refund a card payment' });
    await linked.getByRole('button', { name: 'Link test case' }).click();
    await expect(linked.getByRole('link', { name: /RSK-C-1/ })).toBeVisible();
    await expect(risk.getByText('1 test case covers it.')).toBeVisible();

    await page.getByRole('combobox', { name: 'Language' }).selectOption('es');
    await expect(
      page.getByRole('region', { name: 'Casos de prueba vinculados' }).getByRole('button', {
        name: 'Desvincular RSK-C-1',
      }),
    ).toBeVisible();
    await page.getByRole('combobox', { name: 'Idioma' }).selectOption('en');
  });
});
