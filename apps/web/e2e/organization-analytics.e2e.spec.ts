import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

/**
 * Organization analytics (S8-F4): an owner with two projects sees both rows,
 * missing data shown as such (never 0), filters that also drive the CSV, the
 * history worker filling the metrics in, a release drill-down and the page in
 * Spanish; a tester with access to one project sees only that one. Rules,
 * totals and tenant isolation are covered by the integration suite.
 */
const unique = Date.now();
const owner = {
  email: `e2e-portfolio-owner-${unique}@example.com`,
  password: 'Str0ngPassword!',
  fullName: 'Portfolio Owner',
};
const tester = {
  email: `e2e-portfolio-tester-${unique}@example.com`,
  password: 'Str0ngPassword!',
  fullName: 'Portfolio Tester',
};

test('organization analytics respects project visibility', async ({ browser }) => {
  test.setTimeout(180_000);
  const ownerPage = await (await browser.newContext({ acceptDownloads: true })).newPage();
  const testerPage = await (await browser.newContext()).newPage();
  const shellProject = ownerPage.locator('.shell__selector select', {
    has: ownerPage.locator('option', { hasText: 'WEB — Website' }),
  });

  let token = '';
  await test.step('the owner creates two projects, a release and invites a tester', async () => {
    await ownerPage.goto('/register');
    await ownerPage.getByLabel('Full name').fill(owner.fullName);
    await ownerPage.getByLabel('Email').fill(owner.email);
    await ownerPage.getByLabel('Password', { exact: true }).fill(owner.password);
    await ownerPage.getByRole('button', { name: 'Create account' }).click();
    await expect(ownerPage.getByRole('heading', { name: 'Your organizations' })).toBeVisible();
    await ownerPage.getByLabel('Name').fill(`Portfolio ${unique}`);
    await ownerPage.getByLabel('Slug').fill(`portfolio-${unique}`);
    await ownerPage.getByRole('button', { name: 'Create' }).click();
    await expect(ownerPage.getByRole('heading', { name: 'Dashboard' })).toBeVisible();

    await ownerPage.getByRole('link', { name: 'Projects', exact: true }).click();
    for (const [name, key] of [
      ['Website', 'WEB'],
      ['Operations', 'OPS'],
    ] as const) {
      await ownerPage.getByLabel('Name').fill(name);
      await ownerPage.getByLabel('Key').fill(key);
      await ownerPage.getByRole('button', { name: 'Create project' }).click();
      await expect(ownerPage.getByRole('cell', { name: key, exact: true })).toBeVisible();
    }

    await shellProject.selectOption({ label: 'WEB — Website' });
    await ownerPage.getByRole('link', { name: 'Releases', exact: true }).click();
    await ownerPage.getByLabel('Release name').fill('Spring launch');
    await ownerPage.getByLabel('Version').fill('1.0.0');
    await ownerPage.getByRole('button', { name: 'Create release' }).click();
    await expect(ownerPage.getByRole('cell', { name: 'Spring launch' })).toBeVisible();

    await ownerPage.getByRole('link', { name: 'Members' }).click();
    await ownerPage.getByLabel('Email').fill(tester.email);
    await ownerPage.getByLabel('Role', { exact: true }).selectOption('tester');
    await ownerPage.getByRole('button', { name: 'Send invitation' }).click();
    const issued = ownerPage.getByRole('status').locator('code');
    await expect(issued).toBeVisible();
    token = (await issued.textContent()) ?? '';
  });

  await test.step('the tester joins and gets access to WEB only', async () => {
    await testerPage.goto('/register');
    await testerPage.getByLabel('Full name').fill(tester.fullName);
    await testerPage.getByLabel('Email').fill(tester.email);
    await testerPage.getByLabel('Password', { exact: true }).fill(tester.password);
    await testerPage.getByRole('button', { name: 'Create account' }).click();
    await expect(testerPage.getByRole('heading', { name: 'Your organizations' })).toBeVisible();
    await testerPage.getByLabel('Invitation token').fill(token);
    await testerPage.getByRole('button', { name: 'Join' }).click();
    await expect(testerPage.getByRole('heading', { name: 'Dashboard' })).toBeVisible();

    await shellProject.selectOption({ label: 'WEB — Website' });
    await ownerPage.getByRole('link', { name: 'Project access' }).click();
    await ownerPage
      .getByLabel(`Set the project role of ${tester.email}`)
      .selectOption({ label: 'Access with their organization role' });
    await expect(ownerPage.getByRole('row', { name: new RegExp(tester.email) })).toContainText(
      'Inherited',
    );
  });

  const web = ownerPage.getByTestId('portfolio-row-WEB');
  const ops = ownerPage.getByTestId('portfolio-row-OPS');

  await test.step('the owner sees both projects, with missing data named, not zero', async () => {
    await ownerPage.getByRole('link', { name: 'Organization analytics' }).click();
    await expect(
      ownerPage.getByRole('heading', { level: 1, name: 'Organization analytics' }),
    ).toBeVisible();
    await expect(
      ownerPage.getByText('2 of 2 visible projects shown.', { exact: false }),
    ).toBeVisible();
    await expect(web.locator('.ui-badge', { hasText: 'Insufficient data' })).toBeVisible();
    await expect(web).toContainText('Spring launch');
    await expect(web).toContainText('No snapshot');
    await expect(ops).toContainText('No release');
    await expect(ownerPage.getByRole('region', { name: 'Releases' })).toContainText(
      'Spring launch',
    );
  });

  await test.step('the history worker fills the metrics in', async () => {
    await expect(async () => {
      await ownerPage.reload();
      await expect(web).toContainText('Metrics as of', { timeout: 2_000 });
      await expect(ops).toContainText('Metrics as of', { timeout: 2_000 });
    }).toPass({ timeout: 90_000 });
    await expect(web).toContainText('0 of 5 verdicts needed');
    await expect(web).toContainText('Not enough data (0/5)');
  });

  await test.step('a filter narrows the table and the CSV alike', async () => {
    await ownerPage.getByLabel('Readiness', { exact: true }).selectOption('no_release');
    await expect(web).toHaveCount(0);
    await expect(ops).toBeVisible();
    await expect(
      ownerPage.getByText('1 of 2 visible projects shown.', { exact: false }),
    ).toBeVisible();
    const download = ownerPage.waitForEvent('download');
    await ownerPage.getByRole('button', { name: 'Export CSV' }).click();
    const csv = readFileSync((await (await download).path()) ?? '', 'utf8');
    expect(csv).toContain('Project key');
    expect(csv).toContain('Operations');
    expect(csv).not.toContain('Website');
    await ownerPage.getByRole('button', { name: 'Clear filters' }).click();
    await expect(web).toBeVisible();
  });

  await test.step('the same page in Spanish', async () => {
    await ownerPage.getByRole('combobox', { name: 'Language' }).selectOption('es');
    await expect(
      ownerPage.getByRole('heading', { level: 1, name: 'Analítica de la organización' }),
    ).toBeVisible();
    await expect(ops).toContainText('Sin release');
    await expect(web).toContainText('Sin snapshot');
    await ownerPage.getByRole('combobox', { name: 'Idioma' }).selectOption('en');
  });

  await test.step('a release opens its detail page', async () => {
    await ownerPage
      .getByRole('region', { name: 'Releases' })
      .getByRole('button', { name: /Open/ })
      .click();
    await expect(ownerPage.getByRole('heading', { name: /Spring launch/ })).toBeVisible();
  });

  await test.step('the tester sees only the project they may analyse', async () => {
    await testerPage.reload();
    await testerPage.getByRole('link', { name: 'Organization analytics' }).click();
    await expect(testerPage.getByTestId('portfolio-row-WEB')).toBeVisible();
    await expect(testerPage.getByTestId('portfolio-row-OPS')).toHaveCount(0);
    await expect(
      testerPage.getByText('1 of 1 visible projects shown.', { exact: false }),
    ).toBeVisible();
    await expect(testerPage.getByRole('main')).not.toContainText('Operations');
  });
});
