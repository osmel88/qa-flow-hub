import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ProjectionsService } from '../src/modules/projections/projections.service';
import { createTestApp } from './utils/create-test-app';
import { TestAccount, TestWorkspace, createWorkspace, injector } from './utils/workspace';

/**
 * Incremental projections (S8-F1), with the API connected as `qaflow_app`.
 * Each read is compared with the same read with PROJECTIONS_ENABLED off,
 * which computes live as before S8-F1.
 * Every response must be identical; every input write must invalidate; time
 * windows and the freshness budget must expire stored rows without writes.
 */
describe('Incremental projections', () => {
  let on: NestFastifyApplication;
  let owner: PrismaClient;
  let appRole: PrismaClient;
  let acme: TestWorkspace;
  let globex: TestWorkspace;

  const requestOn = injector(() => on);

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

  /** Read on every access by the config service: flipping `enabled` switches modes. */
  const projections = {
    enabled: true,
    workerIntervalMs: 3_600_000,
    freshnessMs: 3_600_000,
    batch: 50,
  };

  beforeAll(async () => {
    owner = new PrismaClient({ datasources: { db: { url: ownerUrl() } } });
    appRole = new PrismaClient({ datasources: { db: { url: appRoleUrl() } } });
    on = await createTestApp({ databaseUrl: appRoleUrl(), projections });
  });

  afterAll(async () => {
    await on.close();
    await appRole.$disconnect();
    await owner.$disconnect();
  });

  beforeEach(async () => {
    await truncate();
    acme = await createWorkspace(on, { emailPrefix: 'acme-owner', slug: 'acme' });
    globex = await createWorkspace(on, {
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
    requestOn('POST', path, as(account, body, workspace));
  const put = (path: string, body: object, account: TestAccount = acme.owner) =>
    requestOn('PUT', path, as(account, body));
  const getOn = (path: string, account: TestAccount = acme.owner, workspace = acme) =>
    requestOn('GET', path, as(account, undefined, workspace));
  const getOff = async (path: string) => {
    projections.enabled = false;
    try {
      return await requestOn('GET', path, as(acme.owner));
    } finally {
      projections.enabled = true;
    }
  };

  /**
   * Drops what legitimately differs between two reads: when and how they were
   * computed (`detectedAt` of a gap is the time of its computation) and the
   * request-time edges of the QA metrics period.
   */
  const VOLATILE = new Set([
    'computedAt',
    'generatedAt',
    'detectedAt',
    'source',
    'from',
    'to',
    'bucketEnd',
  ]);
  const normalize = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(normalize);
    if (value !== null && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .filter(([key]) => !VOLATILE.has(key))
          .map(([key, entry]) => [key, normalize(entry)]),
      );
    }
    return value;
  };

  let suiteId = '';
  beforeEach(() => {
    suiteId = '';
  });
  const testCase = async (title: string): Promise<string> => {
    if (suiteId === '') {
      suiteId = ok<{ id: string }>(
        await post('/api/v1/test-suites', { projectId: acme.projectId, name: 'Projections' }),
        201,
      ).id;
    }
    return ok<{ id: string }>(await post('/api/v1/test-cases', { suiteId, title }), 201).id;
  };
  const STATUS: Record<string, string> = { P: 'passed', F: 'failed', B: 'blocked', S: 'skipped' };
  const run = async (
    cases: Record<string, string>,
    extra: { environment?: string; environmentId?: string; releaseId?: string } = {},
  ): Promise<{ runId: string; rows: Record<string, string>; results: Record<string, string> }> => {
    const runId = ok<{ id: string }>(
      await post('/api/v1/test-runs', {
        projectId: acme.projectId,
        name: 'Regression',
        selection: { testCaseIds: Object.keys(cases) },
        ...extra,
      }),
      201,
    ).id;
    const list = ok<{ data: Array<{ id: string; testCaseId: string }> }>(
      await getOn(`/api/v1/test-runs/${runId}/cases?pageSize=100`),
    ).data;
    const rows: Record<string, string> = {};
    const results: Record<string, string> = {};
    for (const row of list) {
      rows[row.testCaseId] = row.id;
      const status = STATUS[cases[row.testCaseId] ?? 'U'];
      if (status !== undefined) {
        results[row.testCaseId] = ok<{ id: string }>(
          await post(`/api/v1/test-runs/${runId}/cases/${row.id}/results`, { status }),
          201,
        ).id;
      }
    }
    return { runId, rows, results };
  };
  const requirement = async (title: string, testCaseIds: string[] = []) => {
    const id = ok<{ id: string }>(
      await post('/api/v1/requirements', { projectId: acme.projectId, title }),
      201,
    ).id;
    for (const targetId of testCaseIds) await link(id, targetId);
    return id;
  };
  const link = async (sourceId: string, targetId: string) =>
    ok<{ id: string }>(
      await post('/api/v1/traceability/links', {
        sourceType: 'requirement',
        sourceId,
        targetType: 'test_case',
        targetId,
        linkType: 'verifies',
      }),
      201,
    );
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

  const gapsPath = () => `/api/v1/projects/${acme.projectId}/coverage-gaps?pageSize=100`;
  const gapsSource = async (path = gapsPath()) => ok<{ source: string }>(await getOn(path)).source;
  /** Two reads: the first stores the projection, the second must be served from it. */
  const warm = async (path = gapsPath()) => {
    await getOn(path);
    expect(await gapsSource(path)).toBe('projection');
  };

  /** A project with every gap type, risk levels, flaky and stable cases, a release and a plan. */
  const fixture = async () => {
    const [failing, passing, blocked, untested, stale, flaky, critical] = [
      await testCase('Failing'),
      await testCase('Passing'),
      await testCase('Blocked'),
      await testCase('Untested'),
      await testCase('Stale'),
      await testCase('Flaky'),
      await testCase('Critical case'),
    ];
    const environmentId = ok<{ id: string }>(
      await post('/api/v1/environments', { projectId: acme.projectId, name: 'Staging' }),
      201,
    ).id;
    const releaseId = ok<{ id: string }>(
      await post('/api/v1/releases', { projectId: acme.projectId, name: 'R1', version: '1.0.0' }),
      201,
    ).id;
    const main = await run(
      { [failing]: 'F', [passing]: 'P', [blocked]: 'B', [stale]: 'P', [critical]: 'S' },
      { releaseId, environmentId },
    );
    await owner.testResult.update({
      where: { id: main.results[stale] as string },
      data: { executedAt: new Date(Date.now() - 45 * DAY) },
    });
    for (const status of ['F', 'P', 'F', 'P', 'F', 'P']) await run({ [flaky]: status });
    await run({ [passing]: 'P' }, { environment: 'staging' });

    const reqs = {
      none: await requirement('No cases'),
      red: await requirement('Failing', [failing, passing]),
      stuck: await requirement('Blocked', [blocked]),
      never: await requirement('Never executed', [untested]),
      old: await requirement('Stale', [stale]),
      risky: await requirement('Critical uncovered'),
      green: await requirement('Green', [passing, flaky]),
    };
    const bare = await workItem('Bare story', { releaseId });
    const direct = await workItem('Direct story');
    ok(await post(`/api/v1/work-items/${direct}/test-cases`, { testCaseId: passing }));
    await assess('requirement', reqs.risky, 'critical');
    await assess('requirement', reqs.never, 'high');
    await assess('test_case', critical, 'critical');
    const planId = ok<{ id: string }>(
      await post('/api/v1/test-plans', {
        projectId: acme.projectId,
        name: 'Plan',
        testCaseIds: [failing, untested],
      }),
      201,
    ).id;
    return {
      cases: { failing, passing, blocked, untested, stale, flaky, critical },
      reqs,
      bare,
      direct,
      environmentId,
      releaseId,
      planId,
      main,
    };
  };

  const paths = (f: Awaited<ReturnType<typeof fixture>>) => {
    const project = acme.projectId;
    return [
      gapsPath(),
      `${gapsPath()}&releaseId=${f.releaseId}`,
      `${gapsPath()}&environmentId=${f.environmentId}`,
      `${gapsPath()}&testPlanId=${f.planId}`,
      `${gapsPath()}&riskLevel=high&entityType=requirement`,
      `${gapsPath()}&severity=critical`,
      `/api/v1/risk?projectId=${project}&pageSize=100`,
      `/api/v1/risk/summary?projectId=${project}`,
      `/api/v1/risk/test-plans/${f.planId}`,
      `/api/v1/risk/requirement/${f.reqs.risky}`,
      `/api/v1/flaky-tests?projectId=${project}&pageSize=100`,
      `/api/v1/flaky-tests?projectId=${project}&pageSize=100&source=manual&status=flaky`,
      `/api/v1/projects/${project}/qa-metrics`,
      `/api/v1/projects/${project}/qa-metrics?environmentId=${f.environmentId}`,
      `/api/v1/projects/${project}/qa-metrics?releaseId=${f.releaseId}`,
      `/api/v1/releases/${f.releaseId}/readiness`,
    ];
  };

  const expectParity = async (f: Awaited<ReturnType<typeof fixture>>) => {
    for (const path of paths(f)) {
      const live = ok<unknown>(await getOff(path));
      expect(normalize(ok<unknown>(await getOn(path))), path).toEqual(normalize(live));
      // The second read is served from the stored projections.
      expect(normalize(ok<unknown>(await getOn(path))), path).toEqual(normalize(live));
      // The third from the in-memory cache, whose payloads are frozen (S8-F6).
      expect(normalize(ok<unknown>(await getOn(path))), path).toEqual(normalize(live));
    }
  };

  it('answers every analytics read exactly as the live computation does', async () => {
    const f = await fixture();
    await expectParity(f);
    expect(await gapsSource()).toBe('projection');
    const off = ok<{ source: string; data: Array<{ type: string }> }>(await getOff(gapsPath()));
    expect(off.source).toBe('live');
    expect(new Set(off.data.map((gap) => gap.type))).toEqual(
      new Set([
        'requirement_uncovered',
        'work_item_uncovered',
        'covered_not_executed',
        'coverage_failing',
        'critical_risk_uncovered',
        'critical_risk_not_executed',
        'high_risk_not_executed',
      ]),
    );
    const flaky = ok<{ data: Array<{ status: string }> }>(
      await getOff(`/api/v1/flaky-tests?projectId=${acme.projectId}&pageSize=100`),
    );
    expect(flaky.data.map((row) => row.status)).toContain('flaky');

    // Writes change the answer; the projection follows them exactly.
    ok(
      await post(
        `/api/v1/test-runs/${f.main.runId}/cases/${f.main.rows[f.cases.failing]}/results`,
        {
          status: 'passed',
        },
      ),
      201,
    );
    await assess('requirement', f.reqs.red, 'critical');
    ok(
      await put(`/api/v1/projects/${acme.projectId}/coverage-gaps/settings`, {
        recentExecutionDays: 60,
        blockedCountsAsEvidence: true,
        unapprovedCountsAsCoverage: false,
      }),
    );
    await expectParity(f);

    // Projections off: nothing is stored by reads.
    const stored = await owner.projection.count();
    for (const path of paths(f)) ok(await getOff(path));
    expect(await owner.projection.count()).toBe(stored);
  });

  it('invalidates the projection in the same transaction as every input write', async () => {
    const lead = await acme.addMember('qa_lead');
    const f = await fixture();
    const extra = await testCase('Extra');
    const writes: Array<[string, () => Promise<unknown>]> = [
      [
        'test result',
        async () =>
          ok(
            await post(
              `/api/v1/test-runs/${f.main.runId}/cases/${f.main.rows[f.cases.passing]}/results`,
              { status: 'failed' },
            ),
            201,
          ),
      ],
      [
        'run case edit',
        async () => {
          const response = await post(`/api/v1/test-runs/${f.main.runId}/cases`, {
            selection: { testCaseIds: [extra] },
          });
          expect(response.statusCode, response.body).toBeLessThan(300);
        },
      ],
      [
        'test case version',
        async () =>
          ok(
            await requestOn(
              'PATCH',
              `/api/v1/test-cases/${f.cases.untested}`,
              as(acme.owner, { title: 'Untested v2', version: 1 }),
            ),
          ),
      ],
      ['test case archive', async () => ok(await post(`/api/v1/test-cases/${extra}/archive`, {}))],
      ['traceability link', () => link(f.reqs.none, f.cases.passing)],
      [
        'work item link',
        async () =>
          ok(
            await post(`/api/v1/work-items/${f.bare}/test-cases`, { testCaseId: f.cases.passing }),
          ),
      ],
      [
        'review policy',
        async () =>
          ok(
            await put('/api/v1/test-case-review-settings', {
              projectId: acme.projectId,
              reviewRequired: true,
              approvalMode: 'unanimous',
              requiredApprovals: 1,
            }),
          ),
      ],
      [
        'review decision',
        async () => {
          ok(
            await post(`/api/v1/test-cases/${f.cases.passing}/reviews`, {
              reviewerIds: [lead.userId],
              version: 1,
            }),
            201,
          );
          await gapsSource();
          await warm();
          ok(
            await post(
              `/api/v1/test-cases/${f.cases.passing}/reviews/current/decision`,
              { decision: 'approved', version: 1 },
              lead,
            ),
          );
        },
      ],
      ['risk assessment', () => assess('requirement', f.reqs.green, 'high')],
      [
        'risk settings',
        async () => {
          const { config } = ok<{
            config: { windows: { defectHistoryDays: number; recentChangeDays: number } };
          }>(await getOn(`/api/v1/risk/settings?projectId=${acme.projectId}`));
          ok(
            await put(`/api/v1/risk/settings?projectId=${acme.projectId}`, {
              ...config,
              windows: { ...config.windows, recentChangeDays: config.windows.recentChangeDays + 1 },
            }),
          );
        },
      ],
      [
        'coverage gap settings',
        async () =>
          ok(
            await put(`/api/v1/projects/${acme.projectId}/coverage-gaps/settings`, {
              recentExecutionDays: 10,
              blockedCountsAsEvidence: false,
              unapprovedCountsAsCoverage: true,
            }),
          ),
      ],
      [
        'flaky mark',
        async () =>
          ok(
            await post(`/api/v1/flaky-tests/${f.cases.flaky}/marks`, {
              state: 'flaky',
              reason: 'Known timing issue',
            }),
            201,
          ),
      ],
    ];
    const flakyPath = `/api/v1/flaky-tests?projectId=${acme.projectId}&pageSize=100`;
    for (const [name, write] of writes) {
      await warm();
      const marksBefore = await owner.projectionDirtyMark.count({
        where: { projectId: acme.projectId },
      });
      await write();
      expect(
        await owner.projectionDirtyMark.count({ where: { projectId: acme.projectId } }),
        name,
      ).toBeGreaterThan(marksBefore);
      expect(
        await owner.projectionDirtyMark.count({ where: { projectId: globex.projectId } }),
      ).toBe(0);
      expect(await gapsSource(), name).toBe('live');
      expect(normalize(ok(await getOn(flakyPath))), name).toEqual(
        normalize(ok(await getOff(flakyPath))),
      );
    }
    await expectParity(f);

    // A rolled-back write leaves no mark: the mark is part of the transaction.
    const before = await owner.projectionDirtyMark.count();
    await expect(
      owner.$transaction(async (tx) => {
        await tx.testCase.update({ where: { id: extra }, data: { title: 'Rolled back' } });
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    expect(await owner.projectionDirtyMark.count()).toBe(before);
  });

  it('expires stored rows at time windows and at the freshness budget, without writes', async () => {
    const recent = await testCase('Recent');
    const { results } = await run({ [recent]: 'P' });
    await requirement('Recent requirement', [recent]);
    // The result leaves the 30-day execution window two seconds from now.
    await owner.testResult.update({
      where: { id: results[recent] as string },
      data: { executedAt: new Date(Date.now() - 30 * DAY + 2_000) },
    });
    const first = ok<{ data: Array<{ type: string }> }>(await getOn(gapsPath()));
    expect(first.data.some((gap) => gap.type === 'covered_not_executed')).toBe(false);
    expect(await gapsSource()).toBe('projection');
    const status = ok<{ projections: Array<{ kind: string; validUntil: string | null }> }>(
      await getOn(`/api/v1/projects/${acme.projectId}/projections/status`),
    );
    expect(
      status.projections.find((row) => row.kind === 'coverage_gaps')?.validUntil,
    ).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    const later = ok<{ source: string; data: Array<{ type: string; reason: { code: string } }> }>(
      await getOn(gapsPath()),
    );
    expect(later.source).toBe('live');
    expect(later.data.find((gap) => gap.type === 'covered_not_executed')?.reason.code).toBe(
      'stale',
    );

    // Older than PROJECTIONS_FRESHNESS_MS: recomputed even though nothing marked it.
    await warm();
    await owner.$executeRaw`UPDATE "projections" SET "computedAt" = now() - interval '2 hours'`;
    expect(await gapsSource()).toBe('live');
    expect(await gapsSource()).toBe('projection');
  });

  it('refreshes stale projections in the worker once across replicas, then prunes marks', async () => {
    const f = await fixture();
    await expectParity(f);
    const stored = await owner.projection.count({ where: { projectId: acme.projectId } });
    expect(stored).toBeGreaterThan(3);
    ok(
      await post(
        `/api/v1/test-runs/${f.main.runId}/cases/${f.main.rows[f.cases.blocked]}/results`,
        {
          status: 'passed',
        },
      ),
      201,
    );
    const [a, b] = await Promise.all([
      on.get(ProjectionsService).drain(),
      on.get(ProjectionsService).drain(),
    ]);
    // Every projection of the project was stale; each was claimed by exactly one
    // of two concurrent passes (separate connections, as two replicas would be).
    expect(a.claimed + b.claimed).toBe(stored);
    expect(a.failed + b.failed).toBe(0);
    expect(await gapsSource()).toBe('projection');
    await expectParity(f);

    // Nothing is due any more; the next pass prunes the marks every row has seen.
    const again = await on.get(ProjectionsService).drain();
    expect(again.claimed).toBe(0);
    const status = ok<{ pendingMarks: number; projections: Array<{ fresh: boolean }> }>(
      await getOn(`/api/v1/projects/${acme.projectId}/projections/status`),
    );
    expect(status.pendingMarks).toBe(0);
    expect(status.projections.every((row) => row.fresh)).toBe(true);

    // A failed rebuild keeps the row, records the error and is retried after its lease.
    await owner.$executeRaw`UPDATE "projections" SET "scopeKey" = 'releaseId=missing' WHERE "kind" = 'coverage_gaps' AND "scopeKey" = 'project'`;
    await owner.$executeRaw`UPDATE "projections" SET "computedAt" = now() - interval '2 hours'`;
    const failing = await on.get(ProjectionsService).drain();
    expect(failing.failed).toBe(1);
    const errored = ok<{ projections: Array<{ scopeKey: string; lastError: string | null }> }>(
      await getOn(`/api/v1/projects/${acme.projectId}/projections/status`),
    );
    expect(errored.projections.find((row) => row.scopeKey === 'releaseId=missing')?.lastError).toBe(
      'Release not found',
    );
  });

  it('keeps projections inside their organization under Row Level Security', async () => {
    await fixture();
    await getOn(gapsPath());
    await getOn(`/api/v1/flaky-tests?projectId=${acme.projectId}`);
    expect(await owner.projection.count()).toBeGreaterThan(0);

    // As the runtime role: nothing without a tenant, nothing of another tenant.
    expect(await appRole.$queryRaw`SELECT * FROM "projections"`).toEqual([]);
    const foreign = await appRole.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_organization', ${globex.organizationId}, TRUE)`;
      return tx.$queryRaw<unknown[]>`SELECT * FROM "projections"`;
    });
    expect(foreign).toEqual([]);
    const own = await appRole.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_organization', ${acme.organizationId}, TRUE)`;
      return tx.$queryRaw<unknown[]>`SELECT * FROM "projections"`;
    });
    expect(own.length).toBeGreaterThan(0);

    // Marks come only from the trigger; projections are never deleted by the app.
    await expect(
      appRole.$executeRaw`INSERT INTO "projection_dirty_marks" ("organizationId", "projectId", "xid") VALUES ('x', 'y', pg_current_xact_id())`,
    ).rejects.toThrow(/permission denied/);
    await expect(appRole.$executeRaw`DELETE FROM "projections"`).rejects.toThrow(
      /permission denied/,
    );

    // The status endpoint is project-scoped.
    expect(
      (await getOn(`/api/v1/projects/${globex.projectId}/projections/status`)).statusCode,
    ).toBe(404);
    const globexStatus = ok<{ projections: unknown[] }>(
      await getOn(`/api/v1/projects/${globex.projectId}/projections/status`, globex.owner, globex),
    );
    expect(globexStatus.projections).toEqual([]);
    const viewer = await acme.addMember('viewer');
    ok(await getOn(`/api/v1/projects/${acme.projectId}/projections/status`, viewer));
  });

  describe('QA metrics projection (S8-F6)', () => {
    type Point = { flaky: number; suspect: number; failing: number };
    type Metrics = { flaky: { evolution: Point[] } };
    const qaPath = (query = '', workspace = acme) =>
      `/api/v1/projects/${workspace.projectId}/qa-metrics${query === '' ? '' : `?${query}`}`;
    const iso = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString();
    const offAs = async (path: string, account: TestAccount, workspace: TestWorkspace) => {
      projections.enabled = false;
      try {
        return await requestOn('GET', path, as(account, undefined, workspace));
      } finally {
        projections.enabled = true;
      }
    };
    /** Live, then projected (stored, then cached): the same answer every time. */
    const qaParity = async (
      queries: readonly string[],
      account: TestAccount = acme.owner,
      workspace: TestWorkspace = acme,
    ) => {
      for (const query of queries) {
        const path = qaPath(query, workspace);
        const live = normalize(ok<unknown>(await offAs(path, account, workspace)));
        for (let read = 0; read < 3; read += 1) {
          expect(normalize(ok<unknown>(await getOn(path, account, workspace))), path).toEqual(live);
        }
      }
    };
    const stored = (workspace = acme) =>
      owner.projection.findFirst({
        where: { projectId: workspace.projectId, kind: 'qa_metrics' },
      });

    const setup = async () => {
      const f = await fixture();
      const cycleId = ok<{ id: string }>(
        await post('/api/v1/test-cycles', { testPlanId: f.planId, name: 'Cycle' }),
        201,
      ).id;
      const queries = [
        '',
        `from=${iso(-60)}&to=${iso(1)}&bucket=week`,
        `from=${iso(-14)}&to=${iso(0)}&bucket=day`,
        `from=${iso(-200)}&to=${iso(-30)}&bucket=month`,
        `testPlanId=${f.planId}`,
        `testCycleId=${cycleId}`,
        `releaseId=${f.releaseId}`,
        `environmentId=${f.environmentId}`,
      ];
      return { f, cycleId, queries };
    };

    it('serves the flaky evolution and plan/cycle progress with live parity for every filter', async () => {
      const { queries } = await setup();
      await qaParity(queries);
      const row = await stored();
      expect(row?.scopeKey).toBe('project');
      // The fixture has a case that alternates: the evolution is not trivially empty.
      const view = ok<Metrics>(await getOn(qaPath()));
      expect(view.flaky.evolution.some((point) => point.flaky + point.suspect > 0)).toBe(true);
      // Projections off: QA metrics reads store nothing.
      await owner.projection.deleteMany({ where: { kind: 'qa_metrics' } });
      for (const query of queries) ok(await offAs(qaPath(query), acme.owner, acme));
      expect(await stored()).toBeNull();
      // Absent projection: the first read rebuilds it and answers as live does.
      await qaParity(queries);
      expect(await stored()).not.toBeNull();
    });

    it('follows new and modified results, and flaky rule changes, through dirty marks', async () => {
      const { f, queries } = await setup();
      await qaParity(queries);
      const before = (await stored())!.computedAt;

      // New results: the write marks the project dirty in its own transaction.
      const marks = await owner.projectionDirtyMark.count();
      for (const status of ['F', 'F', 'F', 'P'])
        await run({ [f.cases.flaky]: status, [f.cases.passing]: 'F' });
      expect(await owner.projectionDirtyMark.count()).toBeGreaterThan(marks);
      await qaParity(queries);
      expect((await stored())!.computedAt.getTime()).toBeGreaterThan(before.getTime());

      // Modified results (status and instant), as an import correcting history would.
      await owner.testResult.update({
        where: { id: f.main.results[f.cases.failing] as string },
        data: { status: 'failed', executedAt: new Date(Date.now() - 20 * DAY) },
      });
      await owner.testResult.updateMany({
        where: { testRunId: f.main.runId, status: 'passed' },
        data: { status: 'failed' },
      });
      await qaParity(queries);

      // Rules are part of the payload: a change re-evaluates every case.
      const settingsPath = `/api/v1/projects/${acme.projectId}/quality-settings`;
      const current = ok<{ version: number; config: { flaky: Record<string, number> } }>(
        await getOn(settingsPath),
      );
      ok(
        await put(settingsPath, {
          version: current.version,
          config: {
            ...current.config,
            flaky: { ...current.config.flaky, window: 5, minExecutions: 3, minFlips: 1 },
          },
        }),
      );
      await qaParity(queries);
      expect(((await stored())!.payload as { rules: { window: number } }).rules.window).toBe(5);
    });

    it('is rebuilt by the existing worker after writes and recovers from a failed pass', async () => {
      const { f, queries } = await setup();
      await qaParity(queries);
      ok(
        await post(
          `/api/v1/test-runs/${f.main.runId}/cases/${f.main.rows[f.cases.failing]}/results`,
          { status: 'failed' },
        ),
        201,
      );
      const before = (await stored())!.computedAt;
      const pass = await on.get(ProjectionsService).drain();
      expect(pass.failed).toBe(0);
      expect((await stored())!.computedAt.getTime()).toBeGreaterThan(before.getTime());
      const status = ok<{ projections: Array<{ kind: string; fresh: boolean }> }>(
        await getOn(`/api/v1/projects/${acme.projectId}/projections/status`),
      );
      expect(status.projections.find((row) => row.kind === 'qa_metrics')?.fresh).toBe(true);
      await qaParity(queries);

      // A pass that dies mid-way (stale row, expired lease) is picked up by the next one.
      await owner.$executeRaw`UPDATE "projections" SET "computedAt" = now() - interval '2 hours', "leaseUntil" = now() - interval '1 minute' WHERE "kind" = 'qa_metrics'`;
      const recovery = await on.get(ProjectionsService).drain();
      expect(recovery.claimed).toBeGreaterThan(0);
      expect(recovery.failed).toBe(0);
      await qaParity(queries);
    });

    it('keeps each tenant on its own projection under Row Level Security', async () => {
      const { queries } = await setup();
      await qaParity(queries);
      // The other tenant: own data, own projection, own parity.
      const otherSuite = ok<{ id: string }>(
        await post(
          '/api/v1/test-suites',
          { projectId: globex.projectId, name: 'Globex' },
          globex.owner,
          globex,
        ),
        201,
      ).id;
      const otherCase = ok<{ id: string }>(
        await post(
          '/api/v1/test-cases',
          { suiteId: otherSuite, title: 'Globex case' },
          globex.owner,
          globex,
        ),
        201,
      ).id;
      await qaParity([''], globex.owner, globex);
      expect(await stored(globex)).not.toBeNull();
      expect(otherCase).not.toBe('');

      const kinds = async (organizationId: string) =>
        appRole.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.current_organization', ${organizationId}, TRUE)`;
          return tx.$queryRaw<
            Array<{ projectId: string }>
          >`SELECT "projectId" FROM "projections" WHERE "kind" = 'qa_metrics'`;
        });
      expect((await kinds(acme.organizationId)).map((row) => row.projectId)).toEqual([
        acme.projectId,
      ]);
      expect((await kinds(globex.organizationId)).map((row) => row.projectId)).toEqual([
        globex.projectId,
      ]);
      expect((await getOn(qaPath('', globex))).statusCode).toBe(404);
    });
  });

  it('filters QA metrics by the stable environment, not by its name', async () => {
    const a = await testCase('Case A');
    const environmentId = ok<{ id: string }>(
      await post('/api/v1/environments', { projectId: acme.projectId, name: 'Staging' }),
      201,
    ).id;
    await run({ [a]: 'P' }, { environmentId });
    // Same name as free text only: a legacy run nobody linked to the environment.
    await run({ [a]: 'F' }, { environment: 'staging' });
    const view = ok<{ runs: number; execution: { counts: Record<string, number> } }>(
      await getOn(`/api/v1/projects/${acme.projectId}/qa-metrics?environmentId=${environmentId}`),
    );
    expect(view.runs).toBe(1);
    expect(view.execution).toMatchObject({ counts: { passed: 1, failed: 0 } });
    expect(
      ok<{ runs: number }>(await getOn(`/api/v1/projects/${acme.projectId}/qa-metrics`)).runs,
    ).toBe(2);
  });
});
