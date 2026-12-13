import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TenantContextService } from '../src/database/tenant-context.service';
import { HistoryService } from '../src/modules/history/history.service';
import { ReleaseReadinessService } from '../src/modules/releases/release-readiness.service';
import { createTestApp } from './utils/create-test-app';
import { TestAccount, TestWorkspace, createWorkspace, injector } from './utils/workspace';

/**
 * Historical snapshots and trends (S8-F2), with the API connected as
 * `qaflow_app`: readiness snapshots on publication, gap events, risk history
 * and quality points written by history passes, never by reads.
 */
describe('Historical snapshots and trends', () => {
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

  beforeEach(async () => {
    vi.restoreAllMocks();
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
  const put = (path: string, body: object, account = acme.owner) =>
    request('PUT', path, as(account, body));
  const del = (path: string, account = acme.owner) => request('DELETE', path, as(account));

  /** One history pass of the acme project, as the worker runs it. */
  const pass = (workspace: TestWorkspace = acme) =>
    app
      .get(TenantContextService)
      .runForOrganization(workspace.organizationId, () =>
        app.get(HistoryService).refreshProject(workspace.projectId),
      );

  let suiteId = '';
  const testCase = async (title: string): Promise<string> => {
    if (suiteId === '') {
      suiteId = ok<{ id: string }>(
        await post('/api/v1/test-suites', { projectId: acme.projectId, name: 'History' }),
        201,
      ).id;
    }
    return ok<{ id: string }>(await post('/api/v1/test-cases', { suiteId, title }), 201).id;
  };
  const requirement = async (title: string) =>
    ok<{ id: string }>(
      await post('/api/v1/requirements', { projectId: acme.projectId, title }),
      201,
    ).id;
  const link = async (sourceId: string, targetId: string) =>
    ok(
      await post('/api/v1/traceability/links', {
        sourceType: 'requirement',
        sourceId,
        targetType: 'test_case',
        targetId,
        linkType: 'verifies',
      }),
      201,
    );
  const assess = async (type: string, id: string, manualLevel: string) =>
    ok(await put(`/api/v1/risk/${type}/${id}`, { manualLevel }));
  const execute = async (caseId: string, status: string, releaseId?: string) => {
    const runId = ok<{ id: string }>(
      await post('/api/v1/test-runs', {
        projectId: acme.projectId,
        name: 'Regression',
        selection: { testCaseIds: [caseId] },
        ...(releaseId === undefined ? {} : { releaseId }),
      }),
      201,
    ).id;
    const rows = ok<{ data: Array<{ id: string }> }>(
      await get(`/api/v1/test-runs/${runId}/cases?pageSize=10`),
    ).data;
    ok(await post(`/api/v1/test-runs/${runId}/cases/${rows[0]?.id}/results`, { status }), 201);
  };
  const release = async (workspace = acme, version = '1.0.0') =>
    ok<{ id: string }>(
      await post(
        '/api/v1/releases',
        { projectId: workspace.projectId, name: `Release ${version}`, version },
        workspace.owner,
        workspace,
      ),
      201,
    ).id;
  const snapshotsPath = (releaseId: string) => `/api/v1/releases/${releaseId}/readiness/snapshots`;
  const gapsBase = (workspace = acme) => `/api/v1/projects/${workspace.projectId}/coverage-gaps`;
  const historyPath = (type: string, id: string, workspace = acme) =>
    `${gapsBase(workspace)}/${encodeURIComponent(`requirement_uncovered:${type}:${id}`)}/history`;
  const since = (days: number) =>
    `from=${new Date(Date.now() - (days - 1) * 86_400_000).toISOString().slice(0, 10)}`;
  type GapEvent = { event: string; type: string; severity: string; actor: { id: string } | null };
  const events = async (type: string, id: string) =>
    ok<{ events: GapEvent[] }>(await get(historyPath(type, id))).events;
  const DAY = 86_400_000;

  describe('readiness snapshots', () => {
    it('publishes a release together with an immutable, audited snapshot', async () => {
      const releaseId = await release();
      const uncovered = await requirement('Checkout');
      await assess('requirement', uncovered, 'critical');
      ok(await post(`/api/v1/releases/${releaseId}/start`));

      const manual = ok<{ id: string; trigger: string; decision: string }>(
        await post(snapshotsPath(releaseId)),
        201,
      );
      expect(manual.trigger).toBe('manual');

      const shipped = ok<{ status: string }>(await post(`/api/v1/releases/${releaseId}/release`));
      expect(shipped.status).toBe('released');

      const list = ok<{
        publishedWithoutSnapshot: boolean;
        snapshots: Array<{ id: string; trigger: string; decision: string; releaseStatus: string }>;
      }>(await get(snapshotsPath(releaseId)));
      expect(list.publishedWithoutSnapshot).toBe(false);
      expect(list.snapshots.map((s) => s.trigger)).toEqual(['released', 'manual']);
      const published = list.snapshots[0]!;
      expect(published).toMatchObject({ decision: 'no_go', releaseStatus: 'in_progress' });

      const detail = ok<{
        view: { release: { id: string }; decision: string; blockers: Array<{ code: string }> };
        settings: {
          thresholds: object;
          coverageGaps: { recentExecutionDays: number };
          risk: object;
        };
        compatible: boolean;
        capturedBy: { id: string };
      }>(await get(`${snapshotsPath(releaseId)}/${published.id}`));
      expect(detail.compatible).toBe(true);
      expect(detail.view.release.id).toBe(releaseId);
      expect(detail.view.blockers.map((b) => b.code)).toContain('critical_risk_uncovered');
      expect(detail.settings.coverageGaps.recentExecutionDays).toBe(30);
      expect(detail.capturedBy.id).toBe(acme.owner.userId);

      // The frozen view does not follow later changes.
      await assess('requirement', uncovered, 'low');
      const again = ok<{ view: { decision: string } }>(
        await get(`${snapshotsPath(releaseId)}/${published.id}`),
      );
      expect(again.view.decision).toBe('no_go');

      // A published release is captured once.
      expect((await post(snapshotsPath(releaseId))).statusCode).toBe(409);

      const audit = await owner.auditLog.findMany({
        where: { entityType: 'ReleaseReadinessSnapshot' },
      });
      expect(audit).toHaveLength(2);

      // Immutable: the app role cannot change or delete it; nobody can update it.
      await expect(
        appRole.$executeRawUnsafe(`UPDATE "release_readiness_snapshots" SET "decision" = 'go'`),
      ).rejects.toThrow();
      await expect(
        appRole.$executeRawUnsafe(`DELETE FROM "release_readiness_snapshots"`),
      ).rejects.toThrow();
      await expect(
        owner.$executeRawUnsafe(`UPDATE "release_readiness_snapshots" SET "decision" = 'go'`),
      ).rejects.toThrow(/append-only/);
    });

    it('does not publish when the snapshot cannot be computed or stored', async () => {
      const releaseId = await release();
      ok(await post(`/api/v1/releases/${releaseId}/start`));

      vi.spyOn(app.get(ReleaseReadinessService), 'get').mockRejectedValueOnce(new Error('boom'));
      const failed = await post(`/api/v1/releases/${releaseId}/release`);
      expect(failed.statusCode).toBe(503);
      expect(failed.json().error.code).toBe('READINESS_SNAPSHOT_FAILED');

      await owner.$executeRawUnsafe(
        `REVOKE INSERT ON "release_readiness_snapshots" FROM qaflow_app`,
      );
      try {
        const refused = await post(`/api/v1/releases/${releaseId}/release`);
        expect(refused.statusCode).toBe(503);
      } finally {
        await owner.$executeRawUnsafe(
          `GRANT INSERT ON "release_readiness_snapshots" TO qaflow_app`,
        );
      }

      const row = await owner.release.findUniqueOrThrow({ where: { id: releaseId } });
      expect(row.status).toBe('in_progress');
      expect(row.releasedAt).toBeNull();
      expect(await owner.releaseReadinessSnapshot.count()).toBe(0);
      const moved = await owner.auditLog.count({
        where: { entityType: 'Release', entityId: releaseId, summary: { contains: 'to released' } },
      });
      expect(moved).toBe(0);

      ok(await post(`/api/v1/releases/${releaseId}/release`));
      expect(await owner.releaseReadinessSnapshot.count({ where: { releaseId } })).toBe(1);
    });

    it('marks a release published before S8-F2 as having no snapshot', async () => {
      const releaseId = await release();
      await owner.release.update({
        where: { id: releaseId },
        data: { status: 'released', releasedAt: new Date(Date.now() - 30 * DAY) },
      });
      const list = ok<{ publishedWithoutSnapshot: boolean; snapshots: unknown[] }>(
        await get(snapshotsPath(releaseId)),
      );
      expect(list).toMatchObject({ publishedWithoutSnapshot: true, snapshots: [] });
      expect((await post(snapshotsPath(releaseId))).statusCode).toBe(409);
    });

    it('applies permissions and tenant isolation', async () => {
      const releaseId = await release();
      const foreign = await release(globex);
      const viewer = await acme.addMember('viewer');
      expect((await get(snapshotsPath(releaseId), viewer)).statusCode).toBe(200);
      expect((await post(snapshotsPath(releaseId), {}, viewer)).statusCode).toBe(403);
      expect((await get(snapshotsPath(foreign))).statusCode).toBe(404);
      expect((await post(snapshotsPath(foreign))).statusCode).toBe(404);
      expect((await get(snapshotsPath(releaseId), globex.owner, globex)).statusCode).toBe(404);
      const own = ok<{ id: string }>(await post(snapshotsPath(releaseId)), 201);
      expect(
        (await get(`${snapshotsPath(foreign)}/${own.id}`, globex.owner, globex)).statusCode,
      ).toBe(404);
      ok(
        await put(`/api/v1/projects/${acme.projectId}/permissions/members/${viewer.userId}`, {
          overrides: [{ permission: 'analytics.read', effect: 'revoke' }],
        }),
      );
      expect((await get(snapshotsPath(releaseId), viewer)).statusCode).toBe(403);
    });
  });

  describe('coverage gap history', () => {
    it('records appearance, relevant change and resolution once, from history passes', async () => {
      const req = await requirement('Refunds');
      expect(await owner.coverageGapEvent.count()).toBe(0);

      // Reads never write history; the first pass is a baseline.
      ok(await get(`${gapsBase()}?pageSize=10`));
      expect(await owner.coverageGapEvent.count()).toBe(0);
      expect((await pass()).baseline).toBe(true);
      expect((await events('requirement', req)).map((e) => e.event)).toEqual(['baseline']);

      // No change, no event.
      await pass();
      expect(await events('requirement', req)).toHaveLength(1);

      // Linking a case moves the gap from uncovered to not executed.
      const caseId = await testCase('Refund case');
      await link(req, caseId);
      await pass();
      // Risk escalation of the same gap is a change, not a new gap.
      await assess('requirement', req, 'high');
      await pass();
      await execute(caseId, 'passed');
      await pass();
      await pass();

      const history = await events('requirement', req);
      expect(history.map((e) => `${e.event}:${e.type}`)).toEqual([
        'baseline:requirement_uncovered',
        'resolved:requirement_uncovered',
        'opened:covered_not_executed',
        'changed:high_risk_not_executed',
        'resolved:high_risk_not_executed',
      ]);

      const trend = ok<{
        trackedSince: string | null;
        points: Array<{ date: string; total: number; opened: number; resolved: number }>;
      }>(await get(`${gapsBase()}/trend?${since(7)}`));
      expect(trend.trackedSince).not.toBeNull();
      // No points before tracking started: only today.
      expect(trend.points).toHaveLength(1);
      const today = trend.points[0]!;
      expect(today.date).toBe(new Date().toISOString().slice(0, 10));
      expect(today).toMatchObject({ total: 0, opened: 1, resolved: 2 });

      // The worker's claim finds a project whose inputs changed since its pass.
      await requirement('Exports');
      const drained = await app.get(HistoryService).drain();
      expect(drained.failed).toBe(0);
      expect(drained.refreshed).toBeGreaterThanOrEqual(1);
      expect(
        await owner.coverageGapEvent.count({ where: { event: 'opened', entityTitle: 'Exports' } }),
      ).toBe(1);
      const idle = await app.get(HistoryService).drain();
      expect(idle.claimed).toBe(0);
    });

    it('records acceptance, revocation and expiry as events alongside the audit', async () => {
      const req = await requirement('Invoices');
      await pass();
      const lead = await acme.addMember('qa_lead', 'lead');
      const gapId = `requirement_uncovered:requirement:${req}`;
      const accepted = ok<{ id: string }>(
        await post(
          `${gapsBase()}/acceptances`,
          { gapId, justification: 'Covered by the manual audit checklist' },
          lead,
        ),
        201,
      );
      ok(await del(`${gapsBase()}/acceptances/${accepted.id}`, lead));
      const renewed = ok<{ id: string }>(
        await post(`${gapsBase()}/acceptances`, {
          gapId,
          justification: 'Accepted again until the audit',
          expiresAt: new Date(Date.now() + DAY).toISOString(),
        }),
        201,
      );
      await owner.coverageGapAcceptance.update({
        where: { id: renewed.id },
        data: { expiresAt: new Date() },
      });
      await pass();
      await pass();

      const history = await events('requirement', req);
      expect(history.map((e) => e.event)).toEqual([
        'baseline',
        'accepted',
        'revoked',
        'accepted',
        'expired',
      ]);
      expect(history[1]?.actor?.id).toBe(lead.userId);
      expect(history[2]?.actor?.id).toBe(lead.userId);
      expect(history[4]?.actor).toBeNull();
      const audits = await owner.auditLog.count({
        where: { entityType: 'CoverageGapAcceptance' },
      });
      expect(audits).toBeGreaterThanOrEqual(3);

      const trend = ok<{ points: Array<{ total: number; accepted: number }> }>(
        await get(`${gapsBase()}/trend?${since(1)}`),
      );
      expect(trend.points.at(-1)).toMatchObject({ total: 1, accepted: 0 });
    });

    it('keeps gap events append-only, tenant-isolated and permission-checked', async () => {
      const req = await requirement('Payments');
      await pass();
      await pass(globex);
      await expect(
        appRole.$executeRawUnsafe(`UPDATE "coverage_gap_events" SET "severity" = 'low'`),
      ).rejects.toThrow();
      await expect(
        appRole.$executeRawUnsafe(`DELETE FROM "coverage_gap_events"`),
      ).rejects.toThrow();
      // Without a tenant the app role sees nothing.
      expect(await appRole.coverageGapEvent.count()).toBe(0);

      expect((await get(historyPath('requirement', req), globex.owner, globex)).statusCode).toBe(
        404,
      );
      expect((await get(`${gapsBase()}/trend`, globex.owner, globex)).statusCode).toBe(404);
      const foreign = ok<{ events: unknown[] }>(
        await get(historyPath('requirement', req, globex), globex.owner, globex),
      );
      expect(foreign.events).toEqual([]);
      expect((await get(`${gapsBase()}/nope:requirement:x/history`)).statusCode).toBe(400);
      expect((await get(`${gapsBase()}/trend?days=7`)).statusCode).toBe(400);
      expect((await get(`${gapsBase()}/trend?granularity=month`)).statusCode).toBe(400);
      expect((await get(`${gapsBase()}/trend?from=2027-01-02&to=2027-01-01`)).statusCode).toBe(400);
      const weekly = ok<{ granularity: string; points: Array<{ date: string; endDate: string }> }>(
        await get(`${gapsBase()}/trend?${since(14)}&granularity=week`),
      );
      expect(weekly.granularity).toBe('week');
      expect(weekly.points.at(-1)?.endDate).toBe(new Date().toISOString().slice(0, 10));

      const viewer = await acme.addMember('viewer');
      expect((await get(`${gapsBase()}/trend`, viewer)).statusCode).toBe(200);
      ok(
        await put(`/api/v1/projects/${acme.projectId}/permissions/members/${viewer.userId}`, {
          overrides: [{ permission: 'analytics.read', effect: 'revoke' }],
        }),
      );
      expect((await get(`${gapsBase()}/trend`, viewer)).statusCode).toBe(403);
      expect((await get(historyPath('requirement', req), viewer)).statusCode).toBe(403);
      expect(
        (await get(`/api/v1/projects/${acme.projectId}/quality-trend`, viewer)).statusCode,
      ).toBe(403);
    });
  });

  describe('risk history', () => {
    it('is written by passes with factors and configuration, keeping older rows', async () => {
      const req = await requirement('Ledger');
      // A row from before S8-F2: score and level only.
      await owner.riskSnapshot.create({
        data: {
          organizationId: acme.organizationId,
          projectId: acme.projectId,
          entityType: 'requirement',
          entityId: req,
          score: 20,
          computedLevel: 'medium',
          level: 'medium',
          recordedAt: new Date(Date.now() - 2 * DAY),
        },
      });
      ok(await get(`/api/v1/risk?projectId=${acme.projectId}`));
      expect(await owner.riskSnapshot.count({ where: { entityId: req } })).toBe(1);

      await pass();
      // Same score and level as the old row: nothing to add.
      expect(await owner.riskSnapshot.count({ where: { entityId: req } })).toBe(1);
      await assess('requirement', req, 'critical');
      await pass();
      await pass();

      const history = ok<{
        points: Array<{ level: string; factors: unknown[] | null }>;
      }>(await get(`/api/v1/risk/requirement/${req}/history`));
      expect(history.points.map((p) => p.level)).toEqual(['medium', 'critical']);
      expect(history.points[0]?.factors).toBeNull();
      expect(Array.isArray(history.points[1]?.factors)).toBe(true);
      const latest = await owner.riskSnapshot.findFirstOrThrow({
        where: { entityId: req, level: 'critical' },
      });
      expect(latest.config).toMatchObject({ thresholds: expect.any(Object) });
    });
  });

  describe('quality trend', () => {
    it('stores a point only when metrics or settings change, from deployment on', async () => {
      const empty = ok<{
        trackedSince: string | null;
        points: unknown[];
        daily: Array<{ metrics: unknown }>;
      }>(await get(`/api/v1/projects/${acme.projectId}/quality-trend?${since(7)}`));
      expect(empty).toMatchObject({ trackedSince: null, points: [], daily: [] });

      const caseId = await testCase('Login');
      const req = await requirement('Login');
      await link(req, caseId);
      expect((await pass()).qualityPoint).toBe(true);
      expect((await pass()).qualityPoint).toBe(false);
      await execute(caseId, 'failed');
      expect((await pass()).qualityPoint).toBe(true);
      await execute(caseId, 'passed');
      await pass();
      ok(
        await put(`${gapsBase()}/settings`, {
          recentExecutionDays: 10,
          blockedCountsAsEvidence: false,
          unapprovedCountsAsCoverage: false,
        }),
      );
      expect((await pass()).qualityPoint).toBe(true);

      const releaseId = await release();
      ok(await post(snapshotsPath(releaseId)), 201);

      const trend = ok<{
        trackedSince: string;
        points: Array<{
          metrics: {
            execution: { passRate: number | null; failed: number };
            coverage: { coverage: number | null };
            gaps: { total: number };
          };
          settings: { coverageGaps: { recentExecutionDays: number } };
        }>;
        daily: Array<{ date: string; metrics: unknown }>;
        readiness: Array<{ releaseId: string; trigger: string }>;
      }>(await get(`/api/v1/projects/${acme.projectId}/quality-trend?${since(7)}`));
      expect(trend.points).toHaveLength(4);
      expect(trend.points.map((p) => p.metrics.execution.passRate)).toEqual([null, 0, 50, 50]);
      expect(trend.points.at(-1)?.settings.coverageGaps.recentExecutionDays).toBe(10);
      expect(trend.points[0]?.metrics.coverage.coverage).toBe(100);
      // Daily values start the day tracking started: today only.
      expect(trend.daily).toHaveLength(1);
      expect(trend.daily[0]?.metrics).toEqual(trend.points.at(-1)?.metrics);
      expect(trend.readiness).toEqual([expect.objectContaining({ releaseId, trigger: 'manual' })]);

      await expect(
        appRole.$executeRawUnsafe(`DELETE FROM "project_quality_points"`),
      ).rejects.toThrow();
      expect(
        (await get(`/api/v1/projects/${acme.projectId}/quality-trend`, globex.owner, globex))
          .statusCode,
      ).toBe(404);
    });
  });
});
