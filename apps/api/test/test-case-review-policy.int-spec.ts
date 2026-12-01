import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { NotificationsService } from '../src/modules/notifications/notifications.service';
import { createTestApp } from './utils/create-test-app';
import { TestAccount, TestWorkspace, createWorkspace, injector } from './utils/workspace';

/**
 * Review policy (S7-F10 debt): `review_required` enforcement in plans, cycles
 * and runs, N-of-M approvals, the explicit self-approval policy, review
 * notifications and the risk/readiness signals. The API connects as
 * `qaflow_app`, so every table is under Row Level Security.
 */
describe('Test case review policy', () => {
  let app: NestFastifyApplication;
  let owner: PrismaClient;
  let acme: TestWorkspace;
  let globex: TestWorkspace;

  const request = injector(() => app);

  const ownerUrl = (): string =>
    process.env['TEST_DATABASE_URL'] ??
    'postgresql://qaflow:qaflow@localhost:5433/qa_flow_hub_test?schema=public';

  const appRoleUrl = (): string => {
    const url = new URL(ownerUrl());
    url.username = 'qaflow_app';
    url.password = process.env['TEST_APP_DATABASE_PASSWORD'] ?? 'qaflow_app_test';
    return url.toString();
  };

  const truncate = async (): Promise<void> => {
    const tables = await owner.$queryRaw<Array<{ tablename: string }>>`
      SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'
    `;
    const list = tables.map((row) => `"${row.tablename}"`).join(', ');
    await owner.$executeRawUnsafe(`ALTER TABLE "audit_logs" DISABLE TRIGGER USER`);
    try {
      await owner.$executeRawUnsafe(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
    } finally {
      await owner.$executeRawUnsafe(`ALTER TABLE "audit_logs" ENABLE TRIGGER USER`);
    }
  };

  const as = (account: TestAccount, payload?: object, workspace: TestWorkspace = acme) => ({
    ...(payload === undefined ? {} : { payload }),
    token: account.accessToken,
    organizationId: workspace.organizationId,
  });

  beforeAll(async () => {
    owner = new PrismaClient({ datasources: { db: { url: ownerUrl() } } });
    app = await createTestApp({ databaseUrl: appRoleUrl() });
  });

  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });

  beforeEach(async () => {
    await truncate();
    acme = await createWorkspace(app, { emailPrefix: 'acme-owner', slug: 'acme' });
    globex = await createWorkspace(app, {
      emailPrefix: 'globex-owner',
      slug: 'globex',
      projectKey: 'GLX',
    });
  });

  const ok = <T>(
    response: { statusCode: number; body: string; json: () => unknown },
    status = 200,
  ): T => {
    expect(response.statusCode, response.body).toBe(status);
    return response.json() as T;
  };
  const refused = (response: {
    statusCode: number;
    body: string;
    json: () => unknown;
  }): { code: string; details?: Array<{ path: string; message: string }> } => {
    expect(response.statusCode, response.body).toBe(409);
    return (
      response.json() as {
        error: { code: string; details?: Array<{ path: string; message: string }> };
      }
    ).error;
  };
  const post = (path: string, body: object, account: TestAccount = acme.owner, workspace = acme) =>
    request('POST', path, as(account, body, workspace));
  const get = (path: string, account: TestAccount = acme.owner, workspace = acme) =>
    request('GET', path, as(account, undefined, workspace));
  const policy = (body: object, account: TestAccount = acme.owner, workspace = acme) =>
    request(
      'PUT',
      '/api/v1/test-case-review-settings',
      as(account, { projectId: workspace.projectId, ...body }, workspace),
    );
  const requireReview = async (extra: object = {}) =>
    ok(
      await policy({
        reviewRequired: true,
        approvalMode: 'unanimous',
        requiredApprovals: 1,
        ...extra,
      }),
    );
  let suiteId = '';
  const newCase = async (title: string) => {
    if (suiteId === '') {
      suiteId = ok<{ id: string }>(
        await post('/api/v1/test-suites', { projectId: acme.projectId, name: 'Policy suite' }),
        201,
      ).id;
    }
    return ok<{ id: string; key: string }>(
      await post('/api/v1/test-cases', { suiteId, title, steps: [{ action: 'Open the cart' }] }),
      201,
    );
  };
  const submit = (id: string, reviewerIds: string[], version = 1, account = acme.owner) =>
    post(`/api/v1/test-cases/${id}/reviews`, { reviewerIds, version }, account);
  const decide = (id: string, account: TestAccount, body: object) =>
    post(`/api/v1/test-cases/${id}/reviews/current/decision`, body, account);
  const approve = async (id: string, lead: TestAccount, version = 1) => {
    ok(await submit(id, [lead.userId], version), 201);
    ok(await decide(id, lead, { decision: 'approved', version }));
  };
  const reviewStatus = async (id: string) =>
    ok<{
      reviewStatus: string;
      current: { requiredApprovals: number; approvalMode: string } | null;
    }>(await get(`/api/v1/test-cases/${id}/reviews`));
  const createPlan = (name: string, testCaseIds: string[]) =>
    post('/api/v1/test-plans', { projectId: acme.projectId, name, testCaseIds });
  const run = async (name: string, testCaseIds: string[], releaseId?: string) =>
    ok<{ id: string }>(
      await post('/api/v1/test-runs', {
        projectId: acme.projectId,
        name,
        selection: { testCaseIds },
        ...(releaseId === undefined ? {} : { releaseId }),
      }),
      201,
    ).id;

  beforeEach(() => {
    suiteId = '';
  });

  it('keeps every existing behaviour while review is not required (the default)', async () => {
    const settings = ok<{ reviewRequired: boolean; approvalMode: string; customized: boolean }>(
      await get(`/api/v1/test-case-review-settings?projectId=${acme.projectId}`),
    );
    expect(settings).toMatchObject({
      reviewRequired: false,
      approvalMode: 'unanimous',
      requiredApprovals: 1,
      selfApproval: 'forbidden',
      customized: false,
    });
    const draft = await newCase('Draft case');
    const plan = ok<{ id: string }>(await createPlan('Legacy plan', [draft.id]), 201);
    ok(await post(`/api/v1/test-plans/${plan.id}/start`, {}));
    const cycle = ok<{ id: string }>(
      await post('/api/v1/test-cycles', { testPlanId: plan.id, name: 'Legacy cycle' }),
      201,
    );
    ok(await post(`/api/v1/test-cycles/${cycle.id}/start`, {}));
    const runId = await run('Legacy run', [draft.id]);
    ok(await post(`/api/v1/test-plans/${plan.id}/runs`, { testRunId: runId }));
    ok(await post(`/api/v1/test-runs/${runId}/start`, {}));
  });

  it('enforces review_required on plans, cycles and plan runs with a structured error', async () => {
    const lead = await acme.addMember('qa_lead', 'lead');
    const draft = await newCase('Draft case');
    const inReview = await newCase('Case in review');
    const approved = await newCase('Approved case');
    const legacy = ok<{ id: string }>(
      await createPlan('Planned before the policy', [draft.id]),
      201,
    );
    const standalone = await run('Standalone run', [draft.id]);

    await requireReview();
    expect(await owner.auditLog.count({ where: { entityType: 'TestCaseReviewSetting' } })).toBe(1);
    ok(await submit(inReview.id, [lead.userId]), 201);
    await approve(approved.id, lead);

    const error = refused(await createPlan('Controlled plan', [draft.id, inReview.id]));
    expect(error.code).toBe('TEST_CASE_NOT_APPROVED');
    expect(error.details?.map((detail) => detail.path)).toEqual([inReview.key, draft.key].sort());
    const plan = ok<{ id: string }>(await createPlan('Controlled plan', [approved.id]), 201);
    expect(
      refused(
        await request(
          'PATCH',
          `/api/v1/test-plans/${plan.id}`,
          as(acme.owner, { testCaseIds: [approved.id, draft.id] }),
        ),
      ).code,
    ).toBe('TEST_CASE_NOT_APPROVED');

    // The plan made before the policy keeps its scope but cannot start with it.
    ok(
      await request(
        'PATCH',
        `/api/v1/test-plans/${legacy.id}`,
        as(acme.owner, { description: 'still editable' }),
      ),
    );
    expect(refused(await post(`/api/v1/test-plans/${legacy.id}/start`, {})).code).toBe(
      'TEST_CASE_NOT_APPROVED',
    );

    // A newer version than the approved one blocks again until it is approved.
    ok(
      await request(
        'PATCH',
        `/api/v1/test-cases/${approved.id}`,
        as(acme.owner, { title: 'Approved case, reworded', version: 1 }),
      ),
    );
    expect(refused(await post(`/api/v1/test-plans/${plan.id}/start`, {})).code).toBe(
      'TEST_CASE_NOT_APPROVED',
    );
    await approve(approved.id, lead, 2);
    ok(await post(`/api/v1/test-plans/${plan.id}/start`, {}));

    const cycle = ok<{ id: string }>(
      await post('/api/v1/test-cycles', { testPlanId: plan.id, name: 'Cycle 1' }),
      201,
    );
    ok(
      await request(
        'PATCH',
        `/api/v1/test-cases/${approved.id}`,
        as(acme.owner, { title: 'Approved case, third wording', version: 2 }),
      ),
    );
    expect(refused(await post(`/api/v1/test-cycles/${cycle.id}/start`, {})).code).toBe(
      'TEST_CASE_NOT_APPROVED',
    );
    await approve(approved.id, lead, 3);
    ok(await post(`/api/v1/test-cycles/${cycle.id}/start`, {}));

    // Runs: a standalone run stays uncontrolled; joining a plan or cycle is checked.
    ok(await post(`/api/v1/test-runs/${standalone}/start`, {}));
    expect(
      refused(await post(`/api/v1/test-plans/${plan.id}/runs`, { testRunId: standalone })).code,
    ).toBe('TEST_CASE_NOT_APPROVED');
    expect(
      refused(await post(`/api/v1/test-cycles/${cycle.id}/runs`, { testRunId: standalone })).code,
    ).toBe('TEST_CASE_NOT_APPROVED');
    const planRun = await run('Plan run', [approved.id]);
    ok(await post(`/api/v1/test-cycles/${cycle.id}/runs`, { testRunId: planRun }));
    expect(
      refused(
        await post(`/api/v1/test-runs/${planRun}/cases`, {
          selection: { testCaseIds: [draft.id] },
        }),
      ).code,
    ).toBe('TEST_CASE_NOT_APPROVED');
    ok(await post(`/api/v1/test-runs/${planRun}/start`, {}));
  });

  it('refuses a run of a plan to start when a case got a newer version', async () => {
    const lead = await acme.addMember('qa_lead', 'lead');
    const testCase = await newCase('Login');
    await requireReview();
    await approve(testCase.id, lead);
    const plan = ok<{ id: string }>(await createPlan('Login plan', [testCase.id]), 201);
    const runId = await run('Login run', [testCase.id]);
    ok(await post(`/api/v1/test-plans/${plan.id}/runs`, { testRunId: runId }));
    ok(
      await request(
        'PATCH',
        `/api/v1/test-cases/${testCase.id}`,
        as(acme.owner, { title: 'Login with SSO', version: 1 }),
      ),
    );
    expect(refused(await post(`/api/v1/test-runs/${runId}/start`, {})).code).toBe(
      'TEST_CASE_NOT_APPROVED',
    );
  });

  it('closes a round with N of M approvals, keeps unanimity as default and snapshots the policy', async () => {
    const [a, b, c] = [
      await acme.addMember('qa_lead', 'lead-a'),
      await acme.addMember('qa_lead', 'lead-b'),
      await acme.addMember('qa_lead', 'lead-c'),
    ];
    const unanimous = await newCase('Unanimous case');
    ok(await submit(unanimous.id, [a.userId, b.userId]), 201);
    expect(
      (await policy({ reviewRequired: false, approvalMode: 'minimum', requiredApprovals: 2 }))
        .statusCode,
    ).toBe(200);
    ok(await decide(unanimous.id, a, { decision: 'approved', version: 1 }));
    // Submitted under unanimity: the later policy change does not apply to it.
    expect(await reviewStatus(unanimous.id)).toMatchObject({
      reviewStatus: 'in_review',
      current: { approvalMode: 'unanimous' },
    });
    ok(await decide(unanimous.id, b, { decision: 'approved', version: 1 }));
    expect((await reviewStatus(unanimous.id)).reviewStatus).toBe('approved');

    const twoOfThree = await newCase('Two of three');
    expect((await submit(twoOfThree.id, [a.userId])).statusCode).toBe(400);
    ok(await submit(twoOfThree.id, [a.userId, b.userId, c.userId]), 201);
    expect((await reviewStatus(twoOfThree.id)).current).toMatchObject({
      approvalMode: 'minimum',
      requiredApprovals: 2,
    });
    expect(
      (
        await request(
          'PUT',
          `/api/v1/test-cases/${twoOfThree.id}/reviews/current/reviewers`,
          as(acme.owner, { reviewerIds: [a.userId] }),
        )
      ).statusCode,
    ).toBe(400);
    ok(await decide(twoOfThree.id, a, { decision: 'approved', version: 1 }));
    expect((await reviewStatus(twoOfThree.id)).reviewStatus).toBe('in_review');
    ok(await decide(twoOfThree.id, b, { decision: 'approved', version: 1 }));
    expect((await reviewStatus(twoOfThree.id)).reviewStatus).toBe('approved');

    // Self-approval stays forbidden under any approval rule.
    const own = await newCase('Own case');
    expect((await submit(own.id, [acme.owner.userId, a.userId])).statusCode).toBe(400);
  });

  it('validates the policy and guards it with permissions and tenancy', async () => {
    const lead = await acme.addMember('qa_lead', 'lead');
    const tester = await acme.addMember('tester', 'tester');
    const base = { reviewRequired: true, approvalMode: 'minimum', requiredApprovals: 2 };
    expect((await policy({ ...base, requiredApprovals: 11 })).statusCode).toBe(400);
    expect((await policy({ ...base, requiredApprovals: 0 })).statusCode).toBe(400);
    expect((await policy({ ...base, approvalMode: 'majority' })).statusCode).toBe(400);
    expect((await policy({ ...base, selfApproval: 'allowed' })).statusCode).toBe(400);
    expect((await policy(base, lead)).statusCode).toBe(403);
    expect((await policy(base, tester)).statusCode).toBe(403);
    ok(await get(`/api/v1/test-case-review-settings?projectId=${acme.projectId}`, tester));
    expect(
      (
        await request(
          'PUT',
          '/api/v1/test-case-review-settings',
          as(globex.owner, { projectId: acme.projectId, ...base }, globex),
        )
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await get(
          `/api/v1/test-case-review-settings?projectId=${acme.projectId}`,
          globex.owner,
          globex,
        )
      ).statusCode,
    ).toBe(404);
    ok(await policy(base));
    // Another tenant keeps its own default.
    expect(
      ok<{ reviewRequired: boolean }>(
        await get(
          `/api/v1/test-case-review-settings?projectId=${globex.projectId}`,
          globex.owner,
          globex,
        ),
      ).reviewRequired,
    ).toBe(false);
  });

  it('notifies reviewers on submission and the submitter when the round closes', async () => {
    const lead = await acme.addMember('qa_lead', 'lead');
    const lead2 = await acme.addMember('qa_lead', 'lead2');
    const rows = (type: string) =>
      owner.notification.findMany({
        where: { type: type as never },
        orderBy: { createdAt: 'asc' },
      });

    const first = await newCase('Notify changes');
    ok(await submit(first.id, [lead.userId, lead2.userId]), 201);
    const requested = await rows('test_case_review_requested');
    expect(requested.map((row) => row.recipientUserId).sort()).toEqual(
      [lead.userId, lead2.userId].sort(),
    );
    expect(requested[0]?.metadata).toMatchObject({
      entityType: 'test_case',
      entityId: first.id,
      projectId: acme.projectId,
    });
    ok(
      await decide(first.id, lead, {
        decision: 'changes_requested',
        comment: 'Add the voucher step',
        version: 1,
      }),
    );
    const changes = await rows('test_case_review_changes_requested');
    expect(changes.map((row) => row.recipientUserId)).toEqual([acme.owner.userId]);
    expect(changes[0]?.subject).toContain('Changes requested');

    // A reviewer who opted out of review mail is skipped, never silently dropped.
    ok(
      await request(
        'PATCH',
        '/api/v1/notifications/preferences',
        as(lead2, { testCaseReviews: false }),
      ),
    );
    const second = await newCase('Notify approval');
    ok(await submit(second.id, [lead.userId, lead2.userId]), 201);
    ok(await decide(second.id, lead, { decision: 'approved', version: 1 }));
    ok(await decide(second.id, lead2, { decision: 'approved', version: 1 }));
    const approvedRows = await rows('test_case_review_approved');
    expect(approvedRows.map((row) => row.recipientUserId)).toEqual([acme.owner.userId]);
    await app.get(NotificationsService).drainOutbox();
    const optedOut = (await rows('test_case_review_requested')).filter(
      (row) => row.recipientUserId === lead2.userId,
    );
    expect(optedOut.at(-1)).toMatchObject({ status: 'skipped', skipReason: 'category_disabled' });
    // Nothing leaks to the other tenant.
    expect(
      await owner.notification.count({ where: { organizationId: globex.organizationId } }),
    ).toBe(0);
  });

  it('adds review as a 0-point risk signal and, when required, as readiness warnings', async () => {
    const lead = await acme.addMember('qa_lead', 'lead');
    const risky = await newCase('Critical checkout');
    ok(
      await request(
        'PUT',
        `/api/v1/risk/test_case/${risky.id}`,
        as(acme.owner, { manualLevel: 'critical' }),
      ),
    );
    const before = ok<{ score: number; review: Record<string, unknown> }>(
      await get(`/api/v1/risk/test_case/${risky.id}`),
    );
    expect(before.review).toMatchObject({
      reviewStatus: 'draft',
      approved: false,
      outdated: false,
      operational: true,
    });

    const releaseId = ok<{ id: string }>(
      await post('/api/v1/releases', { projectId: acme.projectId, name: 'R 1', version: '1.0.0' }),
      201,
    ).id;
    await run('Release run', [risky.id], releaseId);
    interface Readiness {
      warnings: Array<{ code: string; count: number }>;
      metrics: { review: { notApproved: number; highRiskNotApproved: number } | null };
    }
    const optional = ok<Readiness>(await get(`/api/v1/releases/${releaseId}/readiness`));
    expect(optional.metrics.review).toBeNull();
    expect(optional.warnings.map((w) => w.code)).not.toContain('cases_not_approved');

    await requireReview();
    const required = ok<Readiness>(await get(`/api/v1/releases/${releaseId}/readiness`));
    expect(required.metrics.review).toMatchObject({ notApproved: 1, highRiskNotApproved: 1 });
    expect(required.warnings.map((w) => w.code)).toEqual(
      expect.arrayContaining(['cases_not_approved', 'high_risk_not_approved']),
    );

    await approve(risky.id, lead);
    const after = ok<{ score: number; review: Record<string, unknown> }>(
      await get(`/api/v1/risk/test_case/${risky.id}`),
    );
    expect(after.review).toMatchObject({ approved: true, operational: false });
    expect(after.score).toBe(before.score);
    const approvedView = ok<Readiness>(await get(`/api/v1/releases/${releaseId}/readiness`));
    expect(approvedView.warnings.map((w) => w.code)).not.toContain('cases_not_approved');
  });
});
