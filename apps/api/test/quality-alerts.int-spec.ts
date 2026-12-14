import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PrismaClient } from '@prisma/client';
import { qualityAlertDedupeKey } from '@qa-flow-hub/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TenantContextService } from '../src/database/tenant-context.service';
import { MockEmailAdapter } from '../src/integrations/email-mock/email-mock.adapter';
import { HistoryService } from '../src/modules/history/history.service';
import { NotificationsService } from '../src/modules/notifications/notifications.service';
import { QualityAlertsService } from '../src/modules/quality-alerts/quality-alerts.service';
import { ReleaseReadinessSnapshotsService } from '../src/modules/releases/release-readiness-snapshots.service';
import { createTestApp } from './utils/create-test-app';
import { TestAccount, TestWorkspace, createWorkspace, injector } from './utils/workspace';

/**
 * Operational quality alerts (S8-F5), with the API connected as `qaflow_app`:
 * what each scan detects, who hears about it, and why a second scan, a retry
 * or another tenant never produces a second row.
 */
describe('Operational quality alerts', () => {
  let app: NestFastifyApplication;
  let owner: PrismaClient;
  let acme: TestWorkspace;
  let globex: TestWorkspace;

  const DAY = 86_400_000;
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
  const patch = (path: string, body: object, account = acme.owner) =>
    request('PATCH', path, as(account, body));
  const del = (path: string, account = acme.owner) => request('DELETE', path, as(account));

  const tenant = () => app.get(TenantContextService);
  /** One history pass, as the worker runs it. */
  const pass = (workspace: TestWorkspace = acme) =>
    tenant().runForOrganization(workspace.organizationId, () =>
      app.get(HistoryService).refreshProject(workspace.projectId),
    );
  /** One alert scan, as the listener runs it after a pass. */
  const scan = (workspace: TestWorkspace = acme, now = new Date(), projectId?: string) =>
    tenant().runAsSystem(workspace.organizationId, () =>
      app.get(QualityAlertsService).scanProject(projectId ?? workspace.projectId, now),
    );
  const alerts = (type: string) =>
    owner.notification.findMany({
      where: { type: type as never },
      orderBy: [{ createdAt: 'asc' }, { recipientEmail: 'asc' }],
    });
  const recipients = async (type: string) =>
    (await alerts(type)).map((row) => row.recipientUserId).sort();

  let suiteId = '';
  const testCase = async (title: string): Promise<string> => {
    if (suiteId === '') {
      suiteId = ok<{ id: string }>(
        await post('/api/v1/test-suites', { projectId: acme.projectId, name: 'Alerts' }),
        201,
      ).id;
    }
    return ok<{ id: string }>(
      await post('/api/v1/test-cases', { suiteId, title, steps: [{ action: 'Open' }] }),
      201,
    ).id;
  };
  const requirement = async (title: string) =>
    ok<{ id: string }>(
      await post('/api/v1/requirements', { projectId: acme.projectId, title }),
      201,
    ).id;
  const assess = async (id: string, manualLevel: string) =>
    ok(await put(`/api/v1/risk/requirement/${id}`, { manualLevel }));
  const gapsBase = () => `/api/v1/projects/${acme.projectId}/coverage-gaps`;
  const revoke = async (account: TestAccount, permission: string) =>
    ok(
      await put(`/api/v1/projects/${acme.projectId}/permissions/members/${account.userId}`, {
        overrides: [{ permission, effect: 'revoke' }],
      }),
    );
  const suspend = (account: TestAccount) =>
    owner.organizationMember.updateMany({
      where: { organizationId: acme.organizationId, userId: account.userId },
      data: { status: 'suspended' },
    });
  /** Moves every recorded gap event of the project back in time. */
  const age = async (ms: number) => {
    await owner.$executeRawUnsafe(`ALTER TABLE "coverage_gap_events" DISABLE TRIGGER USER`);
    try {
      await owner.$executeRaw`UPDATE coverage_gap_events SET "occurredAt" = "occurredAt" - (${ms} * interval '1 millisecond')`;
    } finally {
      await owner.$executeRawUnsafe(`ALTER TABLE "coverage_gap_events" ENABLE TRIGGER USER`);
    }
  };

  describe('critical coverage gaps', () => {
    it('announces a new critical gap once, to the members who manage risk', async () => {
      const lead = await acme.addMember('qa_lead', 'lead');
      const tester = await acme.addMember('tester', 'tester');
      await pass(); // baseline: what existed before tracking never alerts
      expect((await scan()).coverage_gap_critical_opened.detected).toBe(0);

      const req = await requirement('Payments');
      await assess(req, 'critical');
      await pass();
      const first = await scan();
      expect(first.coverage_gap_critical_opened).toMatchObject({ detected: 1, created: 2 });
      expect(await recipients('coverage_gap_critical_opened')).toEqual(
        [acme.owner.userId, lead.userId].sort(),
      );
      expect(await recipients('coverage_gap_critical_opened')).not.toContain(tester.userId);

      const [row] = await alerts('coverage_gap_critical_opened');
      expect(row).toMatchObject({ status: 'sent', organizationId: acme.organizationId });
      expect(row?.metadata).toMatchObject({
        projectId: acme.projectId,
        entityType: 'coverage_gap',
        gapType: 'critical_risk_uncovered',
        occurrence: 'opened',
      });
      expect(row?.dedupeKey).toBe(
        qualityAlertDedupeKey(
          'coverage_gap_critical_opened',
          acme.organizationId,
          (row?.metadata as Record<string, string>)['eventId']!,
          row!.recipientUserId!,
        ),
      );

      // A second scan, another pass without change and a pass after more work: no new row.
      expect((await scan()).coverage_gap_critical_opened).toMatchObject({
        created: 0,
        duplicates: 2,
      });
      await pass();
      await scan();
      expect(await alerts('coverage_gap_critical_opened')).toHaveLength(2);
    });

    it('does not repeat a reopening within the cool-down, but does after it', async () => {
      await pass();
      const req = await requirement('Refunds');
      await assess(req, 'critical');
      await pass();
      await scan();
      expect(await alerts('coverage_gap_critical_opened')).toHaveLength(1);

      // Resolved (no longer critical), then critical again the same day: flapping.
      await assess(req, 'low');
      await pass();
      await assess(req, 'critical');
      await pass();
      // `detected` still counts the first opening (already announced: a duplicate).
      expect((await scan()).coverage_gap_critical_opened).toMatchObject({ created: 0 });
      expect(await alerts('coverage_gap_critical_opened')).toHaveLength(1);

      // Two days later the same gap reopens: a new occurrence, announced once.
      await assess(req, 'low');
      await pass();
      await age(2 * DAY);
      await assess(req, 'critical');
      await pass();
      const later = await scan();
      expect(later.coverage_gap_critical_opened).toMatchObject({ detected: 1, created: 1 });
      const rows = await alerts('coverage_gap_critical_opened');
      expect(rows).toHaveLength(2);
      expect((rows[1]?.metadata as Record<string, string>)['occurrence']).toBe('escalated');
    });

    it('skips members without risk.manage, suspended members and disabled preferences', async () => {
      const lead = await acme.addMember('qa_lead', 'lead');
      const lead2 = await acme.addMember('qa_lead', 'lead2');
      const lead3 = await acme.addMember('qa_lead', 'lead3');
      await revoke(lead, 'risk.manage');
      await suspend(lead2);
      ok(
        await request('PATCH', '/api/v1/notifications/preferences', {
          token: lead3.accessToken,
          payload: { qualityAlerts: false },
        }),
      );
      await pass();
      await assess(await requirement('Ledger'), 'critical');
      await pass();
      await scan();
      const rows = await alerts('coverage_gap_critical_opened');
      expect(rows.map((row) => row.recipientUserId).sort()).toEqual(
        [acme.owner.userId, lead3.userId].sort(),
      );
      expect(rows.find((row) => row.recipientUserId === lead3.userId)).toMatchObject({
        status: 'skipped',
        skipReason: 'category_disabled',
      });
    });

    it('keeps tenants apart', async () => {
      await pass();
      await assess(await requirement('Tax'), 'critical');
      await pass();
      // A scan in globex's context cannot reach acme's project.
      const foreign = await scan(globex, new Date(), acme.projectId);
      expect(foreign.coverage_gap_critical_opened.detected).toBe(0);
      expect(await alerts('coverage_gap_critical_opened')).toHaveLength(0);
      await scan();
      const rows = await alerts('coverage_gap_critical_opened');
      expect(rows.every((row) => row.organizationId === acme.organizationId)).toBe(true);
      expect(rows.map((row) => row.recipientUserId)).not.toContain(globex.owner.userId);
      // And globex's owner does not see acme's alert in their ledger.
      const theirs = ok<{ data: unknown[] }>(
        await get('/api/v1/notifications', globex.owner, globex),
      );
      expect(theirs.data).toHaveLength(0);
    });
  });

  describe('acceptances about to expire', () => {
    const accept = async (title: string, expiresInDays: number, account: TestAccount) => {
      const req = await requirement(title);
      await pass();
      return ok<{ id: string }>(
        await post(
          `${gapsBase()}/acceptances`,
          {
            gapId: `requirement_uncovered:requirement:${req}`,
            justification: 'Covered by the manual audit checklist',
            expiresAt: new Date(Date.now() + expiresInDays * DAY).toISOString(),
          },
          account,
        ),
        201,
      ).id;
    };

    it('tells the accepting user once, inside the configured notice window', async () => {
      const lead = await acme.addMember('qa_lead', 'lead');
      await pass();
      const soon = await accept('Invoices', 3, lead);
      await accept('Archive', 30, lead);
      const first = await scan();
      expect(first.coverage_gap_acceptance_expiring).toMatchObject({ detected: 1, created: 1 });
      const [row] = await alerts('coverage_gap_acceptance_expiring');
      expect(row?.recipientUserId).toBe(lead.userId);
      expect(row?.metadata).toMatchObject({ acceptanceId: soon, projectId: acme.projectId });

      expect((await scan()).coverage_gap_acceptance_expiring).toMatchObject({
        created: 0,
        duplicates: 1,
      });

      // The window comes from the project's quality settings.
      const settings = ok<{ version: number; config: Record<string, unknown> }>(
        await get(`/api/v1/projects/${acme.projectId}/quality-settings`),
      );
      ok(
        await put(`/api/v1/projects/${acme.projectId}/quality-settings`, {
          version: settings.version,
          config: {
            ...settings.config,
            alerts: { acceptanceExpiryNoticeDays: 45, reviewStaleDays: 5 },
          },
        }),
      );
      expect((await scan()).coverage_gap_acceptance_expiring.detected).toBe(2);
      expect(await alerts('coverage_gap_acceptance_expiring')).toHaveLength(2);
    });

    it('never announces a revoked or already expired acceptance', async () => {
      const lead = await acme.addMember('qa_lead', 'lead');
      await pass();
      const revoked = await accept('Payroll', 2, lead);
      ok(await del(`${gapsBase()}/acceptances/${revoked}`, lead));
      const expired = await accept('Shipping', 2, lead);
      await owner.coverageGapAcceptance.update({
        where: { id: expired },
        data: {
          acceptedAt: new Date(Date.now() - 2 * DAY),
          expiresAt: new Date(Date.now() - 1000),
        },
      });
      expect((await scan()).coverage_gap_acceptance_expiring.detected).toBe(0);
      expect(await alerts('coverage_gap_acceptance_expiring')).toHaveLength(0);
    });

    it('skips an undelivered notice whose acceptance was revoked in between', async () => {
      const lead = await acme.addMember('qa_lead', 'lead');
      await pass();
      const id = await accept('Refunds', 2, lead);
      // The first attempt fails; the outbox retries after the revocation.
      vi.spyOn(app.get(MockEmailAdapter), 'send').mockResolvedValueOnce({
        accepted: false,
        messageId: null,
        reason: 'provider_unavailable',
      });
      await scan();
      const [row] = await alerts('coverage_gap_acceptance_expiring');
      expect(row?.status).toBe('failed');
      await owner.notification.update({
        where: { id: row!.id },
        data: { nextAttemptAt: new Date(Date.now() - 1000) },
      });
      ok(await del(`${gapsBase()}/acceptances/${id}`, lead));
      await app.get(NotificationsService).drainOutbox();
      expect(await owner.notification.findUnique({ where: { id: row!.id } })).toMatchObject({
        status: 'skipped',
        skipReason: 'alert_obsolete',
      });
    });

    it('falls back to the risk managers when the accepting user left', async () => {
      const lead = await acme.addMember('qa_lead', 'lead');
      const lead2 = await acme.addMember('qa_lead', 'lead2');
      await pass();
      await accept('Vendors', 2, lead);
      await suspend(lead);
      await scan();
      expect(await recipients('coverage_gap_acceptance_expiring')).toEqual(
        [acme.owner.userId, lead2.userId].sort(),
      );
    });
  });

  describe('release readiness degraded', () => {
    const release = async (version = '1.0.0') =>
      ok<{ id: string }>(
        await post('/api/v1/releases', {
          projectId: acme.projectId,
          name: `Release ${version}`,
          version,
        }),
        201,
      ).id;
    const snapshotsPath = (id: string) => `/api/v1/releases/${id}/readiness/snapshots`;
    /** Two snapshots with the given decisions; the newest is `to`. */
    const history = async (releaseId: string, from: string, to: string) => {
      const older = ok<{ id: string }>(await post(snapshotsPath(releaseId)), 201).id;
      const newer = ok<{ id: string }>(await post(snapshotsPath(releaseId)), 201).id;
      await owner.$executeRawUnsafe(
        `ALTER TABLE "release_readiness_snapshots" DISABLE TRIGGER USER`,
      );
      try {
        await owner.releaseReadinessSnapshot.update({
          where: { id: older },
          data: {
            decision: from as never,
            capturedById: null,
            capturedAt: new Date(Date.now() - 60_000),
          },
        });
        await owner.releaseReadinessSnapshot.update({
          where: { id: newer },
          data: { decision: to as never, capturedById: null, capturedAt: new Date() },
        });
      } finally {
        await owner.$executeRawUnsafe(
          `ALTER TABLE "release_readiness_snapshots" ENABLE TRIGGER USER`,
        );
      }
      return newer;
    };

    it.each([
      ['go', 'go_with_risks'],
      ['go', 'no_go'],
      ['go_with_risks', 'no_go'],
    ])('alerts on %s → %s, once', async (from, to) => {
      vi.spyOn(ReleaseReadinessSnapshotsService.prototype, 'observe').mockResolvedValue(null);
      const manager = await acme.addMember('project_manager', 'pm');
      await acme.addMember('tester', 'tester');
      const releaseId = await release();
      const snapshotId = await history(releaseId, from, to);
      expect((await scan()).release_readiness_degraded).toMatchObject({ detected: 1, created: 2 });
      expect(await recipients('release_readiness_degraded')).toEqual(
        [acme.owner.userId, manager.userId].sort(),
      );
      const [row] = await alerts('release_readiness_degraded');
      expect(row?.metadata).toMatchObject({
        releaseId,
        snapshotId,
        fromDecision: from,
        toDecision: to,
        projectId: acme.projectId,
      });
      expect((await scan()).release_readiness_degraded).toMatchObject({
        created: 0,
        duplicates: 2,
      });
    });

    it.each([
      ['no_go', 'go'],
      ['go_with_risks', 'go'],
      ['go', 'go'],
      ['insufficient_data', 'no_go'],
      ['go', 'insufficient_data'],
    ])('stays silent on %s → %s', async (from, to) => {
      vi.spyOn(ReleaseReadinessSnapshotsService.prototype, 'observe').mockResolvedValue(null);
      await history(await release(), from, to);
      expect((await scan()).release_readiness_degraded.detected).toBe(0);
      expect(await alerts('release_readiness_degraded')).toHaveLength(0);
    });

    it('records an automatic snapshot when the decision changes, and only then', async () => {
      const releaseId = await release();
      await scan();
      const first = await owner.releaseReadinessSnapshot.findMany({ where: { releaseId } });
      expect(first.map((row) => row.trigger)).toEqual(['automatic']);
      expect(first[0]?.capturedById).toBeNull();
      await scan();
      expect(await owner.releaseReadinessSnapshot.count({ where: { releaseId } })).toBe(1);
      // A released release is no longer observed.
      ok(await post(`/api/v1/releases/${releaseId}/start`));
      ok(await post(`/api/v1/releases/${releaseId}/release`));
      await scan();
      expect(
        await owner.releaseReadinessSnapshot.count({ where: { releaseId, trigger: 'automatic' } }),
      ).toBe(1);
    });
  });

  describe('stale reviews', () => {
    const submit = async (title: string, reviewer: TestAccount) => {
      const id = await testCase(title);
      ok(
        await post(`/api/v1/test-cases/${id}/reviews`, {
          reviewerIds: [reviewer.userId],
          version: 1,
          note: 'Please check',
        }),
        201,
      );
      return id;
    };
    const backdate = (caseId: string, days: number) =>
      owner.testCaseReview.updateMany({
        where: { testCaseId: caseId },
        data: { submittedAt: new Date(Date.now() - days * DAY) },
      });

    it('reminds pending reviewers and the submitter once the round is stale', async () => {
      const lead = await acme.addMember('qa_lead', 'lead');
      const caseId = await submit('Checkout', lead);
      await backdate(caseId, 4);
      expect((await scan()).test_case_review_stale.detected).toBe(0);

      await backdate(caseId, 6);
      expect((await scan()).test_case_review_stale).toMatchObject({ detected: 1, created: 2 });
      const rows = await alerts('test_case_review_stale');
      expect(
        rows.map((row) => [row.recipientUserId, (row.metadata as Record<string, string>)['role']]),
      ).toEqual(
        expect.arrayContaining([
          [lead.userId, 'reviewer'],
          [acme.owner.userId, 'submitter'],
        ]),
      );
      expect(rows[0]?.metadata).toMatchObject({ entityId: caseId, version: '1' });
      expect((await scan()).test_case_review_stale).toMatchObject({ created: 0, duplicates: 2 });
    });

    it('never reminds about a closed round, nor someone who lost the project', async () => {
      const lead = await acme.addMember('qa_lead', 'lead');
      const approved = await submit('Login', lead);
      ok(
        await post(
          `/api/v1/test-cases/${approved}/reviews/current/decision`,
          { decision: 'approved', version: 1 },
          lead,
        ),
      );
      await backdate(approved, 10);
      expect((await scan()).test_case_review_stale.detected).toBe(0);

      const lead2 = await acme.addMember('qa_lead', 'lead2');
      const open = await submit('Search', lead2);
      await backdate(open, 10);
      await suspend(lead2);
      await scan();
      expect(await recipients('test_case_review_stale')).toEqual([acme.owner.userId]);
    });
  });

  describe('ledger: read state and links', () => {
    it('lets the recipient mark a notification read and returns a safe link', async () => {
      const lead = await acme.addMember('qa_lead', 'lead');
      await pass();
      await assess(await requirement('Payments'), 'critical');
      await pass();
      await scan();

      type Row = { id: string; readAt: string | null; link: string | null; projectId: string };
      const mine = ok<{ data: Row[] }>(
        await get('/api/v1/notifications?category=quality_alerts', lead),
      ).data;
      expect(mine).toHaveLength(1);
      expect(mine[0]).toMatchObject({
        readAt: null,
        projectId: acme.projectId,
        link: '/coverage-gaps?severity=critical&type=critical_risk_uncovered',
      });
      expect(
        ok<{ data: Row[] }>(await get('/api/v1/notifications?category=security', lead)).data,
      ).toHaveLength(0);

      const read = ok<Row>(
        await patch(`/api/v1/notifications/${mine[0]!.id}/read`, { read: true }, lead),
      );
      expect(read.readAt).not.toBeNull();
      const unread = ok<Row>(
        await patch(`/api/v1/notifications/${mine[0]!.id}/read`, { read: false }, lead),
      );
      expect(unread.readAt).toBeNull();
      // Someone else's row, or another tenant: 404.
      const tester = await acme.addMember('tester', 'tester');
      expect(
        (await patch(`/api/v1/notifications/${mine[0]!.id}/read`, { read: true }, tester))
          .statusCode,
      ).toBe(404);
      expect(
        (
          await request('PATCH', `/api/v1/notifications/${mine[0]!.id}/read`, {
            ...as(globex.owner, { read: true }, globex),
          })
        ).statusCode,
      ).toBe(404);

      // Once the project is hidden from the lead, the link is withheld.
      await owner.projectMember.deleteMany({
        where: { projectId: acme.projectId, userId: lead.userId },
      });
      const hidden = ok<{ data: Row[] }>(await get('/api/v1/notifications', lead)).data;
      expect(hidden[0]?.link).toBeNull();
    });
  });
});
