import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp } from './utils/create-test-app';
import { TestAccount, TestWorkspace, createWorkspace, injector } from './utils/workspace';

/**
 * Test case review & approval (S7-F10), with the API connected as `qaflow_app` so every
 * table it reads is under Row Level Security. The owner connection only asserts.
 */
describe('Test case review & approval', () => {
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

  interface Round {
    id: string;
    version: number;
    status: string;
    submittedBy: { id: string } | null;
    reviewers: Array<{
      user: { id: string };
      decision: string;
      comment: string | null;
      removedAt: string | null;
    }>;
    comments: Array<{ body: string; author: { id: string } | null }>;
  }
  interface State {
    reviewStatus: string;
    currentVersion: number;
    approvedVersion: number | null;
    approvalOutdated: boolean;
    current: Round | null;
    history: Round[];
  }

  const ok = <T>(
    response: { statusCode: number; body: string; json: () => unknown },
    status = 200,
  ): T => {
    expect(response.statusCode, response.body).toBe(status);
    return response.json() as T;
  };
  const post = (path: string, body: object, account: TestAccount = acme.owner, workspace = acme) =>
    request('POST', path, as(account, body, workspace));
  const get = (path: string, account: TestAccount = acme.owner, workspace = acme) =>
    request('GET', path, as(account, undefined, workspace));
  const newCase = async (title: string) => {
    const suiteId = ok<{ id: string }>(
      await post('/api/v1/test-suites', { projectId: acme.projectId, name: `${title} suite` }),
      201,
    ).id;
    return ok<{ id: string; version: number }>(
      await post('/api/v1/test-cases', { suiteId, title, steps: [{ action: 'Open the cart' }] }),
      201,
    ).id;
  };
  const submit = (id: string, reviewerIds: string[], version = 1, account = acme.owner) =>
    post(
      `/api/v1/test-cases/${id}/reviews`,
      { reviewerIds, version, note: 'Please check' },
      account,
    );
  const decide = (id: string, account: TestAccount, body: object) =>
    post(`/api/v1/test-cases/${id}/reviews/current/decision`, body, account);
  const state = async (id: string, account = acme.owner) =>
    ok<State>(await get(`/api/v1/test-cases/${id}/reviews`, account));
  const audits = (summary: string) =>
    owner.auditLog.count({
      where: { organizationId: acme.organizationId, summary: { contains: summary } },
    });

  it('submits, approves unanimously and keeps the approval tied to its version', async () => {
    const [lead, lead2] = await Promise.all([
      acme.addMember('qa_lead', 'lead'),
      acme.addMember('qa_lead', 'lead2'),
    ]);
    const id = await newCase('Checkout total');
    expect((await state(id)).reviewStatus).toBe('draft');

    const candidates = ok<Array<{ id: string }>>(
      await get(`/api/v1/test-cases/${id}/reviewer-candidates`),
    ).map((user) => user.id);
    expect(candidates).toEqual(expect.arrayContaining([lead.userId, lead2.userId]));
    expect(candidates).not.toContain(acme.owner.userId);

    const submitted = ok<State>(await submit(id, [lead.userId, lead2.userId]), 201);
    expect([submitted.reviewStatus, submitted.current?.version]).toEqual(['in_review', 1]);
    expect(submitted.current?.reviewers.map((r) => r.decision)).toEqual(['pending', 'pending']);
    expect((await submit(id, [lead.userId])).statusCode).toBe(409);

    const half = ok<State>(await decide(id, lead, { decision: 'approved', version: 1 }));
    expect(half.reviewStatus).toBe('in_review');
    expect((await decide(id, lead, { decision: 'approved', version: 1 })).statusCode).toBe(409);
    const approved = ok<State>(
      await decide(id, lead2, { decision: 'approved', comment: 'Looks good', version: 1 }),
    );
    expect([approved.reviewStatus, approved.approvedVersion, approved.current]).toEqual([
      'approved',
      1,
      null,
    ]);
    expect(approved.history[0]?.status).toBe('approved');
    expect(approved.history[0]?.reviewers.find((r) => r.user.id === lead2.userId)?.comment).toBe(
      'Looks good',
    );

    const list = ok<{ data: Array<{ id: string; reviewStatus: string; approvedVersion: number }> }>(
      await get(`/api/v1/test-cases?projectId=${acme.projectId}&reviewStatus=approved`),
    ).data;
    expect(list.map((row) => [row.id, row.reviewStatus, row.approvedVersion])).toEqual([
      [id, 'approved', 1],
    ]);
    expect(
      ok<{ data: unknown[] }>(
        await get(`/api/v1/test-cases?projectId=${acme.projectId}&reviewStatus=in_review`),
      ).data,
    ).toEqual([]);
    expect(await audits('for review')).toBe(1);
    expect(await audits('Approved')).toBe(2);
  });

  it('requests changes with a comment, allows rework and re-submission', async () => {
    const lead = await acme.addMember('qa_lead', 'lead');
    const tester = await acme.addMember('tester', 'tester');
    const id = await newCase('Coupon');
    ok(await submit(id, [lead.userId]), 201);

    ok(
      await post(`/api/v1/test-cases/${id}/reviews/current/comments`, { body: 'Step 2?' }, tester),
      201,
    );
    expect((await decide(id, lead, { decision: 'changes_requested', version: 1 })).statusCode).toBe(
      400,
    );
    const rejected = ok<State>(
      await decide(id, lead, {
        decision: 'changes_requested',
        comment: 'Add the coupon code',
        version: 1,
      }),
    );
    expect(rejected.reviewStatus).toBe('changes_requested');
    expect(rejected.history[0]?.comments.map((c) => c.body)).toEqual(['Step 2?']);

    ok(
      await request(
        'PATCH',
        `/api/v1/test-cases/${id}`,
        as(acme.owner, { title: 'Coupon WELCOME10', version: 1 }),
      ),
    );
    const reworked = await state(id);
    expect([reworked.reviewStatus, reworked.currentVersion]).toEqual(['changes_requested', 2]);
    expect((await submit(id, [lead.userId], 1)).statusCode).toBe(409);
    ok(await submit(id, [lead.userId], 2), 201);
    const approved = ok<State>(await decide(id, lead, { decision: 'approved', version: 2 }));
    expect([approved.reviewStatus, approved.approvedVersion]).toEqual(['approved', 2]);
    expect(approved.history.map((round) => [round.version, round.status])).toEqual([
      [2, 'approved'],
      [1, 'changes_requested'],
    ]);
    expect(
      ok<{ data: Array<{ id: string }> }>(
        await get(`/api/v1/test-cases?projectId=${acme.projectId}&reviewStatus=changes_requested`),
      ).data,
    ).toEqual([]);
  });

  it('a new content version invalidates the approval and supersedes an open review', async () => {
    const lead = await acme.addMember('qa_lead', 'lead');
    const id = await newCase('Refund');
    ok(await submit(id, [lead.userId]), 201);
    ok(await decide(id, lead, { decision: 'approved', version: 1 }));

    ok(
      await request(
        'PUT',
        `/api/v1/test-cases/${id}/parameters`,
        as(acme.owner, {
          version: 1,
          parameters: [{ name: 'amount', type: 'string', required: true }],
          rows: [{ values: { amount: '10' } }],
        }),
      ),
    );
    const invalidated = await state(id);
    expect([
      invalidated.reviewStatus,
      invalidated.currentVersion,
      invalidated.approvedVersion,
      invalidated.approvalOutdated,
    ]).toEqual(['draft', 2, 1, true]);
    expect(invalidated.history.map((round) => round.status)).toEqual(['approved']);
    expect(await audits('invalidated its approval')).toBe(1);

    ok(await submit(id, [lead.userId], 2), 201);
    ok(
      await post(`/api/v1/test-cases/${id}/steps`, {
        version: 2,
        steps: [{ action: 'Open the order' }, { action: 'Refund it' }],
      }),
    );
    const superseded = await state(id);
    expect([superseded.reviewStatus, superseded.current, superseded.approvedVersion]).toEqual([
      'draft',
      null,
      1,
    ]);
    expect(superseded.history.map((round) => [round.version, round.status])).toEqual([
      [2, 'superseded'],
      [1, 'approved'],
    ]);
    expect(await audits('superseded its open review')).toBe(1);
    // The approval history rows are never deleted by the app role.
    expect(await owner.testCaseReview.count({ where: { testCaseId: id } })).toBe(2);
  });

  it('every content path invalidates an approval; administrative edits keep it', async () => {
    const lead = await acme.addMember('qa_lead', 'lead');
    const id = await newCase('Voucher');
    const approve = async (version: number) => {
      ok(await submit(id, [lead.userId], version), 201);
      ok(await decide(id, lead, { decision: 'approved', version }));
    };
    const reviewOf = async () => {
      const current = await state(id);
      return [current.reviewStatus, current.currentVersion, current.approvedVersion];
    };

    await approve(1);
    ok(await request('PATCH', `/api/v1/test-cases/${id}`, as(acme.owner, { tags: ['smoke'] })));
    expect(await reviewOf()).toEqual(['approved', 1, 1]);

    ok(
      await request(
        'PATCH',
        `/api/v1/test-cases/${id}`,
        as(acme.owner, { expectedResult: 'Voucher applied', version: 1 }),
      ),
    );
    expect(await reviewOf()).toEqual(['draft', 2, 1]);

    await approve(2);
    ok(
      await request(
        'PUT',
        `/api/v1/test-cases/${id}/parameters`,
        as(acme.owner, {
          version: 2,
          parameters: [{ name: 'code', type: 'string', required: true }],
          rows: [{ values: { code: 'A' } }],
        }),
      ),
    );
    expect(await reviewOf()).toEqual(['draft', 3, 2]);

    await approve(3);
    ok(
      await post(`/api/v1/test-cases/${id}/dataset/import`, {
        csv: 'code\nB\nC\n',
        version: 3,
      }),
    );
    expect(await reviewOf()).toEqual(['draft', 4, 3]);

    await approve(4);
    ok(await post(`/api/v1/test-cases/${id}/versions/1/restore`, { version: 4 }));
    expect(await reviewOf()).toEqual(['draft', 5, 4]);
    expect((await state(id)).history.map((round) => round.version)).toEqual([4, 3, 2, 1]);
    expect(await audits('invalidated its approval')).toBe(4);
  });

  it('separates duties: no self-approval, only assigned approvers decide', async () => {
    const [lead, lead2, tester, viewer] = await Promise.all([
      acme.addMember('qa_lead', 'lead'),
      acme.addMember('qa_lead', 'lead2'),
      acme.addMember('tester', 'tester'),
      acme.addMember('viewer', 'viewer'),
    ]);
    const id = await newCase('Login');
    // The owner wrote version 1: they cannot review it, whoever submits it.
    expect((await submit(id, [acme.owner.userId])).statusCode).toBe(400);
    expect((await submit(id, [acme.owner.userId], 1, lead)).statusCode).toBe(400);
    expect((await submit(id, [lead.userId], 1, lead)).statusCode).toBe(400);
    expect((await submit(id, [tester.userId])).statusCode).toBe(400);
    expect((await submit(id, [lead2.userId], 1, tester)).statusCode).toBe(403);

    ok(await submit(id, [lead2.userId], 1, lead), 201);
    expect((await decide(id, lead, { decision: 'approved', version: 1 })).statusCode).toBe(403);
    expect((await decide(id, acme.owner, { decision: 'approved', version: 1 })).statusCode).toBe(
      403,
    );
    expect((await decide(id, tester, { decision: 'approved', version: 1 })).statusCode).toBe(403);
    expect(
      (await post(`/api/v1/test-cases/${id}/reviews/current/comments`, { body: 'Hi' }, viewer))
        .statusCode,
    ).toBe(403);

    // Reassigning: lead2 out, owner cannot come in (author), lead in? no: lead submitted.
    expect(
      (
        await request(
          'PUT',
          `/api/v1/test-cases/${id}/reviews/current/reviewers`,
          as(lead, { reviewerIds: [lead.userId] }),
        )
      ).statusCode,
    ).toBe(400);
    const lead3 = await acme.addMember('qa_lead', 'lead3');
    const reassigned = ok<State>(
      await request(
        'PUT',
        `/api/v1/test-cases/${id}/reviews/current/reviewers`,
        as(lead, { reviewerIds: [lead3.userId] }),
      ),
    );
    expect(reassigned.current?.reviewers.map((r) => [r.user.id, r.removedAt === null])).toEqual([
      [lead2.userId, false],
      [lead3.userId, true],
    ]);
    expect((await decide(id, lead2, { decision: 'approved', version: 1 })).statusCode).toBe(403);
    expect(await audits('Changed the reviewers')).toBe(1);

    const withdrawn = ok<State>(
      await post(`/api/v1/test-cases/${id}/reviews/current/withdraw`, {}, lead),
    );
    expect([withdrawn.reviewStatus, withdrawn.history[0]?.status]).toEqual(['draft', 'withdrawn']);
  });

  it('rejects reviewers of another project or tenant and hides foreign cases', async () => {
    const outsider = await acme.addMember('qa_lead', 'outsider', { projectAccess: false });
    const id = await newCase('Search');
    expect((await submit(id, [outsider.userId])).statusCode).toBe(400);
    expect((await submit(id, [globex.owner.userId])).statusCode).toBe(400);
    expect((await get(`/api/v1/test-cases/${id}/reviews`, globex.owner, globex)).statusCode).toBe(
      404,
    );
    expect(
      (
        await post(
          `/api/v1/test-cases/${id}/reviews`,
          { reviewerIds: [globex.owner.userId], version: 1 },
          globex.owner,
          globex,
        )
      ).statusCode,
    ).toBe(404);
    expect((await get(`/api/v1/test-cases/${id}/reviews`, outsider)).statusCode).toBe(404);
  });

  it('refuses review actions on an archived case and on a stale version', async () => {
    const lead = await acme.addMember('qa_lead', 'lead');
    const id = await newCase('Archive me');
    expect((await submit(id, [lead.userId], 3)).statusCode).toBe(409);
    ok(await submit(id, [lead.userId]), 201);
    ok(
      await request(
        'PATCH',
        `/api/v1/test-cases/${id}`,
        as(acme.owner, { description: 'More', version: 1 }),
      ),
    );
    expect((await decide(id, lead, { decision: 'approved', version: 1 })).statusCode).toBe(409);
    ok(await post(`/api/v1/test-cases/${id}/archive`, {}));
    expect((await submit(id, [lead.userId], 2)).statusCode).toBe(409);
  });

  it('shows the review state of scoped cases in plan and cycle progress', async () => {
    const lead = await acme.addMember('qa_lead', 'lead');
    const approved = await newCase('Approved case');
    const pending = await newCase('Pending case');
    ok(await submit(approved, [lead.userId]), 201);
    ok(await decide(approved, lead, { decision: 'approved', version: 1 }));
    ok(
      await request(
        'PATCH',
        `/api/v1/test-cases/${approved}`,
        as(acme.owner, { title: 'Approved case v2', version: 1 }),
      ),
    );
    ok(await submit(pending, [lead.userId]), 201);

    const plan = ok<{ id: string }>(
      await post('/api/v1/test-plans', {
        projectId: acme.projectId,
        name: 'Review plan',
        testCaseIds: [approved, pending],
      }),
      201,
    );
    const progress = ok<{
      cases: Array<{
        testCaseId: string;
        review: { status: string; currentVersion: number; approvedVersion: number | null };
      }>;
    }>(await get(`/api/v1/test-plans/${plan.id}/progress`));
    const byId = new Map(progress.cases.map((row) => [row.testCaseId, row.review]));
    expect(byId.get(approved)).toEqual({ status: 'draft', currentVersion: 2, approvedVersion: 1 });
    expect(byId.get(pending)).toEqual({
      status: 'in_review',
      currentVersion: 1,
      approvedVersion: null,
    });
  });
});
