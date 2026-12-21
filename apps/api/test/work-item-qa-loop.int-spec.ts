import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp } from './utils/create-test-app';
import { TestAccount, TestWorkspace, createWorkspace, injector } from './utils/workspace';

/**
 * The development ↔ QA loop on a work item, with the API connected as
 * `qaflow_app` so every read runs under Row Level Security: a failed result
 * and its defect show on the item until the retest passes, and the item's
 * history is readable by the team but not by another tenant.
 */
describe('Work item QA loop', () => {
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
    app = await createTestApp({
      databaseUrl: appRoleUrl(),
      ingestion: { rateLimitMax: 10_000, maxBytes: 64 * 1024, maxTests: 50 },
    });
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
  const post = (path: string, body: object, account: TestAccount = acme.owner, workspace = acme) =>
    request('POST', path, as(account, body, workspace));
  const get = (path: string, account: TestAccount = acme.owner, workspace = acme) =>
    request('GET', path, as(account, undefined, workspace));

  interface Linked {
    testCaseId: string;
    lastResultAvailable: boolean;
    lastResult: { status: string; testRunId: string; testRunName: string } | null;
    openDefects: Array<{ id: string; key: string; status: string }>;
  }
  interface HistoryEntry {
    action: string;
    statusChange: { from: string; to: string } | null;
    actor: { id: string; fullName: string } | null;
    createdAt: string;
  }

  const story = async (title: string): Promise<string> =>
    ok<{ id: string }>(
      await post('/api/v1/work-items', {
        projectId: acme.projectId,
        type: 'story',
        title,
        status: 'ready',
      }),
      201,
    ).id;
  const testCase = async (title: string): Promise<string> => {
    const suiteId = ok<{ id: string }>(
      await post('/api/v1/test-suites', { projectId: acme.projectId, name: `Suite ${title}` }),
      201,
    ).id;
    return ok<{ id: string }>(await post('/api/v1/test-cases', { suiteId, title }), 201).id;
  };
  const execute = async (
    caseId: string,
    name: string,
    status: string,
  ): Promise<{ runId: string; resultId: string }> => {
    const runId = ok<{ id: string }>(
      await post('/api/v1/test-runs', {
        projectId: acme.projectId,
        name,
        selection: { testCaseIds: [caseId] },
      }),
      201,
    ).id;
    const [row] = ok<{ data: Array<{ id: string }> }>(
      await get(`/api/v1/test-runs/${runId}/cases`),
    ).data;
    const resultId = ok<{ id: string }>(
      await post(`/api/v1/test-runs/${runId}/cases/${row!.id}/results`, { status }),
      201,
    ).id;
    return { runId, resultId };
  };
  const linked = async (itemId: string, account: TestAccount = acme.owner): Promise<Linked> => {
    const rows = ok<Linked[]>(await get(`/api/v1/work-items/${itemId}/test-cases`, account));
    expect(rows).toHaveLength(1);
    return rows[0]!;
  };
  const setStatus = async (itemId: string, status: string): Promise<void> => {
    ok(await request('PATCH', `/api/v1/work-items/${itemId}`, as(acme.owner, { status })));
  };

  it('shows the failure and its defect on the work item until the retest passes', async () => {
    const itemId = await story('Login story');
    const caseId = await testCase('Login works');
    ok(await post(`/api/v1/work-items/${itemId}/test-cases`, { testCaseId: caseId }));
    expect(await linked(itemId)).toMatchObject({
      lastResultAvailable: true,
      lastResult: null,
      openDefects: [],
    });

    const failed = await execute(caseId, 'First pass', 'failed');
    const defect = ok<{ id: string; key: string }>(
      await post('/api/v1/defects', {
        projectId: acme.projectId,
        title: 'Login button does nothing',
        testResultId: failed.resultId,
      }),
      201,
    );
    const tester = await acme.addMember('tester');
    for (const account of [acme.owner, tester]) {
      expect(await linked(itemId, account)).toMatchObject({
        lastResult: { status: 'failed', testRunId: failed.runId, testRunName: 'First pass' },
        openDefects: [{ id: defect.id, key: defect.key, status: 'open' }],
      });
    }

    // Without testruns.read the result is withheld and flagged as such, so the
    // client cannot mistake it for a case that was never executed.
    ok(
      await request(
        'PUT',
        `/api/v1/projects/${acme.projectId}/permissions/members/${tester.userId}`,
        as(acme.owner, { overrides: [{ permission: 'testruns.read', effect: 'revoke' }] }),
      ),
    );
    expect(await linked(itemId, tester)).toMatchObject({
      lastResultAvailable: false,
      lastResult: null,
      openDefects: [{ id: defect.id }],
    });

    const retest = await execute(caseId, 'Retest', 'passed');
    expect((await linked(itemId)).lastResult).toMatchObject({
      status: 'passed',
      testRunId: retest.runId,
    });
    expect((await linked(itemId)).openDefects).toHaveLength(1);
    for (const status of ['in_progress', 'resolved', 'closed']) {
      ok(await post(`/api/v1/defects/${defect.id}/status`, { status }));
    }
    expect((await linked(itemId)).openDefects).toEqual([]);

    expect(
      (await get(`/api/v1/work-items/${itemId}/test-cases`, globex.owner, globex)).statusCode,
    ).toBe(404);
  });

  it('keeps the history of the loop readable by the team and isolated per tenant', async () => {
    const itemId = await story('Checkout story');
    for (const status of ['in_progress', 'in_review', 'in_progress', 'in_review', 'done']) {
      await setStatus(itemId, status);
    }

    const tester = await acme.addMember('tester');
    const history = ok<HistoryEntry[]>(await get(`/api/v1/work-items/${itemId}/history`, tester));
    expect(history.map((entry) => entry.statusChange)).toEqual([
      { from: 'in_review', to: 'done' },
      { from: 'in_progress', to: 'in_review' },
      { from: 'in_review', to: 'in_progress' },
      { from: 'in_progress', to: 'in_review' },
      { from: 'ready', to: 'in_progress' },
      null,
    ]);
    expect(history.at(-1)?.action).toBe('create');
    expect(history.every((entry) => entry.actor?.id === acme.owner.userId)).toBe(true);

    expect(
      (await get(`/api/v1/work-items/${itemId}/history`, globex.owner, globex)).statusCode,
    ).toBe(404);
    const auditLog = await get(`/api/v1/audit-log?entityId=${itemId}`, tester);
    expect(auditLog.statusCode).toBe(403);
  });
});
