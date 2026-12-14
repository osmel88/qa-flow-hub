import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PrismaClient } from '@prisma/client';
import type { OrganizationPortfolioView } from '@qa-flow-hub/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TenantContextService } from '../src/database/tenant-context.service';
import { HistoryService } from '../src/modules/history/history.service';
import { createTestApp } from './utils/create-test-app';
import { TestAccount, TestWorkspace, createWorkspace, injector } from './utils/workspace';

/**
 * Organization analytics (S8-F4), with the API connected as `qaflow_app`:
 * only projects the caller may analyse produce rows, totals or releases, and
 * the CSV follows the same filters plus `data.export`.
 */
describe('Organization portfolio', () => {
  let app: NestFastifyApplication;
  let owner: PrismaClient;
  let acme: TestWorkspace;
  let globex: TestWorkspace;
  let apiProjectId: string;
  let opsProjectId: string;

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

  beforeAll(async () => {
    owner = new PrismaClient({ datasources: { db: { url: ownerUrl() } } });
    app = await createTestApp({ databaseUrl: appRoleUrl() });
  });

  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });

  const as = (account: TestAccount, payload?: object, workspace: TestWorkspace = acme) => ({
    ...(payload === undefined ? {} : { payload }),
    token: account.accessToken,
    organizationId: workspace.organizationId,
  });
  const ok = <T>(
    response: { statusCode: number; body: string; json: () => unknown },
    status = 200,
  ): T => {
    expect(response.statusCode, response.body).toBe(status);
    return response.json() as T;
  };
  const post = (path: string, body: object = {}, account = acme.owner, workspace = acme) =>
    request('POST', path, as(account, body, workspace));
  const get = (path: string, account = acme.owner, workspace = acme) =>
    request('GET', path, as(account, undefined, workspace));
  const portfolio = async (query = '', account = acme.owner, workspace = acme) =>
    ok<OrganizationPortfolioView>(
      await get(`/api/v1/dashboard/organization/portfolio${query}`, account, workspace),
    );
  const csv = (query = '', account = acme.owner) =>
    get(`/api/v1/dashboard/organization/portfolio/export.csv${query}`, account);

  const pass = (projectId: string, workspace: TestWorkspace = acme) =>
    app
      .get(TenantContextService)
      .runForOrganization(workspace.organizationId, () =>
        app.get(HistoryService).refreshProject(projectId),
      );
  const project = async (name: string, key: string) =>
    ok<{ id: string }>(await post('/api/v1/projects', { name, key }), 201).id;
  const grant = async (projectId: string, member: TestAccount) =>
    ok(
      await post(`/api/v1/projects/${projectId}/members`, { userId: member.userId, role: null }),
      201,
    );
  const deny = async (projectId: string, member: TestAccount, permission: string) =>
    ok(
      await request(
        'PUT',
        `/api/v1/projects/${projectId}/permissions/members/${member.userId}`,
        as(acme.owner, { overrides: [{ permission, effect: 'revoke' }] }),
      ),
    );
  const defect = async (projectId: string, severity: string, title = `Defect ${severity}`) =>
    ok(await post('/api/v1/defects', { projectId, title, severity, priority: 'high' }), 201);
  const criticalGap = async (projectId: string) => {
    const id = ok<{ id: string }>(
      await post('/api/v1/requirements', { projectId, title: 'Checkout' }),
      201,
    ).id;
    ok(
      await request(
        'PUT',
        `/api/v1/risk/requirement/${id}`,
        as(acme.owner, { manualLevel: 'critical' }),
      ),
    );
  };
  const release = async (projectId: string, version: string, targetDate?: string) =>
    ok<{ id: string }>(
      await post('/api/v1/releases', {
        projectId,
        name: `Release ${version}`,
        version,
        ...(targetDate === undefined ? {} : { targetDate }),
      }),
      201,
    ).id;

  beforeEach(async () => {
    await truncate();
    acme = await createWorkspace(app, { emailPrefix: 'acme-owner', slug: 'acme' });
    globex = await createWorkspace(app, {
      emailPrefix: 'globex-owner',
      slug: 'globex',
      projectKey: 'GLX',
    });
    apiProjectId = await project('=HYPERLINK("http://x")', 'API');
    opsProjectId = await project('Operations', 'OPS');
  });

  it('lists only the projects a member may analyse; totals and releases follow the rows', async () => {
    await defect(acme.projectId, 'critical');
    await defect(apiProjectId, 'blocker');
    await defect(apiProjectId, 'major');
    await release(apiProjectId, '9.9.9');
    await release(acme.projectId, '1.0.0', '2030-01-10');

    const view = await portfolio();
    expect(view.projects.map((row) => row.key).sort()).toEqual(['API', 'OPS', 'WEB']);
    expect(view.summary).toMatchObject({ visibleProjects: 3, projects: 3, criticalDefects: 2 });
    const ops = view.projects.find((row) => row.key === 'OPS')!;
    expect(ops).toMatchObject({
      trackedAt: null,
      gaps: { state: 'unavailable', reason: 'not_tracked_yet' },
      passRate: { state: 'unavailable', reason: 'not_tracked_yet' },
      readiness: { state: 'unavailable', reason: 'no_release' },
      defects: { open: 0, critical: 0, high: 0 },
      health: { status: 'insufficient_data' },
    });
    const api = view.projects.find((row) => row.key === 'API')!;
    expect(api.defects).toEqual({ open: 2, critical: 1, high: 1 });
    expect(api.health.status).toBe('critical');
    expect(api.readiness).toEqual({ state: 'unavailable', reason: 'not_captured' });

    const tester = await acme.addMember('tester');
    const mine = await portfolio('', tester);
    expect(mine.projects.map((row) => row.key)).toEqual(['WEB']);
    expect(mine.summary).toMatchObject({ visibleProjects: 1, projects: 1, criticalDefects: 1 });
    expect(mine.summary.releases.open).toBe(1);
    expect(mine.releases.map((r) => r.project.key)).toEqual(['WEB']);
    expect(JSON.stringify(mine)).not.toContain(apiProjectId);

    // A hidden project is 404, an analysis permission denied on a visible one 403.
    expect(
      (await get(`/api/v1/dashboard/organization/portfolio?projectId=${apiProjectId}`, tester))
        .statusCode,
    ).toBe(404);
    expect(
      (await get(`/api/v1/dashboard/organization/portfolio?projectId=${globex.projectId}`, tester))
        .statusCode,
    ).toBe(404);
    await grant(opsProjectId, tester);
    await deny(opsProjectId, tester, 'analytics.read');
    expect((await portfolio('', tester)).projects.map((row) => row.key)).toEqual(['WEB']);
    expect(
      (await get(`/api/v1/dashboard/organization/portfolio?projectId=${opsProjectId}`, tester))
        .statusCode,
    ).toBe(403);

    // Admins see every project; the other tenant sees only its own.
    const admin = await acme.addMember('organization_admin', 'admin');
    expect((await portfolio('', admin)).summary.projects).toBe(3);
    const other = await portfolio('', globex.owner, globex);
    expect(other.projects.map((row) => row.key)).toEqual(['GLX']);
    expect(other.summary.criticalDefects).toBe(0);
  });

  it('derives health from the history pass, the readiness snapshot and the project settings', async () => {
    await criticalGap(acme.projectId);
    await defect(acme.projectId, 'critical');
    const releaseId = await release(acme.projectId, '2.0.0', '2030-02-01');
    ok(await post(`/api/v1/releases/${releaseId}/readiness/snapshots`), 201);
    await pass(acme.projectId);
    await pass(opsProjectId);

    const view = await portfolio();
    const web = view.projects.find((row) => row.key === 'WEB')!;
    expect(web.trackedAt).not.toBeNull();
    expect(web.configurationVersion).toBe(0);
    expect(web.gaps).toMatchObject({ state: 'value', value: { critical: 1 } });
    expect(web.passRate).toEqual({ state: 'insufficient_data', sample: 0, required: 5 });
    expect(web.readiness).toMatchObject({
      state: 'value',
      value: { decision: 'no_go', trigger: 'manual' },
    });
    expect(web.readiness.state === 'value' && web.readiness.value.blockers).toBeGreaterThan(0);
    expect(web.health.status).toBe('critical');
    expect(web.health.reasons.map((reason) => reason.code)).toEqual(
      expect.arrayContaining([
        'critical_defects_open',
        'critical_gaps_open',
        'readiness_no_go',
        'few_verdicts',
      ]),
    );
    expect(web.trend).toEqual({ state: 'insufficient_data', sample: 1, required: 2 });

    const ops = view.projects.find((row) => row.key === 'OPS')!;
    expect(ops.gaps).toEqual({
      state: 'value',
      value: { total: 0, critical: 0, high: 0, accepted: 0 },
    });
    expect(ops.health).toEqual({
      status: 'insufficient_data',
      reasons: [{ code: 'few_verdicts', level: 'insufficient_data', value: 0, threshold: 5 }],
    });
    expect(view.summary).toMatchObject({
      criticalGaps: 1,
      notTracked: 1,
      releases: { open: 1, noGo: 1, goWithRisks: 0, notCaptured: 0 },
    });
    expect(view.releases[0]).toMatchObject({
      project: { key: 'WEB' },
      readiness: { state: 'value', value: { decision: 'no_go' } },
    });
    expect(view.trend.at(-1)).toMatchObject({
      trackedProjects: 2,
      criticalHighGaps: 1,
      passRate: null,
    });
    expect(view.trend.at(-1)?.readiness.no_go).toBe(1);

    // A second point gives a trend; a lower threshold leaves the decision to the data.
    await defect(acme.projectId, 'blocker', 'Another');
    await pass(acme.projectId);
    const later = (await portfolio()).projects.find((row) => row.key === 'WEB')!;
    expect(later.trend).toMatchObject({
      state: 'value',
      value: { gapsDelta: 0, direction: 'stable' },
    });

    // Filters narrow rows, totals, releases and trend alike.
    const critical = await portfolio('?health=critical');
    expect(critical.projects.map((row) => row.key)).toEqual(['WEB']);
    expect(critical.summary).toMatchObject({ visibleProjects: 3, projects: 1 });
    expect(critical.trend.at(-1)?.trackedProjects).toBe(1);
    expect(
      (await portfolio('?readiness=no_release')).projects.map((row) => row.key).sort(),
    ).toEqual(['API', 'OPS']);
    expect((await portfolio('?readiness=no_go')).projects.map((row) => row.key)).toEqual(['WEB']);
    expect((await portfolio(`?projectId=${opsProjectId}`)).projects.map((row) => row.key)).toEqual([
      'OPS',
    ]);
    expect((await portfolio('?releaseStatus=released')).releases).toEqual([]);
    expect((await get('/api/v1/dashboard/organization/portfolio?health=nope')).statusCode).toBe(
      400,
    );
  });

  it('exports the filtered rows, neutralizes formulas and needs data.export per project', async () => {
    await defect(apiProjectId, 'critical');
    const all = await csv();
    expect(all.statusCode).toBe(200);
    expect(all.headers['content-type']).toContain('text/csv');
    expect(all.headers['x-export-rows']).toBe('3');
    expect(all.body).toContain(`"'=HYPERLINK(""http://x"")"`);
    expect(all.body).toContain('not tracked yet');

    const filtered = await csv('?health=critical');
    expect(filtered.headers['x-export-rows']).toBe('1');
    expect(filtered.body).toContain('API');
    expect(filtered.body).not.toContain('Operations');

    const viewer = await acme.addMember('viewer');
    await grant(apiProjectId, viewer);
    expect((await portfolio('', viewer)).projects).toHaveLength(2);
    await deny(apiProjectId, viewer, 'data.export');
    const exported = await csv('', viewer);
    expect(exported.headers['x-export-rows']).toBe('1');
    expect(exported.body).not.toContain('HYPERLINK');
    expect((await portfolio('', viewer)).projects).toHaveLength(2);
    expect((await csv(`?projectId=${apiProjectId}`, viewer)).statusCode).toBe(403);
  });

  it('keeps quality points of another organization out under RLS', async () => {
    await pass(globex.projectId, globex);
    await pass(acme.projectId);
    const appRole = new PrismaClient({ datasources: { db: { url: appRoleUrl() } } });
    try {
      const seen = await appRole.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.current_organization', ${acme.organizationId}, true)`;
        return tx.$queryRaw<Array<{ projectId: string }>>`
          SELECT "projectId" FROM project_quality_points`;
      });
      expect(seen.map((row) => row.projectId)).toEqual([acme.projectId]);
    } finally {
      await appRole.$disconnect();
    }
    const view = await portfolio();
    expect(view.trend.at(-1)?.trackedProjects).toBe(1);
    expect(JSON.stringify(view)).not.toContain(globex.projectId);
  });
});
