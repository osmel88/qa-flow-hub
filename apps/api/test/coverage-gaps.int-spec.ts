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
    extra: { environment?: string; environmentId?: string; releaseId?: string } = {},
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
    const inEnv = await run({ [inRelease]: 'F' }, { releaseId, environmentId });
    // The label is filled from the stable environment.
    expect(
      ok<{ environment: string; environmentId: string }>(
        await get(`/api/v1/test-runs/${inEnv.runId}`),
      ),
    ).toMatchObject({ environment: 'staging', environmentId });
    // A free-text label alone is not attributed to the environment, even with the same name.
    await run({ [elsewhere]: 'P' }, { environment: 'staging' });
    const releaseReq = await requirement('Release requirement', [inRelease]);
    const planReq = await requirement('Plan requirement', [inPlan]);
    const otherReq = await requirement('Other requirement', [elsewhere]);
    const releaseItem = await workItem('Release story', { releaseId });
    const other = await workItem('Other story');

    const release = index(await gaps(`&releaseId=${releaseId}`));
    // A release covers every live requirement (as its traceability does) and its work items.
    expect(release).toEqual({
      [`coverage_failing:${releaseReq}`]: 'failed',
      [`covered_not_executed:${planReq}`]: 'never_executed',
      [`covered_not_executed:${otherReq}`]: 'never_executed',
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

    const foreignEnvironment = ok<{ id: string }>(
      await post(
        '/api/v1/environments',
        { projectId: globex.projectId, name: 'staging' },
        globex.owner,
        globex,
      ),
      201,
    ).id;
    expect((await get(`${gapsPath()}?environmentId=${foreignEnvironment}`)).statusCode).toBe(404);
    const crossRun = await post('/api/v1/test-runs', {
      projectId: acme.projectId,
      name: 'Cross',
      environmentId: foreignEnvironment,
    });
    expect(crossRun.statusCode).toBe(404);
    ok(await post(`/api/v1/environments/${environmentId}/archive`, {}));
    expect(
      (
        await post('/api/v1/test-runs', {
          projectId: acme.projectId,
          name: 'Archived env',
          environmentId,
        })
      ).statusCode,
    ).toBe(400);
  });

  interface Readiness {
    decision: string;
    blockers: Array<{ code: string; items: Array<{ id: string; gap?: GapRef }> }>;
    warnings: Array<{ code: string; items: Array<{ id: string; gap?: GapRef }> }>;
  }
  interface GapRef {
    id: string;
    type: string;
    reason: string;
    priority: string | null;
    acceptance: { justification: string; acceptedBy: string | null } | null;
  }
  const readiness = async (releaseId: string) =>
    ok<Readiness>(await get(`/api/v1/releases/${releaseId}/readiness`));
  /** Five passed release verdicts so readiness is past its minimum sample. */
  const sample = async (releaseId: string) => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) ids.push(await testCase(`Sample ${i}`));
    await run(Object.fromEntries(ids.map((id) => [id, 'P'])), { releaseId });
  };
  const readinessGaps = (view: Readiness) =>
    [...view.blockers, ...view.warnings]
      .flatMap((reason) => reason.items.map((item) => item.gap?.id))
      .filter((id): id is string => id !== undefined)
      .sort();
  const codes = (reasons: Array<{ code: string }>) => reasons.map((r) => r.code);
  const acceptPath = () => `${gapsPath()}/acceptances`;

  it('feeds Release Readiness with exactly the release coverage gaps', async () => {
    const releaseId = ok<{ id: string }>(
      await post('/api/v1/releases', { projectId: acme.projectId, name: 'R2', version: '2.0.0' }),
      201,
    ).id;
    const [ran, notRun, failed] = [
      await testCase('Ran'),
      await testCase('Not run'),
      await testCase('Failed'),
    ];
    await run({ [ran]: 'P', [notRun]: 'U', [failed]: 'B' }, { releaseId });
    await sample(releaseId);
    const risky = await requirement('Risky refunds');
    const failing = await requirement('Failing checkout', [failed]);
    await requirement('Covered', [ran]);
    await workItem('Release story', { releaseId });

    await assess('requirement', risky, 'high');
    let view = await readiness(releaseId);
    let list = await gaps(`&releaseId=${releaseId}`);
    expect(readinessGaps(view)).toEqual(list.data.map((gap) => gap.id).sort());
    expect(view.decision).toBe('go_with_risks');
    const high = view.warnings.find((w) => w.code === 'high_risk_uncovered');
    expect(high?.items[0]?.gap).toMatchObject({
      id: `high_risk_uncovered:requirement:${risky}`,
      reason: 'no_cases',
      priority: 'P2',
      acceptance: null,
    });
    expect(codes(view.warnings)).toEqual(
      expect.arrayContaining(['coverage_failing', 'work_item_uncovered']),
    );

    // Failing coverage escalates with the item's risk.
    await assess('requirement', failing, 'critical');
    await assess('requirement', risky, 'critical');
    await assess('test_case', notRun, 'critical');
    view = await readiness(releaseId);
    list = await gaps(`&releaseId=${releaseId}`);
    expect(readinessGaps(view)).toEqual(list.data.map((gap) => gap.id).sort());
    expect(view.decision).toBe('no_go');
    expect(codes(view.blockers)).toEqual([
      'critical_risk_uncovered',
      'critical_risk_not_executed',
      'coverage_failing',
    ]);

    // Settings are shared: blocked counts as evidence, a window of 1 day makes nothing stale here.
    ok(
      await put(settingsPath(), {
        recentExecutionDays: 1,
        blockedCountsAsEvidence: true,
        unapprovedCountsAsCoverage: false,
      }),
    );
    view = await readiness(releaseId);
    list = await gaps(`&releaseId=${releaseId}`);
    expect(readinessGaps(view)).toEqual(list.data.map((gap) => gap.id).sort());
  });

  it('accepts known gaps with an audited justification and keeps critical uncovered blocking', async () => {
    const releaseId = ok<{ id: string }>(
      await post('/api/v1/releases', { projectId: acme.projectId, name: 'R3', version: '3.0.0' }),
      201,
    ).id;
    const notRun = await testCase('Not run');
    await run({ [notRun]: 'U' }, { releaseId });
    await sample(releaseId);
    await assess('test_case', notRun, 'critical');
    const uncovered = await requirement('Critical refunds');
    await assess('requirement', uncovered, 'critical');
    const notExecutedId = `critical_risk_not_executed:test_case:${notRun}`;
    const uncoveredId = `critical_risk_uncovered:requirement:${uncovered}`;

    expect((await readiness(releaseId)).decision).toBe('no_go');
    const tester = await acme.addMember('tester');
    const lead = await acme.addMember('qa_lead', 'lead');
    const body = { gapId: notExecutedId, justification: 'Covered by the hotfix smoke test' };
    expect((await post(acceptPath(), { gapId: notExecutedId })).statusCode).toBe(400);
    expect((await post(acceptPath(), { ...body, justification: 'short' })).statusCode).toBe(400);
    expect((await post(acceptPath(), body, tester)).statusCode).toBe(403);
    expect((await post(`${gapsPath(globex)}/acceptances`, body)).statusCode).toBe(404);
    expect((await post(acceptPath(), body, globex.owner, globex)).statusCode).toBe(404);
    expect(
      (
        await post(acceptPath(), {
          ...body,
          gapId: `requirement_uncovered:requirement:${uncovered}`,
        })
      ).statusCode,
    ).toBe(404);
    const past = new Date(Date.now() - DAY).toISOString();
    const far = new Date(Date.now() + 400 * DAY).toISOString();
    expect((await post(acceptPath(), { ...body, expiresAt: past })).statusCode).toBe(400);
    expect((await post(acceptPath(), { ...body, expiresAt: far })).statusCode).toBe(400);

    const accepted = ok<{ id: string; status: string; acceptedBy: { name: string } }>(
      await post(
        acceptPath(),
        { ...body, expiresAt: new Date(Date.now() + 7 * DAY).toISOString() },
        lead,
      ),
      201,
    );
    expect(accepted.status).toBe('active');
    expect((await post(acceptPath(), body, lead)).statusCode).toBe(409);
    ok(
      await post(
        acceptPath(),
        { gapId: uncoveredId, justification: 'Legal sign-off pending, tracked' },
        lead,
      ),
      201,
    );

    // The gaps stay listed and marked; only the degradable one leaves the blockers.
    const list = await gaps(`&releaseId=${releaseId}`);
    expect(list.data.map((gap) => gap.id)).toEqual(
      expect.arrayContaining([notExecutedId, uncoveredId]),
    );
    expect((list.summary as { accepted?: number }).accepted).toBe(2);
    expect((await gaps('&acceptance=unaccepted')).data.map((g) => g.id)).not.toContain(
      notExecutedId,
    );
    let view = await readiness(releaseId);
    expect(view.decision).toBe('no_go');
    expect(codes(view.blockers)).toEqual(['critical_risk_uncovered']);
    expect(view.blockers[0]?.items[0]?.gap?.acceptance).toMatchObject({
      justification: 'Legal sign-off pending, tracked',
    });
    expect(view.warnings.find((w) => w.code === 'coverage_gaps_accepted')?.items[0]?.gap?.id).toBe(
      notExecutedId,
    );

    // Covering the critical requirement leaves only the accepted gap: GO WITH RISKS.
    const cover = await testCase('Refund case');
    await run({ [cover]: 'P' }, { releaseId });
    ok(
      await post('/api/v1/traceability/links', {
        sourceType: 'requirement',
        sourceId: uncovered,
        targetType: 'test_case',
        targetId: cover,
        linkType: 'verifies',
      }),
      201,
    );
    view = await readiness(releaseId);
    expect(codes(view.blockers)).toEqual([]);
    expect(view.decision).toBe('go_with_risks');

    // Expiry: an expired acceptance no longer degrades the gap.
    await owner.coverageGapAcceptance.update({
      where: { id: accepted.id },
      data: { acceptedAt: new Date(Date.now() - 3 * DAY), expiresAt: new Date(Date.now() - DAY) },
    });
    view = await readiness(releaseId);
    expect(codes(view.blockers)).toEqual(['critical_risk_not_executed']);
    const expired = (await gaps()).data.find((gap) => gap.id === notExecutedId) as unknown as {
      acceptance: { status: string };
    };
    expect(expired.acceptance.status).toBe('expired');
    // Re-accepting an expired gap closes the old row and opens a new one.
    const renewed = ok<{ id: string }>(await post(acceptPath(), body, lead), 201);
    expect((await readiness(releaseId)).blockers).toEqual([]);

    // Revoke keeps the row as history.
    expect((await request('DELETE', `${acceptPath()}/${renewed.id}`, as(tester))).statusCode).toBe(
      403,
    );
    expect(
      (
        await request(
          'DELETE',
          `${gapsPath(globex)}/acceptances/${renewed.id}`,
          as(globex.owner, undefined, globex),
        )
      ).statusCode,
    ).toBe(404);
    ok(await request('DELETE', `${acceptPath()}/${renewed.id}`, as(lead)));
    expect((await request('DELETE', `${acceptPath()}/${renewed.id}`, as(lead))).statusCode).toBe(
      409,
    );
    expect(codes((await readiness(releaseId)).blockers)).toEqual(['critical_risk_not_executed']);
    const history = ok<Array<{ status: string }>>(
      await get(`${acceptPath()}?gapId=${encodeURIComponent(notExecutedId)}`, tester),
    );
    expect(history.map((row) => row.status).sort()).toEqual(['revoked', 'revoked']);
    expect((await get(acceptPath(), globex.owner, globex)).statusCode).toBe(404);

    const audit = await owner.auditLog.findMany({
      where: { entityType: 'CoverageGapAcceptance' },
      orderBy: { createdAt: 'asc' },
    });
    expect(audit.map((row) => row.action)).toEqual(['create', 'create', 'create', 'revoke']);
    expect(audit[0]?.changes).toMatchObject({
      after: { gapId: notExecutedId, justification: 'Covered by the hotfix smoke test' },
    });

    const appRole = new PrismaClient({ datasources: { db: { url: appRoleUrl() } } });
    try {
      await expect(
        appRole.$executeRawUnsafe(`DELETE FROM "coverage_gap_acceptances"`),
      ).rejects.toThrow();
    } finally {
      await appRole.$disconnect();
    }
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
