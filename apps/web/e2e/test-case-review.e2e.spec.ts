import { expect, test } from '@playwright/test';

/**
 * Test case review & approval (S7-F10): the owner writes a case and sends it
 * to a QA lead, who approves it. The list filters by review state; a content
 * edit leaves the approval on version 1 and returns the case to draft with a
 * "newer version" warning; the screens work in English and Spanish. The
 * separation-of-duties and stale-version rules are covered by integration tests.
 */
const unique = Date.now();
const owner = {
  email: `e2e-tcr-owner-${unique}@example.com`,
  password: 'Str0ngPassword!',
  fullName: 'Case Author',
};
const lead = {
  email: `e2e-tcr-lead-${unique}@example.com`,
  password: 'Str0ngPassword!',
  fullName: 'Case Approver',
};

test('a case is sent for review, approved, and a new version invalidates the approval', async ({
  browser,
}) => {
  const ownerPage = await (await browser.newContext()).newPage();
  const leadPage = await (await browser.newContext()).newPage();
  let caseUrl = '';

  await test.step('the owner sets up a project, a case and a QA lead', async () => {
    await ownerPage.goto('/register');
    await ownerPage.getByLabel('Full name').fill(owner.fullName);
    await ownerPage.getByLabel('Email').fill(owner.email);
    await ownerPage.getByLabel('Password', { exact: true }).fill(owner.password);
    await ownerPage.getByRole('button', { name: 'Create account' }).click();
    await expect(ownerPage.getByRole('heading', { name: 'Your organizations' })).toBeVisible();
    await ownerPage.getByLabel('Name').fill(`Case reviews ${unique}`);
    await ownerPage.getByLabel('Slug').fill(`case-reviews-${unique}`);
    await ownerPage.getByRole('button', { name: 'Create' }).click();
    await expect(ownerPage.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
    await ownerPage.getByRole('link', { name: 'Projects' }).click();
    await ownerPage.getByLabel('Name').fill('Reviewed cases');
    await ownerPage.getByLabel('Key').fill('TCR');
    await ownerPage.getByRole('button', { name: 'Create project' }).click();
    await expect(ownerPage.getByRole('cell', { name: 'TCR', exact: true })).toBeVisible();

    await ownerPage.getByRole('link', { name: 'Members' }).click();
    await ownerPage.getByLabel('Email').fill(lead.email);
    await ownerPage.getByLabel('Role', { exact: true }).selectOption('qa_lead');
    await ownerPage.getByRole('button', { name: 'Send invitation' }).click();
    const issued = ownerPage.getByRole('status').locator('code');
    await expect(issued).toBeVisible();
    const token = (await issued.textContent()) ?? '';

    await leadPage.goto('/register');
    await leadPage.getByLabel('Full name').fill(lead.fullName);
    await leadPage.getByLabel('Email').fill(lead.email);
    await leadPage.getByLabel('Password', { exact: true }).fill(lead.password);
    await leadPage.getByRole('button', { name: 'Create account' }).click();
    await expect(leadPage.getByRole('heading', { name: 'Your organizations' })).toBeVisible();
    await leadPage.getByLabel('Invitation token').fill(token);
    await leadPage.getByRole('button', { name: 'Join' }).click();
    await expect(leadPage.getByRole('heading', { name: 'Dashboard' })).toBeVisible();

    await ownerPage.getByRole('link', { name: 'Project access' }).click();
    await ownerPage
      .getByLabel(`Set the project role of ${lead.email}`)
      .selectOption({ label: 'Access with their organization role' });
    await expect(ownerPage.getByRole('row', { name: new RegExp(lead.email) })).toContainText(
      'Inherited',
    );

    await ownerPage.getByRole('link', { name: 'Test cases' }).click();
    await ownerPage.getByLabel('New suite').fill('Checkout');
    await ownerPage.getByRole('button', { name: 'Add suite' }).click();
    await expect(ownerPage.getByRole('button', { name: /Checkout/ })).toBeVisible();
    await ownerPage.getByLabel('Title').fill('Pay with a card');
    await ownerPage.getByRole('button', { name: 'Create case' }).click();
    const row = ownerPage.getByRole('row', { name: /Pay with a card/ });
    await expect(row.getByTestId('review-badge')).toContainText('Draft');
    await ownerPage.getByRole('link', { name: 'Pay with a card' }).click();
    await expect(ownerPage.getByRole('heading', { name: 'Review & approval' })).toBeVisible();
    caseUrl = ownerPage.url();
  });

  await test.step('the owner sends version 1 for review and cannot approve it', async () => {
    const review = ownerPage.getByTestId('case-review');
    await expect(review.getByText('No version approved yet.', { exact: false })).toBeVisible();
    await review.getByRole('checkbox', { name: lead.fullName }).check();
    await review.getByLabel('Note for reviewers (optional)').fill('Ready');
    await review.getByRole('button', { name: 'Send for review' }).click();
    await expect(review.getByTestId('review-current')).toContainText('Reviewed version: v1');
    await expect(review.getByTestId(`case-reviewer-${lead.fullName}`)).toContainText('Pending');
    await expect(review.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  });

  await test.step('the QA lead approves it', async () => {
    await leadPage.goto(caseUrl);
    const review = leadPage.getByTestId('case-review');
    await review.getByRole('button', { name: 'Approve' }).click();
    await expect(review.locator('.ui-badge', { hasText: 'Approved' }).first()).toBeVisible();
    await expect(review.getByText(/Approved version: v1/)).toBeVisible();
    await expect(review.getByTestId('review-history')).toContainText(`${lead.fullName}: Approved`);
  });

  await test.step('the list filters by review state', async () => {
    await ownerPage.getByRole('link', { name: 'Test cases' }).click();
    await ownerPage.getByLabel('Review status').selectOption('approved');
    await expect(
      ownerPage.getByRole('row', { name: /Pay with a card/ }).getByTestId('review-badge'),
    ).toContainText('Approved');
    await ownerPage.getByLabel('Review status').selectOption('in_review');
    await expect(ownerPage.getByRole('link', { name: 'Pay with a card' })).toHaveCount(0);
    await ownerPage.getByLabel('Review status').selectOption('');
  });

  await test.step('a content edit creates version 2 and requires a new approval', async () => {
    await ownerPage.goto(caseUrl);
    await ownerPage.getByLabel('Title', { exact: true }).fill('Pay with a saved card');
    await ownerPage.getByRole('button', { name: 'Save case' }).click();
    await expect(ownerPage.getByText('Saved as version 2.')).toBeVisible();
    const review = ownerPage.getByTestId('case-review');
    await expect(review.getByText('Newer version than approved (v1)').first()).toBeVisible();
    await expect(review.locator('.ui-badge', { hasText: 'Draft' })).toBeVisible();
    await expect(review.getByTestId('review-history')).toContainText('Approved');
    await expect(review.getByRole('button', { name: 'Send for review' })).toBeVisible();
  });

  await test.step('the same panel in Spanish', async () => {
    await ownerPage.getByRole('combobox', { name: 'Language' }).selectOption('es');
    const review = ownerPage.getByTestId('case-review');
    await expect(review.getByRole('heading', { name: 'Revisión y aprobación' })).toBeVisible();
    await expect(review.getByText('Versión más nueva que la aprobada (v1)').first()).toBeVisible();
    await expect(review.getByRole('button', { name: 'Enviar a revisión' })).toBeVisible();
    await expect(review.getByRole('heading', { name: 'Histórico de decisiones' })).toBeVisible();
    await ownerPage.getByRole('combobox', { name: 'Idioma' }).selectOption('en');
  });
});
