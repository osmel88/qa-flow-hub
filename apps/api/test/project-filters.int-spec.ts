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
});
