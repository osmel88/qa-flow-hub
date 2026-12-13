import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PrismaClient } from '@prisma/client';
import { DEFAULT_PROJECT_QUALITY_CONFIG, ProjectQualityConfig } from '@qa-flow-hub/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp } from './utils/create-test-app';
import { TestAccount, TestWorkspace, createWorkspace, injector } from './utils/workspace';

/**
 * Project quality configuration (S8-F3), with the API connected as
 * `qaflow_app`: one versioned row per project read by readiness, flaky
 * detection and QA metrics, and frozen into readiness snapshots.
 */
describe('Project quality configuration', () => {
  let app: NestFastifyApplication;
  let owner: PrismaClient;
  let appRole: PrismaClient;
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

  beforeAll(async () => {
    owner = new PrismaClient({ datasources: { db: { url: ownerUrl() } } });
    appRole = new PrismaClient({ datasources: { db: { url: appRoleUrl() } } });
    app = await createTestApp({ databaseUrl: appRoleUrl() });
  });

  afterAll(async () => {
    await app.close();
    await appRole.$disconnect();
    await owner.$disconnect();
  });

  let suiteId = '';
  beforeEach(async () => {
    await truncate();
    acme = await createWorkspace(app, { emailPrefix: 'acme-owner', slug: 'acme' });
    globex = await createWorkspace(app, {
      emailPrefix: 'globex-owner',
      slug: 'globex',
      projectKey: 'GLX',
    });
    suiteId = '';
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
  const patch = (path: string, body: object, account = acme.owner) =>
    request('PATCH', path, as(account, body));

  interface Settings {
    projectId: string;
    version: number;
    customized: boolean;
    config: ProjectQualityConfig;
    defaults: ProjectQualityConfig;
    gateEnvironment: { id: string; name: string } | null;
    gateEnvironmentUnavailable: boolean;
    updatedAt: string | null;
    updatedBy: { id: string } | null;
  }
  const settingsPath = (workspace = acme) =>
    `/api/v1/projects/${workspace.projectId}/quality-settings`;
  const settings = async (account = acme.owner) => ok<Settings>(await get(settingsPath(), account));
  const configWith = (mutate: (config: ProjectQualityConfig) => void): ProjectQualityConfig => {
    const config = structuredClone(DEFAULT_PROJECT_QUALITY_CONFIG);
    mutate(config);
    return config;
  };
  const save = (
    version: number,
    mutate: (config: ProjectQualityConfig) => void,
    account = acme.owner,
    workspace = acme,
  ) =>
    request(
      'PUT',
      settingsPath(workspace),
      as(account, { version, config: configWith(mutate) }, workspace),
    );

  const testCase = async (title: string): Promise<string> => {
    if (suiteId === '') {
      suiteId = ok<{ id: string }>(
        await post('/api/v1/test-suites', { projectId: acme.projectId, name: 'Quality' }),
        201,
      ).id;
    }
    return ok<{ id: string }>(await post('/api/v1/test-cases', { suiteId, title }), 201).id;
  };
  const STATUS: Record<string, string> = { P: 'passed', F: 'failed', B: 'blocked' };
  /** One run per step; `patterns[case][step]` is the result recorded at that step. */
  const execute = async (patterns: Record<string, string>, releaseId?: string) => {
    const ids = Object.keys(patterns);
    const length = Math.max(...Object.values(patterns).map((pattern) => pattern.length));
    for (let step = 0; step < length; step += 1) {
      const runId = ok<{ id: string }>(
        await post('/api/v1/test-runs', {
          projectId: acme.projectId,
          name: `Run ${step}`,
          selection: { testCaseIds: ids.filter((id) => patterns[id]?.[step] !== undefined) },
          ...(releaseId === undefined ? {} : { releaseId }),
        }),
        201,
      ).id;
      const rows = ok<{ data: Array<{ id: string; testCaseId: string }> }>(
        await get(`/api/v1/test-runs/${runId}/cases?pageSize=100`),
      ).data;
      for (const row of rows) {
        const char = patterns[row.testCaseId]?.[step];
        if (char !== undefined) {
          ok(
            await post(`/api/v1/test-runs/${runId}/cases/${row.id}/results`, {
              status: STATUS[char],
            }),
            201,
          );
        }
      }
    }
  };
  const release = async () =>
    ok<{ id: string }>(
      await post('/api/v1/releases', {
        projectId: acme.projectId,
        name: 'Release 1',
        version: '1.0.0',
      }),
      201,
    ).id;
  const environment = async (name: string, workspace = acme) =>
    ok<{ id: string }>(
      await post(
        '/api/v1/environments',
        { projectId: workspace.projectId, name },
        workspace.owner,
        workspace,
      ),
      201,
    ).id;

  interface Reason {
    code: string;
    count: number;
  }
  interface Readiness {
    decision: string;
    blockers: Reason[];
    warnings: Reason[];
    thresholds: { minVerdicts: number; maxFailedRate: number };
    configuration: {
      version: number;
      customized: boolean;
      minVerdicts: number;
      gateEnvironment: { id: string; name: string } | null;
      severities: Record<string, string>;
    } | null;
    metrics: {
      plans: Array<{ id: string; readinessRequired: boolean }>;
      cycles: Array<{ id: string; readinessRequired: boolean }>;
    };
  }
  const readiness = async (releaseId: string) =>
    ok<Readiness>(await get(`/api/v1/releases/${releaseId}/readiness`));
  const codes = (reasons: Reason[]) => reasons.map((r) => r.code);

  it('serves the defaults to a project that never saved a configuration', async () => {
    const view = await settings();
    expect(view).toMatchObject({
      projectId: acme.projectId,
      version: 0,
      customized: false,
      config: DEFAULT_PROJECT_QUALITY_CONFIG,
      defaults: DEFAULT_PROJECT_QUALITY_CONFIG,
      gateEnvironment: null,
      updatedAt: null,
      updatedBy: null,
    });
    expect(await owner.projectQualitySetting.count()).toBe(0);

    const releaseId = await release();
    const ready = await readiness(releaseId);
    expect(ready.thresholds).toEqual({ minVerdicts: 5, maxFailedRate: 10 });
    expect(ready.configuration).toMatchObject({ version: 0, customized: false });

    const metrics = ok<{ settings: object }>(
      await get(`/api/v1/projects/${acme.projectId}/qa-metrics`),
    );
    expect(metrics.settings).toEqual({ ...DEFAULT_PROJECT_QUALITY_CONFIG.qaMetrics, version: 0 });
  });

  it('saves versioned, audited changes and refuses a stale version', async () => {
    const first = ok<Settings>(await save(0, (c) => (c.flaky.window = 30)));
    expect(first).toMatchObject({ version: 1, customized: true });
    expect(first.config.flaky.window).toBe(30);
    expect(first.updatedBy?.id).toBe(acme.owner.userId);
    expect(first.updatedAt).not.toBeNull();

    // Somebody else's editor still holds version 0 (first save) or 1.
    const stale = await save(0, (c) => (c.qaMetrics.minVerdicts = 3));
    expect(stale.statusCode).toBe(409);
    const second = ok<Settings>(
      await save(1, (c) => {
        c.flaky.window = 30;
        c.qaMetrics.minVerdicts = 3;
      }),
    );
    expect(second.version).toBe(2);
    expect((await save(1, () => undefined)).statusCode).toBe(409);

    const audit = await owner.auditLog.findMany({
      where: { entityType: 'ProjectQualitySetting', entityId: acme.projectId },
      orderBy: { createdAt: 'asc' },
    });
    expect(audit).toHaveLength(2);
    expect(audit[0]?.userId).toBe(acme.owner.userId);
    expect(audit[1]?.changes).toMatchObject({
      version: { before: 1, after: 2 },
      changed: ['qaMetrics.minVerdicts'],
      before: { qaMetrics: { minVerdicts: 5 } },
      after: { qaMetrics: { minVerdicts: 3 } },
    });
  });

  it('validates ranges, cross-field rules and the gate environment', async () => {
    const invalid = async (mutate: (c: ProjectQualityConfig) => void) => {
      const response = await save(0, mutate);
      expect(response.statusCode, response.body).toBe(400);
      return response.json();
    };
    await invalid((c) => (c.readiness.minVerdicts = 0));
    await invalid((c) => (c.readiness.maxFailedRate = 75));
    await invalid((c) => (c.flaky.minFlipRate = 2));
    await invalid((c) => {
      c.flaky.window = 10;
      c.flaky.minExecutions = 12;
    });
    await invalid((c) => (c.qaMetrics.defaultWindowDays = 0));
    const foreignEnvironment = await environment('Production', globex);
    const unknown = await invalid((c) => (c.readiness.gateEnvironmentId = foreignEnvironment));
    expect(unknown.error.details?.[0]?.path).toBe('config.readiness.gateEnvironmentId');
    const missingVersion = await request(
      'PUT',
      settingsPath(),
      as(acme.owner, { config: DEFAULT_PROJECT_QUALITY_CONFIG }),
    );
    expect(missingVersion.statusCode).toBe(400);
    expect(await owner.projectQualitySetting.count()).toBe(0);
  });

  it('separates reading from changing and isolates tenants and projects', async () => {
    const viewer = await acme.addMember('viewer');
    const lead = await acme.addMember('qa_lead');
    expect((await get(settingsPath(), viewer)).statusCode).toBe(200);
    expect((await save(0, (c) => (c.flaky.window = 25), viewer)).statusCode).toBe(403);
    ok(await save(0, (c) => (c.flaky.window = 25), lead));

    // Another tenant: the project does not exist for it.
    expect((await get(settingsPath(), globex.owner, globex)).statusCode).toBe(404);
    expect(
      (
        await request(
          'PUT',
          settingsPath(),
          as(globex.owner, { version: 1, config: DEFAULT_PROJECT_QUALITY_CONFIG }, globex),
        )
      ).statusCode,
    ).toBe(404);
    expect((await get(settingsPath(globex))).statusCode).toBe(404);
    // A member without access to the project does not see it either.
    const outsider = await acme.addMember('tester', 'outsider', { projectAccess: false });
    expect([403, 404]).toContain((await get(settingsPath(), outsider)).statusCode);

    ok(
      await request(
        'PUT',
        `/api/v1/projects/${acme.projectId}/permissions/members/${viewer.userId}`,
        as(acme.owner, { overrides: [{ permission: 'analytics.read', effect: 'revoke' }] }),
      ),
    );
    expect((await get(settingsPath(), viewer)).statusCode).toBe(403);

    // RLS: outside its tenant the app role sees nothing and can never delete.
    expect(await appRole.projectQualitySetting.count()).toBe(0);
    await expect(
      appRole.$executeRawUnsafe(`DELETE FROM "project_quality_settings"`),
    ).rejects.toThrow();
    expect(await owner.projectQualitySetting.count()).toBe(1);
  });

  it('decides readiness with the configured thresholds and severities', async () => {
    const releaseId = await release();
    const ids: string[] = [];
    for (let i = 0; i < 6; i += 1) ids.push(await testCase(`Case ${i}`));
    await execute(
      Object.fromEntries(ids.map((id, index) => [id, index === 0 ? 'B' : 'P'])),
      releaseId,
    );
    expect((await readiness(releaseId)).decision).toBe('go_with_risks');

    ok(
      await save(0, (c) => {
        c.readiness.minVerdicts = 8;
      }),
    );
    const strict = await readiness(releaseId);
    expect(strict.decision).toBe('insufficient_data');
    expect(strict.thresholds.minVerdicts).toBe(8);
    expect(strict.configuration).toMatchObject({ version: 1, customized: true, minVerdicts: 8 });

    ok(
      await save(1, (c) => {
        c.readiness.severities.tests_blocked = 'blocker';
      }),
    );
    const blocking = await readiness(releaseId);
    expect(blocking.decision).toBe('no_go');
    expect(codes(blocking.blockers)).toEqual(['tests_blocked']);
    expect(blocking.configuration?.severities['tests_blocked']).toBe('blocker');
  });

  it('blocks on required plans and cycles and warns on optional ones', async () => {
    const releaseId = await release();
    const plan = ok<{ id: string; readinessRequired: boolean; version: number }>(
      await post('/api/v1/test-plans', { projectId: acme.projectId, name: 'Plan', releaseId }),
      201,
    );
    expect(plan.readinessRequired).toBe(false);
    const cycle = ok<{ id: string; readinessRequired: boolean }>(
      await post('/api/v1/test-cycles', {
        testPlanId: plan.id,
        name: 'Smoke',
        releaseId,
        readinessRequired: false,
      }),
      201,
    );
    expect(cycle.readinessRequired).toBe(false);
    const optional = await readiness(releaseId);
    expect(codes(optional.blockers)).not.toContain('cycle_incomplete');
    expect(codes(optional.warnings)).toEqual(
      expect.arrayContaining(['plan_incomplete', 'optional_cycle_incomplete']),
    );

    const updated = ok<{ readinessRequired: boolean }>(
      await patch(`/api/v1/test-plans/${plan.id}`, {
        readinessRequired: true,
        version: plan.version,
      }),
    );
    expect(updated.readinessRequired).toBe(true);
    ok(await patch(`/api/v1/test-cycles/${cycle.id}`, { readinessRequired: true }));
    const required = await readiness(releaseId);
    expect(codes(required.blockers)).toEqual(
      expect.arrayContaining(['required_plan_incomplete', 'cycle_incomplete']),
    );
    expect(required.metrics.plans[0]?.readinessRequired).toBe(true);
    expect(required.metrics.cycles[0]?.readinessRequired).toBe(true);
    const audit = await owner.auditLog.findFirst({
      where: { entityType: 'TestPlan', entityId: plan.id, action: 'update' },
    });
    expect(audit?.changes).toMatchObject({ readinessRequired: true });
  });

  it('evaluates quality gates for the configured environment and blocks when it is gone', async () => {
    const releaseId = await release();
    const staging = await environment('Staging');
    const saved = ok<Settings>(await save(0, (c) => (c.readiness.gateEnvironmentId = staging)));
    expect(saved.gateEnvironment).toEqual({ id: staging, name: 'Staging' });
    expect((await readiness(releaseId)).configuration?.gateEnvironment?.name).toBe('Staging');

    ok(await post(`/api/v1/environments/${staging}/archive`));
    expect((await settings()).gateEnvironmentUnavailable).toBe(true);
    const gone = await readiness(releaseId);
    expect(gone.decision).toBe('no_go');
    expect(codes(gone.blockers)).toContain('gate_environment_unavailable');
  });

  it('classifies flaky cases and computes QA metrics with the project rules', async () => {
    const pay = await testCase('Pay');
    await execute({ [pay]: 'PFPF' });
    const detail = async () =>
      ok<{ status: string; rules: { minExecutions: number } }>(
        await get(`/api/v1/flaky-tests/${pay}`),
      );
    expect((await detail()).status).toBe('insufficient_data');
    const metricsPath = `/api/v1/projects/${acme.projectId}/qa-metrics`;
    const before = ok<{ rates: { insufficientData: boolean }; settings: { version: number } }>(
      await get(metricsPath),
    );
    expect(before.rates.insufficientData).toBe(true);

    ok(
      await save(0, (c) => {
        c.flaky.minExecutions = 4;
        c.qaMetrics.minVerdicts = 4;
      }),
    );
    const after = await detail();
    expect(after.status).toBe('flaky');
    expect(after.rules.minExecutions).toBe(4);
    const list = ok<{ data: Array<{ testCase: { id: string }; status: string }> }>(
      await get(`/api/v1/flaky-tests?projectId=${acme.projectId}`),
    );
    expect(list.data.find((row) => row.testCase.id === pay)?.status).toBe('flaky');
    const metrics = ok<{
      rates: { insufficientData: boolean; passRate: number | null };
      settings: { minVerdicts: number; version: number };
    }>(await get(metricsPath));
    expect(metrics.rates).toMatchObject({ insufficientData: false, passRate: 50 });
    expect(metrics.settings).toMatchObject({ minVerdicts: 4, version: 1 });
  });

  it('freezes the configuration in readiness snapshots; later changes do not alter them', async () => {
    const releaseId = await release();
    ok(await post(`/api/v1/releases/${releaseId}/start`));
    const snapshotsPath = `/api/v1/releases/${releaseId}/readiness/snapshots`;
    ok(await save(0, (c) => (c.readiness.minVerdicts = 7)));
    const first = ok<{ id: string }>(await post(snapshotsPath), 201);

    ok(await save(1, (c) => (c.readiness.minVerdicts = 9)));
    const published = ok<{ status: string }>(await post(`/api/v1/releases/${releaseId}/release`));
    expect(published.status).toBe('released');
    ok(await save(2, (c) => (c.readiness.minVerdicts = 11)));

    interface Snapshot {
      view: { thresholds: { minVerdicts: number }; configuration: { version: number } | null };
      settings: { quality?: { version: number; config: ProjectQualityConfig } };
      trigger: string;
    }
    const list = ok<{ snapshots: Array<{ id: string; trigger: string }> }>(
      await get(snapshotsPath),
    );
    const byTrigger = async (trigger: string) =>
      ok<Snapshot>(
        await get(`${snapshotsPath}/${list.snapshots.find((s) => s.trigger === trigger)?.id}`),
      );
    const manual = await byTrigger('manual');
    expect(list.snapshots.find((s) => s.trigger === 'manual')?.id).toBe(first.id);
    expect(manual.view.thresholds.minVerdicts).toBe(7);
    expect(manual.view.configuration?.version).toBe(1);
    expect(manual.settings.quality?.version).toBe(1);
    expect(manual.settings.quality?.config.readiness.minVerdicts).toBe(7);
    const shipped = await byTrigger('released');
    expect(shipped.view.configuration?.version).toBe(2);
    expect(shipped.settings.quality?.config.readiness.minVerdicts).toBe(9);
    const rows = await owner.releaseReadinessSnapshot.findMany({ where: { releaseId } });
    expect(rows.map((row) => row.schemaVersion)).toEqual([2, 2]);
    expect((await settings()).config.readiness.minVerdicts).toBe(11);
  });
});
