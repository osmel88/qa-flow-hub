import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TenantContextService } from '../src/database/tenant-context.service';
import { HistoryService } from '../src/modules/history/history.service';
import { createTestApp } from './utils/create-test-app';
import { TestAccount, TestWorkspace, createWorkspace, injector } from './utils/workspace';

/**
 * Risk-based testing (S7-F9), with the API connected as `qaflow_app` so every
 * read and the assessment upsert run under Row Level Security: the documented
 * score, manual override, filters, plan/cycle coverage, readiness rules,
 * tenant isolation, permissions and audit.
 */
describe('Risk-based testing', () => {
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

  let suiteId = '';
  beforeEach(() => {
    suiteId = '';
  });
  const testCase = async (title: string): Promise<string> => {
    if (suiteId === '') {
      suiteId = ok<{ id: string }>(
        await post('/api/v1/test-suites', { projectId: acme.projectId, name: 'Checkout' }),
        201,
      ).id;
    }
    return ok<{ id: string }>(await post('/api/v1/test-cases', { suiteId, title }), 201).id;
  };
  const STATUS: Record<string, string> = { P: 'passed', F: 'failed', B: 'blocked', S: 'skipped' };
  /** One run over `statuses` (one case each; `U` stays untested); returns result ids by case. */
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

  interface Reason {
    code: string;
    source: string;
    severity: string;
    count: number;
    message: string;
    items: Array<{ kind: string; id: string; label: string }>;
  }
  interface Readiness {
    release: { id: string; name: string };
    project: { id: string; key: string };
    decision: string;
    reasons: Reason[];
    blockers: Reason[];
    warnings: Reason[];
    metrics: {
      qualityGates: {
        gates: Array<{ name: string; required: boolean; result: string }>;
        failed: number;
      };
      execution: {
        runs: Array<{ id: string }>;
        kpis: { planned: number; executed: number; pending: number; verdicts: number };
        rates: { passRate: number | null; failedRate: number | null; insufficientData: boolean };
      };
      plans: Array<{ id: string; status: string; completion: number }>;
      cycles: Array<{ id: string; status: string }>;
      defects: { open: number; bySeverity: Record<string, number>; reopened: number };
      requirements: {
        total: number;
        covered: number;
        uncovered: number;
        coveredNotExecuted: number;
        failing: number;
        coverage: number | null;
      };
      flaky: Record<string, number>;
      exploratory: Record<string, number>;
    };
    thresholds: { minVerdicts: number; maxFailedRate: number };
    computedAt: string;
  }
  const readinessPath = (releaseId: string) => `/api/v1/releases/${releaseId}/readiness`;
  const readiness = async (releaseId: string, account = acme.owner) =>
    ok<Readiness>(await get(readinessPath(releaseId), account));
  const codes = (reasons: Reason[]) => reasons.map((r) => r.code);

  const release = async (workspace = acme) =>
    ok<{ id: string }>(
      await post(
        '/api/v1/releases',
        { projectId: workspace.projectId, name: 'Release 1', version: '1.0.0' },
        workspace.owner,
        workspace,
      ),
      201,
    ).id;
  const cases = async (count: number): Promise<string[]> => {
    const ids: string[] = [];
    for (let i = 1; i <= count; i += 1) ids.push(await testCase(`Case ${i}`));
    return ids;
  };
  const statuses = (ids: string[], status: string) =>
    Object.fromEntries(ids.map((id) => [id, status]));
  const requirementFor = async (title: string, testCaseIds: string[]) => {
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

  interface Factor {
    code: string;
    points: number;
    max: number;
    values: Record<string, unknown>;
    reason: string;
  }
  interface Risk {
    entity: { type: string; id: string; key: string };
    score: number;
    computedLevel: string;
    manualLevel: string | null;
    level: string;
    priority: string;
    linkedCases: number;
    factors: Factor[];
    assessment: { impact: number | null; manualLevel: string | null; rationale: string | null };
  }
  const RISK = '/api/v1/risk';
  const put = (path: string, body: object, account: TestAccount = acme.owner, workspace = acme) =>
    request('PUT', path, as(account, body, workspace));
  const risk = async (type: string, id: string) => ok<Risk>(await get(`${RISK}/${type}/${id}`));
  const assess = (type: string, id: string, body: object, account: TestAccount = acme.owner) =>
    put(`${RISK}/${type}/${id}`, body, account);
  const listRisk = async (filter = '', account = acme.owner) =>
    ok<{ data: Risk[]; meta: { total: number } }>(
      await get(`${RISK}?projectId=${acme.projectId}${filter}`, account),
    );
  const points = (view: Risk) => Object.fromEntries(view.factors.map((f) => [f.code, f.points]));
  const createRequirement = async (title: string, priority = 'medium') =>
    ok<{ id: string; key: string }>(
      await post('/api/v1/requirements', { projectId: acme.projectId, title, priority }),
      201,
    );
  const linkCase = async (requirementId: string, targetId: string) =>
    ok(
      await post('/api/v1/traceability/links', {
        sourceType: 'requirement',
        sourceId: requirementId,
        targetType: 'test_case',
        targetId,
        linkType: 'verifies',
      }),
      201,
    );

  /** A failed case with a critical defect, a critical requirement verifying it and a work item. */
  const scenario = async () => {
    const failing = await testCase('Pay with card');
    const { results } = await run({ [failing]: 'F' });
    ok(
      await post('/api/v1/defects', {
        projectId: acme.projectId,
        title: 'Card declined',
        severity: 'critical',
        testResultId: results[failing],
      }),
      201,
    );
    const covered = await createRequirement('Card payments', 'critical');
    await linkCase(covered.id, failing);
    const uncovered = await createRequirement('Gift cards', 'low');
    const workItemId = ok<{ id: string }>(
      await post('/api/v1/work-items', { projectId: acme.projectId, type: 'story', title: 'Pay' }),
      201,
    ).id;
    ok(await post(`/api/v1/requirements/${covered.id}/work-items`, { workItemId }));
    return { failing, covered: covered.id, uncovered: uncovered.id, workItemId };
  };

  it('derives an explainable score from the documented factors', async () => {
    const { failing, covered, uncovered, workItemId } = await scenario();

    const testCaseRisk = await risk('test_case', failing);
    expect(points(testCaseRisk)).toEqual({
      impact_probability: 10,
      defect_history: 2,
      open_defect_severity: 15,
      coverage: 0,
      recent_results: 10,
      flaky: 0,
      // Creation is not a significant change: only later content versions count.
      recent_change: 0,
    });
    expect(testCaseRisk).toMatchObject({
      score: 37,
      level: 'medium',
      priority: 'P3',
      manualLevel: null,
    });
    expect(testCaseRisk.factors.every((f) => f.reason.length > 0 && f.points <= f.max)).toBe(true);
    expect(testCaseRisk.factors[0]?.values).toMatchObject({ impact: 2, impactSource: 'priority' });

    // The critical requirement inherits the facts of the case that verifies it.
    const requirementRisk = await risk('requirement', covered);
    expect(points(requirementRisk)).toMatchObject({ impact_probability: 20, coverage: 0 });
    expect(requirementRisk).toMatchObject({
      score: 47,
      level: 'high',
      priority: 'P2',
      linkedCases: 1,
    });

    const uncoveredRisk = await risk('requirement', uncovered);
    expect(points(uncoveredRisk)).toMatchObject({ impact_probability: 5, coverage: 10 });
    expect(uncoveredRisk).toMatchObject({ score: 15, level: 'low', linkedCases: 0 });

    // A work item reaches cases through its linked requirements.
    const workItemRisk = await risk('work_item', workItemId);
    expect(workItemRisk).toMatchObject({ score: 37, linkedCases: 1 });
  });

  it('filters and sorts by risk', async () => {
    const { failing, covered, uncovered } = await scenario();
    const all = await listRisk();
    expect(all.meta.total).toBe(4);
    expect(all.data.map((row) => row.score)).toEqual([47, 37, 37, 15]);
    expect((await listRisk('&minLevel=high')).data.map((r) => r.entity.id)).toEqual([covered]);
    expect(
      (await listRisk('&level=medium&entityType=test_case')).data.map((r) => r.entity.id),
    ).toEqual([failing]);
    expect((await listRisk('&priority=P2')).data.map((r) => r.entity.id)).toEqual([covered]);
    expect(
      (await listRisk('&entityType=requirement&sort=score&order=asc')).data.map((r) => r.entity.id),
    ).toEqual([uncovered, covered]);
    expect((await listRisk('&q=gift')).data.map((r) => r.entity.id)).toEqual([uncovered]);
    expect((await get(`${RISK}?projectId=${acme.projectId}&minLevel=huge`)).statusCode).toBe(400);
  });

  it('applies manual impact, probability and level, audited, for risk.manage only', async () => {
    const { failing } = await scenario();
    const tester = await acme.addMember('tester');
    const lead = await acme.addMember('qa_lead');

    expect(
      (await assess('test_case', failing, { manualLevel: 'critical' }, tester)).statusCode,
    ).toBe(403);
    expect((await assess('test_case', failing, { impact: 5 }, lead)).statusCode).toBe(400);

    const raised = ok<Risk>(
      await assess('test_case', failing, { impact: 4, probability: 4 }, lead),
    );
    expect(points(raised)['impact_probability']).toBe(40);
    expect(raised).toMatchObject({
      score: 67,
      computedLevel: 'high',
      level: 'high',
      priority: 'P2',
    });

    const overridden = ok<Risk>(
      await assess(
        'test_case',
        failing,
        { manualLevel: 'low', rationale: 'Feature flag off' },
        lead,
      ),
    );
    expect(overridden).toMatchObject({
      score: 67,
      computedLevel: 'high',
      manualLevel: 'low',
      level: 'low',
      priority: 'P4',
      assessment: { impact: 4, manualLevel: 'low', rationale: 'Feature flag off' },
    });

    const cleared = ok<Risk>(await assess('test_case', failing, { manualLevel: null }, lead));
    expect(cleared).toMatchObject({ manualLevel: null, level: 'high' });

    expect(
      await owner.auditLog.count({
        where: {
          entityType: 'TestCase',
          entityId: failing,
          summary: { contains: 'risk assessment' },
        },
      }),
    ).toBe(3);

    // The app role edits assessments in place but never deletes them.
    const appRole = new PrismaClient({ datasources: { db: { url: appRoleUrl() } } });
    try {
      await expect(appRole.$executeRawUnsafe(`DELETE FROM "risk_assessments"`)).rejects.toThrow();
    } finally {
      await appRole.$disconnect();
    }
  });

  it('shows the risk coverage of plans and cycles and the project gaps', async () => {
    const [critical, other] = (await cases(2)) as [string, string];
    ok(await assess('test_case', critical, { manualLevel: 'critical' }));
    const gap = await createRequirement('Refunds');
    ok(await assess('requirement', gap.id, { manualLevel: 'high' }));

    const planId = ok<{ id: string }>(
      await post('/api/v1/test-plans', {
        projectId: acme.projectId,
        name: 'Plan',
        suiteIds: [suiteId],
      }),
      201,
    ).id;
    ok(await post(`/api/v1/test-plans/${planId}/start`, {}));
    interface Scope {
      cases: Array<{ testCaseId: string; level: string; status: string }>;
      coverage: { highRisk: number; executed: number; percent: number | null };
      unexecutedHighRisk: Array<{ testCaseId: string }>;
      uncoveredHighRiskRequirements: Array<{ id: string }>;
    }
    const plan = ok<Scope>(await get(`${RISK}/test-plans/${planId}`));
    expect(plan.cases[0]).toMatchObject({ testCaseId: critical, level: 'critical' });
    expect(plan.coverage).toEqual({ highRisk: 1, executed: 0, percent: 0 });
    expect(plan.unexecutedHighRisk.map((c) => c.testCaseId)).toEqual([critical]);
    // The gap is not verified by a plan case nor implemented in the plan's release.
    expect(plan.uncoveredHighRiskRequirements).toEqual([]);

    const cycleId = ok<{ id: string }>(
      await post('/api/v1/test-cycles', { testPlanId: planId, name: 'Cycle one' }),
      201,
    ).id;
    ok(await post(`/api/v1/test-cycles/${cycleId}/start`, {}));
    const runId = ok<{ id: string }>(
      await post('/api/v1/test-runs', {
        projectId: acme.projectId,
        name: 'Cycle run',
        selection: { testCaseIds: [critical, other] },
      }),
      201,
    ).id;
    ok(await post(`/api/v1/test-cycles/${cycleId}/runs`, { testRunId: runId }));
    const rows = ok<{ data: Array<{ id: string; testCaseId: string }> }>(
      await get(`/api/v1/test-runs/${runId}/cases?pageSize=100`),
    ).data;
    const row = rows.find((r) => r.testCaseId === critical);
    ok(
      await post(`/api/v1/test-runs/${runId}/cases/${row?.id}/results`, { status: 'passed' }),
      201,
    );
    const cycle = ok<Scope>(await get(`${RISK}/test-cycles/${cycleId}`));
    expect(cycle.coverage).toEqual({ highRisk: 1, executed: 1, percent: 100 });
    expect(cycle.unexecutedHighRisk).toEqual([]);

    const summary = ok<{
      byLevel: Record<string, Record<string, number>>;
      uncoveredHighRisk: Array<{ id: string }>;
      unexecutedHighRisk: Array<{ id: string }>;
    }>(await get(`${RISK}/summary?projectId=${acme.projectId}`));
    expect(summary.byLevel['test_case']?.['critical']).toBe(1);
    expect(summary.uncoveredHighRisk.map((r) => r.id)).toEqual([gap.id]);
    expect(summary.unexecutedHighRisk).toEqual([]);
  });

  it('adds high/critical risk gaps to release readiness as warnings and blockers', async () => {
    const releaseId = await release();
    const ids = await cases(6);
    const [notRun] = ids as [string];
    await run({ ...statuses(ids.slice(1), 'P'), [notRun]: 'U' }, { releaseId });
    const gap = await createRequirement('Refunds');
    await requirementFor('Covered', ids.slice(1));

    ok(await assess('requirement', gap.id, { manualLevel: 'high' }));
    ok(await assess('test_case', notRun, { manualLevel: 'high' }));
    let view = await readiness(releaseId);
    expect(view.decision).toBe('go_with_risks');
    const highUncovered = view.warnings.find((r) => r.code === 'high_risk_uncovered');
    expect(highUncovered).toMatchObject({ source: 'coverage', severity: 'warning', count: 1 });
    expect(highUncovered?.items[0]).toMatchObject({ kind: 'requirement', id: gap.id });
    expect(codes(view.warnings)).toContain('high_risk_not_executed');
    expect((view.metrics as unknown as { risk: Record<string, number> }).risk).toMatchObject({
      high: 2,
      uncovered: 1,
      notExecuted: 1,
    });

    ok(await assess('requirement', gap.id, { manualLevel: 'critical' }));
    ok(await assess('test_case', notRun, { manualLevel: 'critical' }));
    view = await readiness(releaseId);
    expect(view.decision).toBe('no_go');
    expect(codes(view.blockers)).toEqual(['critical_risk_uncovered', 'critical_risk_not_executed']);
    expect(view.blockers[1]?.items[0]).toMatchObject({ kind: 'test_case', id: notRun });
  });

  it('isolates tenants and projects and honours a project-level revoke', async () => {
    const { failing } = await scenario();
    expect((await get(`${RISK}/test_case/${failing}`, globex.owner, globex)).statusCode).toBe(404);
    expect(
      (await put(`${RISK}/test_case/${failing}`, { manualLevel: 'low' }, globex.owner, globex))
        .statusCode,
    ).toBe(404);
    const foreign = ok<{ data: Risk[] }>(
      await get(`${RISK}?projectId=${acme.projectId}`, globex.owner, globex),
    );
    expect(foreign.data).toEqual([]);
    expect((await get(`${RISK}/defect/${failing}`)).statusCode).toBe(404);
    expect((await get(`${RISK}/requirement/${failing}`)).statusCode).toBe(404);

    const outsider = await acme.addMember('tester', 'outsider', { projectAccess: false });
    expect((await get(`${RISK}/test_case/${failing}`, outsider)).statusCode).toBe(404);

    const viewer = await acme.addMember('viewer');
    expect((await get(`${RISK}/test_case/${failing}`, viewer)).statusCode).toBe(200);
    expect((await assess('test_case', failing, { manualLevel: 'low' }, viewer)).statusCode).toBe(
      403,
    );
    ok(
      await request(
        'PUT',
        `/api/v1/projects/${acme.projectId}/permissions/members/${viewer.userId}`,
        as(acme.owner, { overrides: [{ permission: 'analytics.read', effect: 'revoke' }] }),
      ),
    );
    expect((await get(`${RISK}/test_case/${failing}`, viewer)).statusCode).toBe(403);
    expect((await get(`${RISK}?projectId=${acme.projectId}`, viewer)).statusCode).toBe(403);
  });

  // --- S7-F9 debt fix -----------------------------------------------------------

  const patch = (path: string, body: object, account: TestAccount = acme.owner) =>
    request('PATCH', path, as(account, body));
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
  const factor = (view: Risk, code: string) => view.factors.find((f) => f.code === code);

  it('covers a work item with directly linked test cases, audited and isolated', async () => {
    const caseId = await testCase('Direct case');
    const itemId = await workItem('Direct story');
    expect((await risk('work_item', itemId)).linkedCases).toBe(0);

    const linked = ok<{ created: boolean }>(
      await post(`/api/v1/work-items/${itemId}/test-cases`, { testCaseId: caseId }),
    );
    expect(linked.created).toBe(true);
    expect(
      ok<{ created: boolean }>(
        await post(`/api/v1/work-items/${itemId}/test-cases`, { testCaseId: caseId }),
      ).created,
    ).toBe(false);
    const list = ok<Array<{ testCaseId: string }>>(
      await get(`/api/v1/work-items/${itemId}/test-cases`),
    );
    expect(list.map((row) => row.testCaseId)).toEqual([caseId]);
    const covered = await risk('work_item', itemId);
    expect(covered.linkedCases).toBe(1);
    expect(points(covered)['coverage']).toBe(0);

    // Inherited and direct cases are merged without double counting.
    const requirement = await createRequirement('Direct requirement');
    await linkCase(requirement.id, caseId);
    ok(await post(`/api/v1/requirements/${requirement.id}/work-items`, { workItemId: itemId }));
    expect((await risk('work_item', itemId)).linkedCases).toBe(1);

    const viewer = await acme.addMember('viewer');
    expect(
      (await post(`/api/v1/work-items/${itemId}/test-cases`, { testCaseId: caseId }, viewer))
        .statusCode,
    ).toBe(403);
    expect(
      (
        await post(
          `/api/v1/work-items/${itemId}/test-cases`,
          { testCaseId: caseId },
          globex.owner,
          globex,
        )
      ).statusCode,
    ).toBe(404);
    const foreignCase = ok<{ id: string }>(
      await post(
        '/api/v1/test-cases',
        {
          suiteId: ok<{ id: string }>(
            await post(
              '/api/v1/test-suites',
              { projectId: globex.projectId, name: 'Globex suite' },
              globex.owner,
              globex,
            ),
            201,
          ).id,
          title: 'Foreign case',
        },
        globex.owner,
        globex,
      ),
      201,
    ).id;
    expect(
      (await post(`/api/v1/work-items/${itemId}/test-cases`, { testCaseId: foreignCase }))
        .statusCode,
    ).toBe(404);

    expect(
      (await request('DELETE', `/api/v1/work-items/${itemId}/test-cases/${caseId}`, as(acme.owner)))
        .statusCode,
    ).toBe(204);
    expect(await owner.auditLog.count({ where: { entityType: 'WorkItemTestCase' } })).toBe(2);
  });

  it('counts only significant content changes as recent change', async () => {
    const requirement = await createRequirement('Content requirement');
    const caseId = await testCase('Content case');
    const itemId = await workItem('Content story');
    const recent = async (type: string, id: string) =>
      factor(await risk(type, id), 'recent_change');

    // Creation and administrative edits do not count.
    ok(await post(`/api/v1/requirements/${requirement.id}/status`, { status: 'in_review' }), 200);
    ok(await patch(`/api/v1/requirements/${requirement.id}`, { priority: 'high' }));
    ok(await patch(`/api/v1/work-items/${itemId}`, { status: 'ready', priority: 'high' }));
    ok(await patch(`/api/v1/test-cases/${caseId}`, { tags: ['smoke'] }));
    expect((await recent('requirement', requirement.id))?.points).toBe(0);
    expect((await recent('work_item', itemId))?.points).toBe(0);

    ok(await patch(`/api/v1/requirements/${requirement.id}`, { description: 'Now with refunds' }));
    ok(await patch(`/api/v1/work-items/${itemId}`, { title: 'Content story v2' }));
    ok(await patch(`/api/v1/test-cases/${caseId}`, { expectedResult: 'Receipt shown' }));
    expect(await recent('requirement', requirement.id)).toMatchObject({
      points: 5,
      values: { source: 'requirement_version' },
    });
    expect(await recent('work_item', itemId)).toMatchObject({
      points: 5,
      values: { source: 'work_item_edit' },
    });
    expect(await recent('test_case', caseId)).toMatchObject({
      points: 5,
      values: { source: 'test_case_version' },
    });
  });

  it('stores a validated per-project configuration, audited, for risk.manage only', async () => {
    const requirement = await createRequirement('Configured');
    const defaults = ok<{ customized: boolean; config: { weights: Record<string, number> } }>(
      await get(`${RISK}/settings?projectId=${acme.projectId}`),
    );
    expect(defaults.customized).toBe(false);
    expect(defaults.config.weights['impact_probability']).toBe(40);
    expect((await risk('requirement', requirement.id)).score).toBe(20);

    const config = {
      weights: {
        impact_probability: 20,
        defect_history: 10,
        open_defect_severity: 15,
        coverage: 30,
        recent_results: 10,
        flaky: 10,
        recent_change: 5,
      },
      thresholds: { critical: 60, high: 35, medium: 10 },
      windows: { defectHistoryDays: 30, recentChangeDays: 7 },
      defaultProbability: 2,
    };
    const tester = await acme.addMember('tester');
    const settingsPath = `${RISK}/settings?projectId=${acme.projectId}`;
    expect((await put(settingsPath, config, tester)).statusCode).toBe(403);
    expect(
      (await put(settingsPath, { ...config, thresholds: { critical: 10, high: 35, medium: 5 } }))
        .statusCode,
    ).toBe(400);
    expect(
      (await put(settingsPath, { ...config, weights: { ...config.weights, coverage: 31 } }))
        .statusCode,
    ).toBe(400);
    const lead = await acme.addMember('qa_lead');
    const saved = ok<{ customized: boolean; config: typeof config }>(
      await put(settingsPath, config, lead),
    );
    expect(saved).toMatchObject({ customized: true, config });

    const reweighted = await risk('requirement', requirement.id);
    expect(points(reweighted)).toMatchObject({ impact_probability: 5, coverage: 30 });
    expect(reweighted).toMatchObject({ score: 35, computedLevel: 'high' });
    expect(factor(reweighted, 'coverage')?.max).toBe(30);
    expect(await owner.auditLog.count({ where: { entityType: 'RiskSetting' } })).toBe(1);

    expect(
      (await get(`${RISK}/settings?projectId=${acme.projectId}`, globex.owner, globex)).statusCode,
    ).toBe(404);
    const appRole = new PrismaClient({ datasources: { db: { url: appRoleUrl() } } });
    try {
      await expect(appRole.$executeRawUnsafe(`DELETE FROM "risk_settings"`)).rejects.toThrow();
      await expect(appRole.$executeRawUnsafe(`DELETE FROM "risk_snapshots"`)).rejects.toThrow();
      await expect(
        appRole.$executeRawUnsafe(`UPDATE "risk_snapshots" SET "score" = 0`),
      ).rejects.toThrow();
    } finally {
      await appRole.$disconnect();
    }
  });

  it('records risk history only on change, from history passes, and replays it as a trend', async () => {
    const pass = () =>
      app
        .get(TenantContextService)
        .runForOrganization(acme.organizationId, () =>
          app.get(HistoryService).refreshProject(acme.projectId),
        );
    const requirement = await createRequirement('Tracked');
    // S8-F2: reads never write history; the history pass does, only on change.
    await risk('requirement', requirement.id);
    expect(await owner.riskSnapshot.count({ where: { entityId: requirement.id } })).toBe(0);
    await pass();
    await pass();
    ok(await assess('requirement', requirement.id, { manualLevel: 'critical' }));
    await pass();
    const rows = await owner.riskSnapshot.findMany({
      where: { entityId: requirement.id },
      orderBy: { recordedAt: 'asc' },
    });
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => Array.isArray(row.factors) && row.config !== null)).toBe(true);

    const history = ok<{ points: Array<{ score: number; level: string }> }>(
      await get(`${RISK}/requirement/${requirement.id}/history`),
    );
    expect(history.points.map((p) => p.level)).toEqual(['medium', 'critical']);
    expect(history.points.every((p) => p.score === 20)).toBe(true);

    const trend = ok<{ points: Array<{ date: string; critical: number; medium: number }> }>(
      await get(`${RISK}/trend?projectId=${acme.projectId}&days=7`),
    );
    const today = trend.points.at(-1);
    expect(today?.date).toBe(new Date().toISOString().slice(0, 10));
    expect(today).toMatchObject({ critical: 1, medium: 0 });

    expect(
      (await get(`${RISK}/requirement/${requirement.id}/history`, globex.owner, globex)).statusCode,
    ).toBe(404);
    const foreignTrend = await get(
      `${RISK}/trend?projectId=${acme.projectId}`,
      globex.owner,
      globex,
    );
    expect(foreignTrend.statusCode).toBe(404);
  });

  it('limits plan uncovered requirements to the plan scope and release', async () => {
    const releaseId = await release();
    const [inScope] = (await cases(1)) as [string];
    const verified = await createRequirement('Verified in plan', 'critical');
    await linkCase(verified.id, inScope);
    const releaseGap = await createRequirement('Release gap');
    ok(await assess('requirement', releaseGap.id, { manualLevel: 'high' }));
    const releaseItem = await workItem('Release story', { releaseId });
    ok(await post(`/api/v1/requirements/${releaseGap.id}/work-items`, { workItemId: releaseItem }));
    const projectGap = await createRequirement('Elsewhere');
    ok(await assess('requirement', projectGap.id, { manualLevel: 'critical' }));

    const planId = ok<{ id: string }>(
      await post('/api/v1/test-plans', {
        projectId: acme.projectId,
        name: 'Release plan',
        suiteIds: [suiteId],
        releaseId,
      }),
      201,
    ).id;
    const plan = ok<{ uncoveredHighRiskRequirements: Array<{ id: string }> }>(
      await get(`${RISK}/test-plans/${planId}`),
    );
    expect(plan.uncoveredHighRiskRequirements.map((r) => r.id)).toEqual([releaseGap.id]);
  });
});
