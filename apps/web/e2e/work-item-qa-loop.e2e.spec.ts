import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

/**
 * The development ↔ QA loop on one story: planned into a sprint and moved on
 * the board, its linked case fails and raises a defect, the failure shows on
 * the story, which goes back to development; the retest passes, the story
 * ends in Done and its history survives a reload.
 */
const unique = Date.now();
const owner = {
  email: `e2e-qa-loop-${unique}@example.com`,
  password: 'Str0ngPassword!',
  fullName: 'Loop Owner',
};

const moveCard = async (page: Page, key: string, column: string): Promise<void> => {
  await page.getByRole('link', { name: 'Board', exact: true }).click();
  await page.getByLabel(`Move ${key} to column`).selectOption(column);
  await expect(
    page.getByTestId(`board-column-${column}`).getByTestId(`board-card-${key}`),
  ).toBeVisible();
};

const execute = async (page: Page, run: string, status: 'failed' | 'passed'): Promise<void> => {
  await page.getByRole('link', { name: 'Test runs' }).click();
  await page.getByLabel('Name').fill(run);
  await page.getByRole('button', { name: 'Create run' }).click();
  await page.getByRole('link', { name: run }).click();
  await page.getByRole('button', { name: 'Start run' }).click();
  await page.getByRole('button', { name: /QAL-C-1/ }).click();
  await page.getByRole('button', { name: status, exact: true }).click();
};

const openStory = async (page: Page): Promise<void> => {
  await page.getByRole('link', { name: 'Work items' }).click();
  await page.getByRole('link', { name: 'Login story' }).click();
  await expect(page.getByRole('heading', { name: /QAL-W-1/ })).toBeVisible();
};

test('a failed case sends the story back to development until the retest passes', async ({
  page,
}) => {
  await test.step('project, story, case and an active sprint', async () => {
    await page.goto('/register');
    await page.getByLabel('Full name').fill(owner.fullName);
    await page.getByLabel('Email').fill(owner.email);
    await page.getByLabel('Password', { exact: true }).fill(owner.password);
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('heading', { name: 'Your organizations' })).toBeVisible();
    await page.getByLabel('Name').fill(`QA loop ${unique}`);
    await page.getByLabel('Slug').fill(`qa-loop-${unique}`);
    await page.getByRole('button', { name: 'Create' }).click();
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();

    await page.getByRole('link', { name: 'Projects' }).click();
    await page.getByLabel('Name').fill('QA loop');
    await page.getByLabel('Key').fill('QAL');
    await page.getByRole('button', { name: 'Create project' }).click();
    await expect(page.getByRole('cell', { name: 'QAL', exact: true })).toBeVisible();

    await page.getByRole('link', { name: 'Work items' }).click();
    await page.getByLabel('Title').fill('Login story');
    await page.getByRole('button', { name: 'Add work item' }).click();
    await expect(page.getByRole('link', { name: 'Login story' })).toBeVisible();

    await page.getByRole('link', { name: 'Test cases' }).click();
    await page.getByLabel('New suite').fill('Login');
    await page.getByRole('button', { name: 'Add suite' }).click();
    await expect(page.getByRole('button', { name: /Login/ })).toBeVisible();
    await page.getByLabel('Title').fill('Log in with valid credentials');
    await page.getByRole('button', { name: 'Create case' }).click();
    await expect(page.getByRole('link', { name: 'Log in with valid credentials' })).toBeVisible();

    await page.getByRole('link', { name: 'Sprints', exact: true }).click();
    await page.getByLabel('Sprint name').fill('Sprint 1');
    await page.getByRole('button', { name: 'Create sprint' }).click();
    await page.getByRole('link', { name: 'Sprint 1' }).click();
    await page.getByLabel('Plan QAL-W-1').check();
    await page.getByRole('button', { name: 'Add to sprint' }).click();
    await page.getByRole('button', { name: 'Start sprint' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Sprint started.' })).toBeVisible();

    await openStory(page);
    await page
      .getByLabel('Link test case')
      .selectOption({ label: 'QAL-C-1 · Log in with valid credentials' });
    await page.getByRole('button', { name: 'Link test case' }).click();
    await expect(page.getByText('Not executed yet')).toBeVisible();
  });

  await test.step('development hands the story to QA and the case fails', async () => {
    await moveCard(page, 'QAL-W-1', 'in_progress');
    await moveCard(page, 'QAL-W-1', 'in_review');
    await execute(page, 'First pass', 'failed');
    await page.getByRole('button', { name: 'Raise defect' }).click();
    await page.getByRole('link', { name: 'Defects' }).click();
    await expect(page.getByRole('cell', { name: 'QAL-D-1' })).toBeVisible();
  });

  await test.step('the story shows the failure and goes back to development', async () => {
    await openStory(page);
    const cases = page.getByRole('region', { name: 'Linked test cases' });
    await expect(cases.getByText('failed', { exact: true })).toBeVisible();
    await expect(cases.getByRole('link', { name: 'First pass' })).toBeVisible();
    await expect(cases.getByText('QAL-D-1')).toBeVisible();
    await moveCard(page, 'QAL-W-1', 'in_progress');
  });

  await test.step('the fix is retested, passes and the story is done', async () => {
    await moveCard(page, 'QAL-W-1', 'in_review');
    await execute(page, 'Retest', 'passed');
    await moveCard(page, 'QAL-W-1', 'done');

    await openStory(page);
    await page.reload();
    const cases = page.getByRole('region', { name: 'Linked test cases' });
    await expect(cases.getByText('passed', { exact: true })).toBeVisible();
    await expect(cases.getByRole('link', { name: 'Retest' })).toBeVisible();
    const history = page.getByRole('list', { name: 'History', exact: true });
    await expect(
      history.getByRole('listitem').filter({ hasText: 'changed the status' }),
    ).toHaveCount(5);
    await expect(history.getByRole('listitem').first()).toContainText(/done/i);
    await expect(history.getByRole('listitem').nth(2)).toContainText(/in review/i);
    await expect(history.getByRole('listitem').nth(2)).toContainText(/in progress/i);
  });
});
