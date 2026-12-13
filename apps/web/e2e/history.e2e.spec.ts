import { expect, test } from '@playwright/test';

/**
 * Historical snapshots and trends (S8-F2): a manual readiness snapshot of an
 * open release, the automatic snapshot on publication, the frozen printable
 * snapshot, the "Coverage gap trend" and "Quality trend" cards, in English and
 * Spanish. Snapshot rules, gap events and trends are covered by the
 * integration suite.
 */
const unique = Date.now();
const owner = {
  email: `e2e-history-owner-${unique}@example.com`,
  password: 'Str0ngPassword!',
  fullName: 'History Owner',
};

test('readiness snapshots, coverage gap trend and quality trend', async ({ page }) => {
  await test.step('the owner sets up a project and a release', async () => {
    await page.goto('/register');
    await page.getByLabel('Full name').fill(owner.fullName);
    await page.getByLabel('Email').fill(owner.email);
    await page.getByLabel('Password', { exact: true }).fill(owner.password);
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('heading', { name: 'Your organizations' })).toBeVisible();
    await page.getByLabel('Name').fill(`History ${unique}`);
    await page.getByLabel('Slug').fill(`history-${unique}`);
    await page.getByRole('button', { name: 'Create' }).click();
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();

    await page.getByRole('link', { name: 'Projects' }).click();
    await page.getByLabel('Name').fill('History');
    await page.getByLabel('Key').fill('HIS');
    await page.getByRole('button', { name: 'Create project' }).click();
    await expect(page.getByRole('cell', { name: 'HIS', exact: true })).toBeVisible();

    await page.getByRole('link', { name: 'Releases', exact: true }).click();
    await page.getByLabel('Release name').fill('Autumn launch');
    await page.getByLabel('Version').fill('3.1.0');
    await page.getByRole('button', { name: 'Create release' }).click();
    await page.getByRole('link', { name: 'Autumn launch' }).click();
    await expect(page.getByRole('heading', { name: 'Autumn launch · 3.1.0' })).toBeVisible();
  });

  const snapshots = page.getByTestId('readiness-snapshots');

  await test.step('an open release is captured on demand', async () => {
    await expect(snapshots.getByText('No snapshot captured yet.')).toBeVisible();
    await page.getByRole('button', { name: 'Start release' }).click();
    await snapshots.getByRole('button', { name: 'Capture snapshot' }).click();
    await expect(snapshots.getByText('Snapshot captured.')).toBeVisible();
    const manual = snapshots.getByTestId('snapshot-manual');
    await expect(manual).toHaveCount(1);
    await expect(manual.getByText('Manual')).toBeVisible();
    await expect(manual.getByText('INSUFFICIENT DATA')).toBeVisible();
  });

  await test.step('publishing the release stores its snapshot', async () => {
    await page.getByRole('button', { name: 'Mark as released' }).click();
    const published = snapshots.getByTestId('snapshot-released');
    await expect(published).toHaveCount(1);
    await expect(published.getByText('Publication')).toBeVisible();
    await expect(snapshots.getByRole('button', { name: 'Capture snapshot' })).toHaveCount(0);
  });

  await test.step('the same list in Spanish', async () => {
    await page.getByRole('combobox', { name: 'Language' }).selectOption('es');
    await expect(
      snapshots.getByRole('heading', { name: 'Snapshots de preparación' }),
    ).toBeVisible();
    await expect(snapshots.getByTestId('snapshot-released').getByText('Publicación')).toBeVisible();
    await page.getByRole('combobox', { name: 'Idioma' }).selectOption('en');
  });

  await test.step('the printable snapshot is frozen with its configuration', async () => {
    const href = await snapshots
      .getByTestId('snapshot-released')
      .getByRole('link', { name: 'Open report' })
      .getAttribute('href');
    expect(href).toMatch(/^\/print\/releases\/.+\/readiness\?snapshot=.+$/);
    await page.goto(href ?? '');
    await expect(
      page.getByRole('heading', { name: 'Readiness snapshot: Autumn launch · 3.1.0' }),
    ).toBeVisible();
    await expect(page.getByTestId('snapshot-frozen')).toContainText(
      `Publication snapshot captured`,
    );
    await expect(page.getByTestId('snapshot-frozen')).toContainText(owner.fullName);
    await expect(page.getByTestId('snapshot-settings')).toContainText(
      'Recent execution window: 30 days',
    );
    await expect(page.getByText('INSUFFICIENT DATA')).toBeVisible();
    await page.goBack();
  });

  await test.step('coverage gaps and QA metrics show their trends', async () => {
    await page.getByRole('link', { name: 'Coverage gaps' }).click();
    await expect(page.getByRole('heading', { name: 'Coverage gap trend' })).toBeVisible();
    await page.getByRole('link', { name: 'QA metrics' }).click();
    await expect(page.getByRole('heading', { name: 'QA metrics', level: 1 })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Quality trend' })).toBeVisible();
    await page.getByRole('combobox', { name: 'Language' }).selectOption('es');
    await expect(page.getByRole('heading', { name: 'Tendencia de calidad' })).toBeVisible();
    await page.getByRole('combobox', { name: 'Idioma' }).selectOption('en');
  });
});
