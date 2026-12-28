import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../src/database/prisma.service';
import {
  BrevoEmailAdapter,
  HttpRequest,
  HttpResponse,
  fetchTransport,
} from '../src/integrations/email-brevo/brevo-email.adapter';
import { EmailSendQuotaRepository } from '../src/modules/notifications/email-send-quota.repository';
import { NotificationsService } from '../src/modules/notifications/notifications.service';
import { OperationalMetrics } from '../src/observability/operational-metrics';
import { createTestApp } from './utils/create-test-app';
import { TestAccount, TestWorkspace, createWorkspace, injector } from './utils/workspace';

const BREVO_ID = '<202612281200.12345678901@smtp-relay.mailin.fr>';

/**
 * Brevo increment 2: the outbox with a quota'd adapter. Brevo is bound only
 * inside this suite, over a fake transport: no request leaves the process.
 */
describe('notification outbox with the Brevo send quota', () => {
  let app: NestFastifyApplication;
  let prisma: PrismaService;
  let notifications: NotificationsService;
  let workspace: TestWorkspace;
  let tester: TestAccount;
  const transport = vi.fn<(request: HttpRequest) => Promise<HttpResponse>>();

  const request = injector(() => app);

  const reply = (status: number, body: unknown = {}): Promise<HttpResponse> =>
    Promise.resolve({ status, text: () => Promise.resolve(JSON.stringify(body)) });

  const fill = (count: number) =>
    prisma.$executeRaw`
      INSERT INTO "email_send_reservations" ("provider", "reservedAt")
      SELECT 'brevo', clock_timestamp() - interval '1 minute' FROM generate_series(1, ${count}::int)`;

  const reservations = () => prisma.emailSendReservation.count({ where: { provider: 'brevo' } });

  const counter = (event: string): number => {
    const line = app
      .get(OperationalMetrics)
      .render(null)
      .split('\n')
      .find((row) => row.startsWith(`notification_events_total{event="${event}"}`));
    return Number(line?.split(' ').pop() ?? Number.NaN);
  };

  const assignDefect = async (): Promise<string> => {
    const created = await request('POST', '/api/v1/defects', {
      payload: {
        projectId: workspace.projectId,
        title: 'Checkout is broken',
        assigneeId: tester.userId,
      },
      token: workspace.owner.accessToken,
      organizationId: workspace.organizationId,
    });
    expect(created.statusCode).toBe(201);
    const row = await prisma.notification.findFirstOrThrow({
      where: { type: 'defect_assignment', recipientUserId: tester.userId },
      orderBy: { createdAt: 'desc' },
    });
    return row.id;
  };

  const row = (id: string) => prisma.notification.findUniqueOrThrow({ where: { id } });

  beforeAll(async () => {
    const adapter = new BrevoEmailAdapter(
      {
        apiKey: 'xkeysib-fake-key-for-tests-only-0000',
        senderEmail: process.env['EMAIL_FROM'] ?? 'no-reply@qa-flow-hub.local',
        timeoutMs: 1000,
      },
      (req) => transport(req),
    );
    app = await createTestApp({ emailAdapter: adapter });
    prisma = app.get(PrismaService);
    notifications = app.get(NotificationsService);
  });

  beforeEach(async () => {
    await prisma.truncateAllTables();
    transport.mockReset();
    transport.mockImplementation(() => reply(201, { messageId: BREVO_ID }));
    workspace = await createWorkspace(app);
    tester = await workspace.addMember('tester');
    await prisma.notification.deleteMany();
    await prisma.$executeRaw`DELETE FROM "email_send_reservations" WHERE true`;
    transport.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    await app.close();
  });

  it('reserves a slot before the call and stores the provider id', async () => {
    const id = await assignDefect();
    expect(await row(id)).toMatchObject({
      status: 'sent',
      provider: 'brevo',
      providerMessageId: BREVO_ID,
      attempts: 1,
    });
    expect(transport).toHaveBeenCalledTimes(1);
    expect(await reservations()).toBe(1);
  });

  it('keeps counting an attempt that failed after its reservation', async () => {
    transport.mockImplementationOnce(() => reply(503, { message: 'down' }));
    const id = await assignDefect();
    expect(await row(id)).toMatchObject({
      status: 'failed',
      failureReason: 'provider_unavailable',
    });
    expect(await reservations()).toBe(1);

    await prisma.notification.update({
      where: { id },
      data: { nextAttemptAt: new Date(Date.now() - 1000) },
    });
    expect(await notifications.drainOutbox()).toMatchObject({ claimed: 1, sent: 1 });
    expect(await reservations()).toBe(2);
  });

  it('defers at the limit without calling Brevo or spending an attempt', async () => {
    await fill(300);
    const deferred = counter('quota_deferred');
    const id = await assignDefect();

    const waiting = await row(id);
    expect(waiting).toMatchObject({
      status: 'pending',
      attempts: 0,
      failureReason: 'email_quota_exhausted',
    });
    expect(waiting.leaseUntil!.getTime()).toBeGreaterThan(Date.now() + 86_000_000);
    expect(transport).not.toHaveBeenCalled();
    expect(await reservations()).toBe(300);
    expect(counter('quota_deferred') - deferred).toBe(1);
    expect(await notifications.drainOutbox()).toMatchObject({ claimed: 0 });

    // A day later the window has room and the lease is over.
    await prisma.$executeRaw`UPDATE "email_send_reservations" SET "reservedAt" = "reservedAt" - interval '1 day'`;
    await prisma.notification.update({
      where: { id },
      data: { leaseUntil: new Date(Date.now() - 1000) },
    });
    expect(await notifications.drainOutbox()).toMatchObject({ claimed: 1, sent: 1 });
    expect(await row(id)).toMatchObject({ status: 'sent', attempts: 1, failureReason: null });
  });

  it('defers a due retry without burning it', async () => {
    transport.mockImplementationOnce(() => reply(429));
    const id = await assignDefect();
    expect(await row(id)).toMatchObject({ status: 'failed', attempts: 1 });
    await fill(299);
    await prisma.notification.update({
      where: { id },
      data: { nextAttemptAt: new Date(Date.now() - 1000) },
    });

    expect(await notifications.drainOutbox()).toMatchObject({ claimed: 1 });
    const deferred = await row(id);
    expect(deferred).toMatchObject({
      status: 'failed',
      attempts: 1,
      failureReason: 'email_quota_exhausted',
    });
    expect(deferred.nextAttemptAt).toEqual(deferred.leaseUntil);
    expect(deferred.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());
    expect(transport).toHaveBeenCalledTimes(1);
    expect(await notifications.drainOutbox()).toMatchObject({ claimed: 0 });
  });

  it('sends a 2xx with an oversized body once: sent, no id, never retried', async () => {
    const chunk = new TextEncoder().encode('x'.repeat(1024));
    let cancelled = false;
    const endless = new ReadableStream<Uint8Array>(
      {
        pull: (controller) => controller.enqueue(chunk),
        cancel: () => {
          cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(endless, { status: 201 })));
    transport.mockImplementationOnce((req) => fetchTransport(req));

    const id = await assignDefect();
    expect(await row(id)).toMatchObject({
      status: 'sent',
      providerMessageId: null,
      attempts: 1,
      failureReason: null,
    });
    expect(cancelled).toBe(true);
    expect(await notifications.drainOutbox()).toMatchObject({ claimed: 0 });
    expect(transport).toHaveBeenCalledTimes(1);
    expect(await reservations()).toBe(1);
  });

  it('fails closed when the quota cannot be read', async () => {
    vi.spyOn(app.get(EmailSendQuotaRepository), 'reserve').mockRejectedValueOnce(
      new Error('connection terminated'),
    );
    const id = await assignDefect();
    const deferred = await row(id);
    expect(deferred).toMatchObject({
      status: 'pending',
      attempts: 0,
      failureReason: 'email_quota_unavailable',
    });
    expect(deferred.leaseUntil!.getTime()).toBeGreaterThan(Date.now());
    expect(transport).not.toHaveBeenCalled();
    expect(await reservations()).toBe(0);
  });
});
