import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp } from './utils/create-test-app';
import { TestAccount, TestWorkspace, createWorkspace, injector } from './utils/workspace';

/**
 * Coverage gap detection (S7-F11), with the API connected as `qaflow_app` so every
 * read and the settings upsert run under Row Level Security: every gap type
 * and reason, risk escalation, review policy, settings, filters,
 * tenant isolation, permissions and audit.
 */
describe('Coverage gaps', () => {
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
  const put = (path: string, body: object, account: TestAccount = acme.owner, workspace = acme) =>
    request('PUT', path, as(account, body, workspace));

  interface Gap {
    id: string;
    type: string;
    severity: string;
    entityType: string;
    entity: { id: string; key: string; title: string; status: string };
    project: { id: string; key: string; name: string };
    risk: { level: string; score: number } | null;
    reason: { code: string; values: Record<string, unknown>; message: string };
    evidence: {
      linkedCases: number;
      effectiveCases: number;
      executedCases: number;
      lastExecutedAt: string | null;
      lastStatus: string | null;
      cases: Array<{ id: string; key: string }>;
    };
  }
  interface GapList {
    data: Gap[];
    meta: { total: number };
    summary: { total: number; byType: Record<string, number>; bySeverity: Record<string, number> };
    settings: Record<string, unknown>;
  }
  const gapsPath = (workspace = acme) => `/api/v1/projects/${workspace.projectId}/coverage-gaps`;
  const settingsPath = () => `${gapsPath()}/settings`;
  const gaps = async (filter = '', account = acme.owner) =>
    ok<GapList>(await get(`${gapsPath()}?pageSize=100${filter}`, account));
  /** `type:entityId → reason` of every gap. */
  const index = (list: GapList) =>
    Object.fromEntries(list.data.map((gap) => [`${gap.type}:${gap.entity.id}`, gap.reason.code]));

  let suiteId = '';
  beforeEach(() => {
    suiteId = '';
  });
  const testCase = async (title: string): Promise<string> => {
    if (suiteId === '') {
      suiteId = ok<{ id: string }>(
        await post('/api/v1/test-suites', { projectId: acme.projectId, name: 'Coverage' }),
        201,
      ).id;
    }
    return ok<{ id: string }>(await post('/api/v1/test-cases', { suiteId, title }), 201).id;
  };
  const STATUS: Record<string, string> = { P: 'passed', F: 'failed', B: 'blocked', S: 'skipped' };
  const run = async (
    cases: Record<string, string>,
    extra: { environment?: string; releaseId?: string } = {},
  ): Promise<{ runId: string; results: Record<string, string> }> => {
    const runId = ok<{ id: string }>(
      await post('/api/v1/test-runs', {
        projectId: acme.projectId,
        name: 'Regression',
        selection: { testCaseIds: Object.keys(cases) },
        ...extra,
      }),
      201,
    ).id;
    const rows = ok<{ data: Array<{ id: string; testCaseId: string }> }>(
      await get(`/api/v1/test-runs/${runId}/cases?pageSize=100`),
    ).data;
    const results: Record<string, string> = {};
    for (const row of rows) {
      const status = STATUS[cases[row.testCaseId] ?? 'U'];
      if (status !== undefined) {
        results[row.testCaseId] = ok<{ id: string }>(
          await post(`/api/v1/test-runs/${runId}/cases/${row.id}/results`, { status }),
          201,
        ).id;
      }
    }
    return { runId, results };
  };
  const requirement = async (title: string, testCaseIds: string[] = []) => {
    const id = ok<{ id: string }>(
      await post('/api/v1/requirements', { projectId: acme.projectId, title }),
      201,
    ).id;
    for (const targetId of testCaseIds) {
      ok(
        await post('/api/v1/traceability/links', {
          sourceType: 'requirement',
          sourceId: id,
          targetType: 'test_case',
          targetId,
          linkType: 'verifies',
        }),
        201,
      );
    }
    return id;
  };
  const workItem = async (title: string, extra: object = {}) =>
    ok<{ id: string }>(
      await post('/api/v1/work-items', {
        projectId: acme.projectId,
        type: 'story',
        title,
        ...extra,
      }),
      201,
    ).id;
  const assess = async (type: string, id: string, manualLevel: string) =>
    ok(await put(`/api/v1/risk/${type}/${id}`, { manualLevel }));
  const DAY = 24 * 60 * 60 * 1000;
  const age = (resultId: string, days: number) =>
    owner.testResult.update({
      where: { id: resultId },
      data: { executedAt: new Date(Date.now() - days * DAY) },
    });

  it('detects uncovered, not executed and failing coverage with defaults', async () => {
    const [archived, untested, stale, failing, blocked, passing] = [
      await testCase('Archived'),
      await testCase('Untested'),
      await testCase('Stale'),
      await testCase('Failing'),
      await testCase('Blocked'),
      await testCase('Passing'),
    ];
    ok(await post(`/api/v1/test-cases/${archived}/archive`, {}));
    const { results } = await run({ [stale]: 'P', [failing]: 'F', [blocked]: 'B', [passing]: 'P' });
    await age(results[stale] as string, 45);

    const none = await requirement('No cases');
    const onlyArchived = await requirement('Only archived', [archived]);
    const never = await requirement('Never executed', [untested]);
    const old = await requirement('Stale', [stale]);
    const red = await requirement('Failing', [failing, passing]);
    const stuck = await requirement('Blocked', [blocked]);
    const green = await requirement('Green', [passing]);

    const bare = await workItem('Bare story');
    const direct = await workItem('Direct story');
    ok(await post(`/api/v1/work-items/${direct}/test-cases`, { testCaseId: passing }));
    const inherited = await workItem('Inherited story');
    ok(await post(`/api/v1/requirements/${green}/work-items`, { workItemId: inherited }));

    const list = await gaps('&entityType=requirement');
    expect(index(list)).toEqual({
      [`requirement_uncovered:${none}`]: 'no_cases',
      [`requirement_uncovered:${onlyArchived}`]: 'only_archived',
      [`covered_not_executed:${never}`]: 'never_executed',
      [`covered_not_executed:${old}`]: 'stale',
      [`coverage_failing:${red}`]: 'failed',
      // Blocked is not evidence by default: not executed and failing at once.
      [`covered_not_executed:${stuck}`]: 'never_executed',
      [`coverage_failing:${stuck}`]: 'blocked',
    });
    const first = list.data.find((gap) => gap.entity.id === red);
    expect(first).toMatchObject({
      id: `coverage_failing:requirement:${red}`,
      severity: 'high',
      entityType: 'requirement',
      entity: { title: 'Failing' },
      project: { id: acme.projectId },
      evidence: {
        linkedCases: 2,
        effectiveCases: 2,
        executedCases: 2,
        lastStatus: expect.any(String),
      },
    });
    expect(first?.evidence.cases.map((c) => c.id)).toEqual([failing]);
    expect(list.data[0]?.severity).toBe('high');
    expect(list.summary).toMatchObject({
      total: 7,
      byType: { requirement_uncovered: 2, covered_not_executed: 3, coverage_failing: 2 },
      bySeverity: { high: 2, medium: 2, low: 3 },
    });
    expect(list.settings).toEqual({
      recentExecutionDays: 30,
      blockedCountsAsEvidence: false,
      unapprovedCountsAsCoverage: false,
      reviewRequired: false,
    });

    // A work item is covered by its direct cases or the requirements it implements.
    const items = index(await gaps('&entityType=work_item'));
    expect(items).toEqual({ [`work_item_uncovered:${bare}`]: 'no_cases' });

    // Settings: blocked counts as evidence and a 60-day window keeps the stale run.
    ok(
      await put(settingsPath(), {
        recentExecutionDays: 60,
        blockedCountsAsEvidence: true,
        unapprovedCountsAsCoverage: false,
      }),
    );
    const relaxed = index(await gaps('&entityType=requirement'));
    expect(relaxed[`covered_not_executed:${old}`]).toBeUndefined();
    expect(relaxed[`covered_not_executed:${stuck}`]).toBeUndefined();
    expect(relaxed[`coverage_failing:${stuck}`]).toBeUndefined();
    expect(relaxed[`coverage_failing:${red}`]).toBe('failed');
  });

  it('escalates high and critical risk gaps instead of repeating them', async () => {
    const riskyCase = await testCase('Risky case');
    const calmCase = await testCase('Calm case');
    const critical = await requirement('Critical without cases');
    const high = await requirement('High never executed', [calmCase]);
    await assess('requirement', high, 'high');
    await assess('test_case', riskyCase, 'critical');
    await assess('requirement', critical, 'critical');

    const list = await gaps();
    const found = index(list);
    expect(found[`critical_risk_uncovered:${critical}`]).toBe('no_cases');
    expect(found[`requirement_uncovered:${critical}`]).toBeUndefined();
    expect(found[`high_risk_not_executed:${high}`]).toBe('never_executed');
    expect(found[`covered_not_executed:${high}`]).toBeUndefined();
    expect(found[`critical_risk_not_executed:${riskyCase}`]).toBe('never_executed');
    // A low/medium case is not a gap of its own.
    expect(list.data.some((gap) => gap.entity.id === calmCase)).toBe(false);
    expect(list.data.find((gap) => gap.entity.id === critical)).toMatchObject({
      severity: 'critical',
      risk: { level: 'critical' },
    });
    expect(list.data[0]?.severity).toBe('critical');

    const onlyCritical = await gaps('&riskLevel=critical');
    expect(onlyCritical.data.map((gap) => gap.entity.id).sort()).toEqual(
      [critical, riskyCase].sort(),
    );
    expect((await gaps('&severity=high')).data.map((gap) => gap.entity.id)).toEqual([high]);
    expect((await gaps('&type=critical_risk_uncovered')).meta.total).toBe(1);

    // Passing evidence closes the not-executed gap of the risky case.
    await run({ [riskyCase]: 'P' });
    expect(index(await gaps())[`critical_risk_not_executed:${riskyCase}`]).toBeUndefined();
  });

  it('honours the review policy and the unapproved-coverage setting', async () => {
    const lead = await acme.addMember('qa_lead');
    const unapproved = await testCase('Unapproved');
    const approved = await testCase('Approved');
    ok(
      await post(`/api/v1/test-cases/${approved}/reviews`, {
        reviewerIds: [lead.userId],
        version: 1,
      }),
      201,
    );
    ok(
      await post(
        `/api/v1/test-cases/${approved}/reviews/current/decision`,
        { decision: 'approved', version: 1 },
        lead,
      ),
    );
    const pending = await requirement('Pending review', [unapproved]);
    const reviewed = await requirement('Reviewed', [approved]);
    const riskyPending = await requirement('Risky pending', [unapproved]);
    await assess('requirement', riskyPending, 'high');

    // Review optional: unapproved cases count as coverage.
    expect(index(await gaps('&entityType=requirement'))[`requirement_uncovered:${pending}`]).toBe(
      undefined,
    );

    ok(
      await put('/api/v1/test-case-review-settings', {
        projectId: acme.projectId,
        reviewRequired: true,
        approvalMode: 'unanimous',
        requiredApprovals: 1,
      }),
    );
    const required = await gaps('&entityType=requirement');
    const found = index(required);
    expect(found[`requirement_uncovered:${pending}`]).toBe('only_unapproved');
    expect(found[`high_risk_uncovered:${riskyPending}`]).toBe('only_unapproved');
    expect(found[`requirement_uncovered:${reviewed}`]).toBeUndefined();
    expect(found[`covered_not_executed:${reviewed}`]).toBe('never_executed');
    expect(required.settings).toMatchObject({ reviewRequired: true });

    // A newer version than the approved one no longer counts.
    ok(
      await request(
        'PATCH',
        `/api/v1/test-cases/${approved}`,
        as(acme.owner, { title: 'Approved v2', version: 1 }),
      ),
    );
    expect(index(await gaps('&entityType=requirement'))[`requirement_uncovered:${reviewed}`]).toBe(
      'only_unapproved',
    );

    ok(
      await put(settingsPath(), {
        recentExecutionDays: 30,
        blockedCountsAsEvidence: false,
        unapprovedCountsAsCoverage: true,
      }),
    );
    const lenient = index(await gaps('&entityType=requirement'));
    expect(lenient[`requirement_uncovered:${pending}`]).toBeUndefined();
    expect(lenient[`covered_not_executed:${pending}`]).toBe('never_executed');
  });

  it('filters by entity, status and release, plan, cycle and environment scope', async () => {
    const [inRelease, inPlan, elsewhere] = [
      await testCase('In release'),
      await testCase('In plan'),
      await testCase('Elsewhere'),
    ];
    const releaseId = ok<{ id: string }>(
      await post('/api/v1/releases', { projectId: acme.projectId, name: 'R1', version: '1.0.0' }),
      201,
    ).id;
    const environmentId = ok<{ id: string }>(
      await post('/api/v1/environments', { projectId: acme.projectId, name: 'staging' }),
      201,
    ).id;
    await run({ [inRelease]: 'F' }, { releaseId, environment: 'staging' });
    await run({ [elsewhere]: 'P' });
    const releaseReq = await requirement('Release requirement', [inRelease]);
    const planReq = await requirement('Plan requirement', [inPlan]);
    const otherReq = await requirement('Other requirement', [elsewhere]);
    const releaseItem = await workItem('Release story', { releaseId });
    const other = await workItem('Other story');

    const release = index(await gaps(`&releaseId=${releaseId}`));
    expect(release).toEqual({
      [`coverage_failing:${releaseReq}`]: 'failed',
      [`work_item_uncovered:${releaseItem}`]: 'no_cases',
    });

    const environment = index(await gaps(`&environmentId=${environmentId}&entityType=requirement`));
    expect(environment[`coverage_failing:${releaseReq}`]).toBe('failed');
    // Results outside the environment do not count as evidence there.
    expect(environment[`covered_not_executed:${otherReq}`]).toBe('never_executed');

    const planId = ok<{ id: string }>(
      await post('/api/v1/test-plans', {
        projectId: acme.projectId,
        name: 'Plan',
        testCaseIds: [inPlan],
      }),
      201,
    ).id;
    expect(index(await gaps(`&testPlanId=${planId}`))).toEqual({
      [`covered_not_executed:${planReq}`]: 'never_executed',
    });
    ok(await post(`/api/v1/test-plans/${planId}/start`, {}));
    const cycleId = ok<{ id: string }>(
      await post('/api/v1/test-cycles', { testPlanId: planId, name: 'Cycle' }),
      201,
    ).id;
    ok(await post(`/api/v1/test-cycles/${cycleId}/start`, {}));
    expect(index(await gaps(`&testCycleId=${cycleId}`))).toEqual({
      [`covered_not_executed:${planReq}`]: 'never_executed',
    });

    expect(index(await gaps(`&requirementId=${otherReq}`))).toEqual({});
    expect(index(await gaps(`&workItemId=${other}`))).toEqual({
      [`work_item_uncovered:${other}`]: 'no_cases',
    });
    expect((await gaps('&entityType=work_item&status=done')).meta.total).toBe(0);
    expect((await gaps('&entityType=work_item&status=backlog')).meta.total).toBe(2);

    const foreignRelease = ok<{ id: string }>(
      await post(
        '/api/v1/releases',
        { projectId: globex.projectId, name: 'G1', version: '1.0.0' },
        globex.owner,
        globex,
      ),
      201,
    ).id;
    expect((await get(`${gapsPath()}?releaseId=${foreignRelease}`)).statusCode).toBe(404);
    expect((await get(`${gapsPath()}?type=nope`)).statusCode).toBe(400);
  });

  it('isolates tenants and projects and enforces permissions, validation and audit', async () => {
    await requirement('Acme requirement');
    expect((await gaps()).meta.total).toBe(1);

    expect((await get(gapsPath(), globex.owner, globex)).statusCode).toBe(404);
    expect(ok<GapList>(await get(gapsPath(globex), globex.owner, globex)).meta.total).toBe(0);
    const outsider = await acme.addMember('tester', 'outsider', { projectAccess: false });
    expect((await get(gapsPath(), outsider)).statusCode).toBe(404);

    const defaults = ok<{ customized: boolean; recentExecutionDays: number }>(
      await get(settingsPath()),
    );
    expect(defaults).toMatchObject({ customized: false, recentExecutionDays: 30 });

    const tester = await acme.addMember('tester');
    expect((await get(gapsPath(), tester)).statusCode).toBe(200);
    const body = {
      recentExecutionDays: 7,
      blockedCountsAsEvidence: true,
      unapprovedCountsAsCoverage: false,
    };
    expect((await put(settingsPath(), body, tester)).statusCode).toBe(403);
    expect((await put(settingsPath(), { ...body, recentExecutionDays: 0 })).statusCode).toBe(400);
    expect((await put(settingsPath(), { ...body, recentExecutionDays: 366 })).statusCode).toBe(400);
    expect((await put(`${gapsPath(globex)}/settings`, body)).statusCode).toBe(404);

    const lead = await acme.addMember('qa_lead');
    const saved = ok<{ customized: boolean; recentExecutionDays: number }>(
      await put(settingsPath(), body, lead),
    );
    expect(saved).toMatchObject({ customized: true, recentExecutionDays: 7 });
    const audit = await owner.auditLog.findMany({ where: { entityType: 'CoverageGapSetting' } });
    expect(audit).toHaveLength(1);
    expect(audit[0]?.changes).toMatchObject({
      before: { recentExecutionDays: 30 },
      after: { recentExecutionDays: 7 },
    });
    // Globex still reads the defaults.
    expect(
      ok<{ customized: boolean }>(await get(`${gapsPath(globex)}/settings`, globex.owner, globex)),
    ).toMatchObject({ customized: false });

    const appRole = new PrismaClient({ datasources: { db: { url: appRoleUrl() } } });
    try {
      await expect(
        appRole.$executeRawUnsafe(`DELETE FROM "coverage_gap_settings"`),
      ).rejects.toThrow();
    } finally {
      await appRole.$disconnect();
    }

    ok(
      await request(
        'PUT',
        `/api/v1/projects/${acme.projectId}/permissions/members/${tester.userId}`,
        as(acme.owner, { overrides: [{ permission: 'analytics.read', effect: 'revoke' }] }),
      ),
    );
    expect((await get(gapsPath(), tester)).statusCode).toBe(403);
    expect((await get(settingsPath(), tester)).statusCode).toBe(403);
  });
});
