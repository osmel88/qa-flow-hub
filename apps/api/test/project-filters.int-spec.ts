import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp } from './utils/create-test-app';
import { TestAccount, TestWorkspace, createWorkspace, injector } from './utils/workspace';

/**
 * Project list filters by status, recorded creator and inclusive creation
 * dates, with the API connected as `qaflow_app` so every read runs under Row
 * Level Security: each filter alone, all together, project visibility and
 * tenant isolation, and projects whose creator was never recorded.
 */
describe('Project list filters', () => {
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

  const keysOf = async (
    query: string,
    account: TestAccount = acme.owner,
    workspace: TestWorkspace = acme,
  ): Promise<string[]> =>
    ok<{ data: Array<{ key: string }> }>(await get(`/api/v1/projects?${query}`, account, workspace))
      .data.map((project) => project.key)
      .sort();

  const setup = async () => {
    const admin = await acme.addMember('organization_admin');
    const adminProject = ok<{ id: string }>(
      await request('POST', '/api/v1/projects', as(admin, { name: 'Admin app', key: 'ADM' })),
      201,
    );
    const legacy = ok<{ id: string }>(
      await post('/api/v1/projects', { name: 'Legacy app', key: 'OLD' }),
      201,
    );
    // The first project is created at the very start of March and the admin's
    // at its very last millisecond, to prove both bounds are inclusive. The
    // legacy project predates creator tracking: no creator was recorded.
    await owner.project.update({
      where: { id: acme.projectId },
      data: { createdAt: new Date('2026-03-01T00:00:00.000Z') },
    });
    await owner.project.update({
      where: { id: adminProject.id },
      data: { createdAt: new Date('2026-03-31T23:59:59.999Z') },
    });
    await owner.project.update({
      where: { id: legacy.id },
      data: { createdAt: new Date('2026-01-15T12:00:00.000Z'), createdById: null },
    });
    ok(await post(`/api/v1/projects/${legacy.id}/archive`, {}));
    const defaultKey = ok<{ key: string }>(await get(`/api/v1/projects/${acme.projectId}`)).key;
    return { admin, defaultKey, adminProjectId: adminProject.id, legacyId: legacy.id };
  };

  const march = 'createdFrom=2026-03-01T00:00:00.000Z&createdTo=2026-03-31T23:59:59.999Z';

  it('records the creator and filters by each criterion alone', async () => {
    const { admin, defaultKey } = await setup();

    const projects = ok<{
      data: Array<{ key: string; createdBy: { id: string; fullName: string } | null }>;
    }>(await get('/api/v1/projects')).data;
    const creatorOf = (key: string) => projects.find((project) => project.key === key)?.createdBy;
    expect(creatorOf(defaultKey)?.id).toBe(acme.owner.userId);
    expect(creatorOf('ADM')?.id).toBe(admin.userId);
    expect(creatorOf('OLD')).toBeNull();

    expect(await keysOf('status=archived')).toEqual(['OLD']);
    expect(await keysOf('status=active')).toEqual(['ADM', defaultKey].sort());
    expect(await keysOf(`createdById=${admin.userId}`)).toEqual(['ADM']);
    // A project without a recorded creator never matches a creator.
    expect(await keysOf(`createdById=${acme.owner.userId}`)).toEqual([defaultKey]);
    expect(await keysOf(march)).toEqual(['ADM', defaultKey].sort());
    expect(await keysOf('createdFrom=2026-03-31T23:59:59.999Z')).toEqual(['ADM']);
    expect(await keysOf('createdTo=2026-03-01T00:00:00.000Z')).toEqual(['OLD', defaultKey].sort());
    // Offsets are honoured: 01:00+01:00 is midnight UTC.
    expect(
      await keysOf('createdFrom=2026-03-01T01:00:00%2B01:00&createdTo=2026-03-01T01:00:00%2B01:00'),
    ).toEqual([defaultKey]);
  });

  it('combines the three filters', async () => {
    const { admin } = await setup();
    expect(await keysOf(`status=active&createdById=${admin.userId}&${march}`)).toEqual(['ADM']);
    expect(await keysOf(`status=archived&createdById=${admin.userId}&${march}`)).toEqual([]);
    expect(
      await keysOf(
        `status=active&createdById=${admin.userId}&createdFrom=2026-04-01T00:00:00.000Z`,
      ),
    ).toEqual([]);
  });

  it('rejects an inverted or malformed date range', async () => {
    for (const query of [
      'createdFrom=2026-03-02T00:00:00.000Z&createdTo=2026-03-01T00:00:00.000Z',
      'createdFrom=yesterday',
      'createdTo=2026-03-01',
    ]) {
      expect((await get(`/api/v1/projects?${query}`)).statusCode).toBe(400);
    }
  });

  it('lists creators and filters only within visible projects and the tenant', async () => {
    const { admin, defaultKey } = await setup();

    const creators = ok<Array<{ id: string }>>(await get('/api/v1/projects/creators'));
    expect(creators.map((creator) => creator.id).sort()).toEqual(
      [acme.owner.userId, admin.userId].sort(),
    );

    // A tester sees only the project granted to them, so the admin's project
    // and its creator stay invisible, also through the filter.
    const tester = await acme.addMember('tester');
    expect(
      ok<Array<{ id: string }>>(await get('/api/v1/projects/creators', tester)).map(
        (creator) => creator.id,
      ),
    ).toEqual([acme.owner.userId]);
    expect(await keysOf(`createdById=${admin.userId}`, tester)).toEqual([]);
    expect(await keysOf(march, tester)).toEqual([defaultKey]);

    expect(await keysOf(`createdById=${acme.owner.userId}`, globex.owner, globex)).toEqual([]);
    expect(
      ok<Array<{ id: string }>>(await get('/api/v1/projects/creators', globex.owner, globex)).map(
        (creator) => creator.id,
      ),
    ).toEqual([globex.owner.userId]);
  });
  it('serves the project summary and its team only where both are visible', async () => {
    const { admin, adminProjectId, legacyId } = await setup();
    const tester = await acme.addMember('tester');

    const summary = ok<{ createdBy: { id: string } | null }>(
      await get(`/api/v1/projects/${acme.projectId}`),
    );
    expect(summary.createdBy?.id).toBe(acme.owner.userId);
    expect(
      ok<{ createdBy: unknown }>(await get(`/api/v1/projects/${legacyId}`)).createdBy,
    ).toBeNull();

    type Member = { userId: string; hasAccess: boolean; effectiveRole: string | null };
    const team = ok<{ data: Member[] }>(
      await get(`/api/v1/projects/${acme.projectId}/members?pageSize=100`, tester),
    ).data;
    const roleOf = (userId: string) => team.find((member) => member.userId === userId);
    expect(roleOf(tester.userId)).toMatchObject({ hasAccess: true, effectiveRole: 'tester' });
    expect(roleOf(admin.userId)).toMatchObject({
      hasAccess: true,
      effectiveRole: 'organization_admin',
    });

    // A project hidden from the tester stays hidden, and so does its team.
    expect((await get(`/api/v1/projects/${adminProjectId}`, tester)).statusCode).toBe(404);
    expect((await get(`/api/v1/projects/${adminProjectId}/members`, tester)).statusCode).toBe(404);
    // Another organization sees neither.
    expect((await get(`/api/v1/projects/${acme.projectId}`, globex.owner, globex)).statusCode).toBe(
      404,
    );
    expect(
      (await get(`/api/v1/projects/${acme.projectId}/members`, globex.owner, globex)).statusCode,
    ).toBe(404);
  });

  it('sets, validates and clears the lead and planned dates without touching access', async () => {
    const { adminProjectId, legacyId, defaultKey } = await setup();
    const tester = await acme.addMember('tester');
    const outsider = await acme.addMember('viewer', 'outsider', { projectAccess: false });
    const patch = (id: string, body: object, account: TestAccount = acme.owner, workspace = acme) =>
      request('PATCH', `/api/v1/projects/${id}`, as(account, body, workspace));
    type Planned = {
      lead: { id: string; fullName: string } | null;
      plannedStartDate: string | null;
      plannedDeliveryDate: string | null;
      createdBy: { id: string } | null;
      createdAt: string;
    };

    // Projects that existed before planning show nothing invented.
    expect(ok<Planned>(await get(`/api/v1/projects/${legacyId}`))).toMatchObject({
      lead: null,
      plannedStartDate: null,
      plannedDeliveryDate: null,
      createdBy: null,
    });
    const before = ok<Planned>(await get(`/api/v1/projects/${acme.projectId}`));
    expect(before).toMatchObject({ lead: null, plannedStartDate: null, plannedDeliveryDate: null });

    const planned = ok<Planned>(
      await patch(acme.projectId, {
        leadId: tester.userId,
        plannedStartDate: '2026-03-01',
        plannedDeliveryDate: '2026-03-31',
      }),
    );
    expect(planned).toMatchObject({
      lead: { id: tester.userId },
      plannedStartDate: '2026-03-01',
      plannedDeliveryDate: '2026-03-31',
      createdBy: { id: acme.owner.userId },
      createdAt: before.createdAt,
    });
    // Stored as calendar days: the database holds exactly those days.
    const [row] = await owner.$queryRaw<Array<{ start: string; delivery: string }>>`
      SELECT "plannedStartDate"::text AS start, "plannedDeliveryDate"::text AS delivery
      FROM "projects" WHERE "id" = ${acme.projectId}
    `;
    expect(row).toEqual({ start: '2026-03-01', delivery: '2026-03-31' });

    // Same day is allowed; an inverted range is not, also against the stored start.
    expect(
      ok<Planned>(await patch(acme.projectId, { plannedDeliveryDate: '2026-03-01' }))
        .plannedDeliveryDate,
    ).toBe('2026-03-01');
    for (const body of [
      { plannedDeliveryDate: '2026-02-28' },
      { plannedStartDate: '2026-04-02', plannedDeliveryDate: '2026-04-01' },
      { plannedStartDate: '2026-02-30' },
      { plannedStartDate: '2026-03-01T00:00:00.000Z' },
    ]) {
      expect((await patch(acme.projectId, body)).statusCode, JSON.stringify(body)).toBe(400);
    }
    await expect(
      owner.$executeRaw`UPDATE "projects" SET "plannedStartDate" = '2026-05-01', "plannedDeliveryDate" = '2026-04-01' WHERE "id" = ${acme.projectId}`,
    ).rejects.toThrow(/projects_planned_dates_order/);

    // The lead must already see the project; naming one grants nothing.
    expect((await patch(acme.projectId, { leadId: outsider.userId })).statusCode).toBe(400);
    expect((await patch(adminProjectId, { leadId: tester.userId })).statusCode).toBe(400);
    expect((await patch(acme.projectId, { leadId: globex.owner.userId })).statusCode).toBe(400);
    type Member = { userId: string; hasAccess: boolean; effectiveRole: string | null };
    const members = async (projectId: string) =>
      ok<{ data: Member[] }>(await get(`/api/v1/projects/${projectId}/members?pageSize=100`)).data;
    expect((await members(acme.projectId)).find((m) => m.userId === outsider.userId)).toMatchObject(
      { hasAccess: false, effectiveRole: null },
    );
    expect((await members(adminProjectId)).find((m) => m.userId === tester.userId)).toMatchObject({
      hasAccess: false,
    });
    expect((await members(acme.projectId)).find((m) => m.userId === tester.userId)).toMatchObject({
      hasAccess: true,
      effectiveRole: 'tester',
    });

    // Editing needs project.manage, and another organization sees nothing.
    expect((await patch(acme.projectId, { plannedStartDate: null }, tester)).statusCode).toBe(403);
    expect(
      (await patch(acme.projectId, { plannedStartDate: null }, globex.owner, globex)).statusCode,
    ).toBe(404);

    const cleared = ok<Planned>(
      await patch(acme.projectId, {
        leadId: null,
        plannedStartDate: null,
        plannedDeliveryDate: null,
      }),
    );
    expect(cleared).toMatchObject({
      lead: null,
      plannedStartDate: null,
      plannedDeliveryDate: null,
    });

    const audit = await owner.auditLog.findMany({
      where: { entityType: 'Project', entityId: acme.projectId, action: 'update' },
      orderBy: { createdAt: 'asc' },
    });
    expect(audit.map((entry) => entry.changes)).toEqual([
      { leadId: tester.userId, plannedStartDate: '2026-03-01', plannedDeliveryDate: '2026-03-31' },
      { plannedDeliveryDate: '2026-03-01' },
      { leadId: null, plannedStartDate: null, plannedDeliveryDate: null },
    ]);
    // The list filters are unaffected.
    expect(await keysOf('status=active')).toEqual(['ADM', defaultKey].sort());
  });

  it('stores an exact planned budget, readable and writable with project.manage only', async () => {
    const { adminProjectId, legacyId } = await setup();
    const tester = await acme.addMember('tester');
    const patch = (id: string, body: object, account: TestAccount = acme.owner, workspace = acme) =>
      request('PATCH', `/api/v1/projects/${id}`, as(account, body, workspace));
    type Budgeted = {
      plannedBudgetAvailable: boolean;
      plannedBudget: { amount: string; currency: string } | null;
      plannedStartDate: string | null;
      plannedDeliveryDate: string | null;
      lead: { id: string } | null;
      createdBy: { id: string } | null;
    };
    const stored = async (id: string = acme.projectId) => {
      const [row] = await owner.$queryRaw<
        Array<{ amount: string | null; currency: string | null }>
      >`SELECT "plannedBudgetAmount"::text AS amount, "plannedBudgetCurrency" AS currency
        FROM "projects" WHERE "id" = ${id}`;
      return row;
    };

    // Existing projects have no budget: null, not zero.
    expect(ok<Budgeted>(await get(`/api/v1/projects/${legacyId}`))).toMatchObject({
      plannedBudgetAvailable: true,
      plannedBudget: null,
    });
    expect(await stored()).toEqual({ amount: null, currency: null });

    ok(
      await patch(acme.projectId, {
        leadId: tester.userId,
        plannedStartDate: '2026-03-01',
        plannedDeliveryDate: '2026-03-31',
      }),
    );

    // Zero is a budget, normalized to the currency's decimals.
    expect(
      ok<Budgeted>(
        await patch(acme.projectId, { plannedBudget: { amount: '0', currency: 'eur' } }),
      ),
    ).toMatchObject({
      plannedBudgetAvailable: true,
      plannedBudget: { amount: '0.00', currency: 'EUR' },
      lead: { id: tester.userId },
      plannedStartDate: '2026-03-01',
      plannedDeliveryDate: '2026-03-31',
      createdBy: { id: acme.owner.userId },
    });
    expect(await stored()).toEqual({ amount: '0.000', currency: 'EUR' });

    // Exact decimals, never through a float, up to the range limit.
    for (const [budget, shown, db] of [
      [{ amount: '0.1', currency: 'USD' }, '0.10', '0.100'],
      [{ amount: '999999999999.99', currency: 'EUR' }, '999999999999.99', '999999999999.990'],
      [{ amount: '1500', currency: 'JPY' }, '1500', '1500.000'],
      [{ amount: '1.234', currency: 'BHD' }, '1.234', '1.234'],
      [{ amount: '1234567.89', currency: 'EUR' }, '1234567.89', '1234567.890'],
    ] as const) {
      expect(
        ok<Budgeted>(await patch(acme.projectId, { plannedBudget: budget })).plannedBudget,
      ).toEqual({ amount: shown, currency: budget.currency });
      expect(await stored()).toEqual({ amount: db, currency: budget.currency });
    }
    expect(ok<Budgeted>(await get(`/api/v1/projects/${acme.projectId}`)).plannedBudget).toEqual({
      amount: '1234567.89',
      currency: 'EUR',
    });

    // Invalid or incomplete budgets are refused and change nothing.
    for (const plannedBudget of [
      { amount: '-1', currency: 'EUR' },
      { amount: '1.234', currency: 'EUR' },
      { amount: '1.5', currency: 'JPY' },
      { amount: '1000000000000', currency: 'EUR' },
      { amount: '1e3', currency: 'EUR' },
      { amount: 1500, currency: 'EUR' },
      { amount: '10', currency: 'ZZZ' },
      { amount: '10', currency: 'EU' },
      { amount: '10' },
      { currency: 'EUR' },
      {},
    ]) {
      expect(
        (await patch(acme.projectId, { plannedBudget })).statusCode,
        JSON.stringify(plannedBudget),
      ).toBe(400);
    }
    expect(await stored()).toEqual({ amount: '1234567.890', currency: 'EUR' });

    // The database keeps the same rules for any other writer.
    await expect(
      owner.$executeRaw`UPDATE "projects" SET "plannedBudgetCurrency" = NULL WHERE "id" = ${acme.projectId}`,
    ).rejects.toThrow(/projects_planned_budget_pair/);
    await expect(
      owner.$executeRaw`UPDATE "projects" SET "plannedBudgetAmount" = -1 WHERE "id" = ${acme.projectId}`,
    ).rejects.toThrow(/projects_planned_budget_amount/);
    await expect(
      owner.$executeRaw`UPDATE "projects" SET "plannedBudgetCurrency" = 'eur' WHERE "id" = ${acme.projectId}`,
    ).rejects.toThrow(/projects_planned_budget_currency/);

    // Without project.manage the figure is not available, nor is it in lists.
    const seen = await get(`/api/v1/projects/${acme.projectId}`, tester);
    expect(ok<Budgeted>(seen)).toMatchObject({
      plannedBudgetAvailable: false,
      plannedBudget: null,
      lead: { id: tester.userId },
      plannedStartDate: '2026-03-01',
    });
    expect(seen.body).not.toContain('1234567');
    expect((await patch(acme.projectId, { plannedBudget: null }, tester)).statusCode).toBe(403);
    const listed = await get('/api/v1/projects?pageSize=100');
    expect(listed.body).not.toContain('1234567');
    for (const project of ok<{ data: Budgeted[] }>(listed).data) {
      expect(project).toMatchObject({ plannedBudgetAvailable: false, plannedBudget: null });
    }

    // Isolated per project and organization.
    expect(ok<Budgeted>(await get(`/api/v1/projects/${adminProjectId}`)).plannedBudget).toBeNull();
    expect((await get(`/api/v1/projects/${acme.projectId}`, globex.owner, globex)).statusCode).toBe(
      404,
    );
    expect(
      (
        await patch(
          acme.projectId,
          { plannedBudget: { amount: '1', currency: 'EUR' } },
          globex.owner,
          globex,
        )
      ).statusCode,
    ).toBe(404);
    expect(
      ok<Budgeted>(await get(`/api/v1/projects/${globex.projectId}`, globex.owner, globex))
        .plannedBudget,
    ).toBeNull();
    expect(await stored()).toEqual({ amount: '1234567.890', currency: 'EUR' });

    // An archived project is read-only; clearing removes both parts together.
    expect(
      (await patch(legacyId, { plannedBudget: { amount: '1', currency: 'EUR' } })).statusCode,
    ).toBe(409);
    expect(ok<Budgeted>(await patch(acme.projectId, { plannedBudget: null }))).toMatchObject({
      plannedBudget: null,
      plannedBudgetAvailable: true,
      lead: { id: tester.userId },
      plannedStartDate: '2026-03-01',
      plannedDeliveryDate: '2026-03-31',
    });
    expect(await stored()).toEqual({ amount: null, currency: null });
  });

  it('reports progress over non-cancelled, live work items of one visible project', async () => {
    const { adminProjectId } = await setup();
    const tester = await acme.addMember('tester');
    type Progress = {
      projectId: string;
      done: number;
      pending: number;
      total: number;
      percent: number | null;
    };
    const progressOf = async (
      projectId: string,
      account: TestAccount = acme.owner,
      workspace: TestWorkspace = acme,
    ) =>
      ok<Progress>(
        await get(`/api/v1/work-items/progress?projectId=${projectId}`, account, workspace),
      );
    const create = async (projectId: string, type: string, status = 'backlog') =>
      ok<{ id: string }>(
        await post('/api/v1/work-items', { projectId, title: `${type} ${status}`, type, status }),
        201,
      ).id;
    const setStatus = async (id: string, status: string) =>
      ok(await request('PATCH', `/api/v1/work-items/${id}`, as(acme.owner, { status })));

    // Empty: no figure, not 100%.
    expect(await progressOf(acme.projectId)).toEqual({
      projectId: acme.projectId,
      done: 0,
      pending: 0,
      total: 0,
      percent: null,
    });

    const story = await create(acme.projectId, 'story');
    const bug = await create(acme.projectId, 'bug');
    expect(await progressOf(acme.projectId)).toMatchObject({ done: 0, total: 2, percent: 0 });

    // Mixed, of every type; cancelled and deleted items are not eligible.
    const task = await create(acme.projectId, 'task', 'in_progress');
    const epic = await create(acme.projectId, 'epic');
    await setStatus(story, 'done');
    await setStatus(epic, 'cancelled');
    const gone = await create(acme.projectId, 'spike', 'done');
    expect((await request('DELETE', `/api/v1/work-items/${gone}`, as(acme.owner))).statusCode).toBe(
      204,
    );
    expect(await progressOf(acme.projectId)).toMatchObject({
      done: 1,
      pending: 2,
      total: 3,
      percent: 33,
    });

    await setStatus(bug, 'done');
    await setStatus(task, 'done');
    expect(await progressOf(acme.projectId)).toMatchObject({ done: 3, total: 3, percent: 100 });

    // Reopening makes it pending again.
    await setStatus(bug, 'in_progress');
    expect(await progressOf(acme.projectId)).toMatchObject({
      done: 2,
      pending: 1,
      total: 3,
      percent: 66,
    });

    // Another project and another organization keep their own counts.
    await create(adminProjectId, 'task', 'done');
    expect(await progressOf(adminProjectId)).toMatchObject({ done: 1, total: 1, percent: 100 });
    expect(await progressOf(acme.projectId)).toMatchObject({ done: 2, total: 3 });
    expect(await progressOf(globex.projectId, globex.owner, globex)).toMatchObject({
      total: 0,
      percent: null,
    });
    expect(
      (await get(`/api/v1/work-items/progress?projectId=${acme.projectId}`, globex.owner, globex))
        .statusCode,
    ).toBe(404);

    // A member with work_items.read sees the same figures; a hidden project is a 404.
    expect(await progressOf(acme.projectId, tester)).toMatchObject({ done: 2, total: 3 });
    expect(
      (await get(`/api/v1/work-items/progress?projectId=${adminProjectId}`, tester)).statusCode,
    ).toBe(404);
    // Without work_items.read: 403 and no figures.
    ok(
      await request(
        'PUT',
        `/api/v1/projects/${acme.projectId}/permissions/members/${tester.userId}`,
        as(acme.owner, { overrides: [{ permission: 'work_items.read', effect: 'revoke' }] }),
      ),
    );
    const denied = await get(`/api/v1/work-items/progress?projectId=${acme.projectId}`, tester);
    expect(denied.statusCode).toBe(403);
    expect(denied.body).not.toMatch(/"total"|"done"/);
    expect((await get('/api/v1/work-items/progress')).statusCode).toBe(400);
  });

  it('lists the releases of one visible project as milestones, nearest target day first', async () => {
    const { adminProjectId } = await setup();
    const tester = await acme.addMember('tester');
    type Page = {
      data: Array<{ name: string; status: string; targetDate: string | null }>;
      meta: { total: number };
    };
    const milestonesOf = async (
      projectId: string,
      account: TestAccount = acme.owner,
      workspace: TestWorkspace = acme,
    ) =>
      ok<Page>(
        await get(`/api/v1/releases?projectId=${projectId}&sort=target_date`, account, workspace),
      );
    const createRelease = async (
      name: string,
      version: string,
      targetDate?: string,
      projectId = acme.projectId,
      workspace: TestWorkspace = acme,
    ) =>
      ok<{ id: string }>(
        await post(
          '/api/v1/releases',
          { projectId, name, version, ...(targetDate === undefined ? {} : { targetDate }) },
          workspace.owner,
          workspace,
        ),
        201,
      ).id;

    // Empty project: an empty page, not an error.
    expect(await milestonesOf(acme.projectId)).toMatchObject({ data: [], meta: { total: 0 } });

    await createRelease('Someday', '9.0.0');
    await createRelease('Summer', '2.1.0', '2026-06-30');
    const spring = await createRelease('Spring', '2.0.0', '2026-04-01');
    ok(await post(`/api/v1/releases/${spring}/start`, {}));
    await createRelease('Other project', '1.0.0', '2026-01-01', adminProjectId);
    await createRelease('Globex', '1.0.0', '2026-01-01', globex.projectId, globex);

    const sorted = await milestonesOf(acme.projectId);
    expect(sorted.data.map(({ name, status, targetDate }) => [name, status, targetDate])).toEqual([
      ['Spring', 'in_progress', '2026-04-01'],
      ['Summer', 'planned', '2026-06-30'],
      ['Someday', 'planned', null],
    ]);
    expect(sorted.meta.total).toBe(3);
    // The default order of the Releases screen is unchanged: newest first.
    expect(
      ok<Page>(await get(`/api/v1/releases?projectId=${acme.projectId}`)).data.map((r) => r.name),
    ).toEqual(['Spring', 'Summer', 'Someday']);
    expect(
      ok<Page>(
        await get(`/api/v1/releases?projectId=${acme.projectId}&sort=target_date&pageSize=2`),
      ),
    ).toMatchObject({ data: [{ name: 'Spring' }, { name: 'Summer' }], meta: { total: 3 } });

    // Another project and another organization keep their own releases.
    expect((await milestonesOf(adminProjectId)).data.map((r) => r.name)).toEqual(['Other project']);
    expect(
      (await milestonesOf(globex.projectId, globex.owner, globex)).data.map((r) => r.name),
    ).toEqual(['Globex']);
    const foreign = await get(
      `/api/v1/releases?projectId=${acme.projectId}&sort=target_date`,
      globex.owner,
      globex,
    );
    expect(foreign.body).not.toMatch(/Spring|Summer|Someday/);

    // A tester reads them in a visible project only, and not without releases.read.
    expect((await milestonesOf(acme.projectId, tester)).meta.total).toBe(3);
    expect(
      (await get(`/api/v1/releases?projectId=${adminProjectId}&sort=target_date`, tester)).body,
    ).not.toMatch(/Other project/);
    ok(
      await request(
        'PUT',
        `/api/v1/projects/${acme.projectId}/permissions/members/${tester.userId}`,
        as(acme.owner, { overrides: [{ permission: 'releases.read', effect: 'revoke' }] }),
      ),
    );
    const denied = await get(
      `/api/v1/releases?projectId=${acme.projectId}&sort=target_date`,
      tester,
    );
    expect(denied.statusCode).toBe(403);
    expect(denied.body).not.toMatch(/Spring|Summer|Someday/);
    expect(
      (await get(`/api/v1/releases?projectId=${acme.projectId}&sort=soonest`)).statusCode,
    ).toBe(400);
  });
});
