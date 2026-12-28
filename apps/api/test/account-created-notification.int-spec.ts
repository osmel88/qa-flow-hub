import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../src/database/prisma.service';
import { DomainEventsPublisher } from '../src/events/domain-events';
import { MockEmailAdapter } from '../src/integrations/email-mock/email-mock.adapter';
import { NotificationsRepository } from '../src/modules/notifications/notifications.repository';
import { NotificationsService } from '../src/modules/notifications/notifications.service';
import { createTestApp } from './utils/create-test-app';
import { createWorkspace, injector } from './utils/workspace';

const PASSWORD = 'Str0ngPassword!';

/**
 * Account-created email (V2): one personal, global message per new account,
 * through the existing event → ledger → outbox pipeline and the mock provider.
 */
describe('account-created email', () => {
  let app: NestFastifyApplication;
  let prisma: PrismaService;
  let outbox: MockEmailAdapter;

  const request = injector(() => app);

  const register = (email: string, extra: object = {}) =>
    request('POST', '/api/v1/auth/register', {
      payload: { email, password: PASSWORD, fullName: 'Nova Person', ...extra },
    });

  const created = (where: object = {}) =>
    prisma.notification.findMany({
      where: { type: 'account_created', ...where },
      orderBy: { createdAt: 'asc' },
    });

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    outbox = app.get(MockEmailAdapter);
  });

  beforeEach(async () => {
    await prisma.truncateAllTables();
    outbox.reset();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await app.close();
  });

  it('emails only the new account, once, personal and global, in English by default', async () => {
    const response = await register('nova@example.test');
    expect(response.statusCode).toBe(201);
    const userId = response.json().user.id;

    const [row, ...rest] = await created();
    expect(rest).toHaveLength(0);
    expect(row).toMatchObject({
      organizationId: null,
      recipientUserId: userId,
      recipientEmail: 'nova@example.test',
      status: 'sent',
      attempts: 1,
      templateKey: 'account_created.v1',
      dedupeKey: `account_created:${userId}`,
      subject: 'Your Veritest account has been created',
      metadata: { entityType: 'user', entityId: userId, locale: 'en' },
    });
    const mail = outbox.find(row!.id);
    expect(mail?.to).toBe('nova@example.test');
    expect(mail?.text).toContain('Sign in');
    expect(JSON.stringify([row, mail])).not.toContain(PASSWORD);
    expect(JSON.stringify([row!.payload, row!.metadata])).not.toMatch(/password|token/i);
    expect([mail?.subject, mail?.text, mail?.html].join('\n')).not.toMatch(
      /organi[sz]ation|invit/i,
    );
  });

  it('writes it in Spanish when the sign-up was in Spanish', async () => {
    expect((await register('nova@example.test', { locale: 'es' })).statusCode).toBe(201);
    const [row] = await created();
    expect(row?.subject).toBe('Tu cuenta de Veritest ha sido creada');
    expect(outbox.find(row!.id)?.text).toContain('Iniciar sesión');
  });

  it('sends nothing for a duplicate, an invalid sign-up or a login', async () => {
    expect((await register('nova@example.test')).statusCode).toBe(201);
    expect((await register('nova@example.test')).statusCode).toBe(409);
    expect((await register('NOVA@example.test ')).statusCode).toBe(409);
    expect((await register('bad', {})).statusCode).toBe(400);
    expect((await register('short@example.test', { fullName: 'x' })).statusCode).toBe(400);
    const login = await request('POST', '/api/v1/auth/login', {
      payload: { email: 'nova@example.test', password: PASSWORD },
    });
    expect(login.statusCode).toBe(200);

    expect(await created()).toHaveLength(1);
    expect(outbox.all().filter((m) => m.to === 'nova@example.test')).toHaveLength(1);
    expect(
      await prisma.user.count({ where: { email: { in: ['bad', 'short@example.test'] } } }),
    ).toBe(0);
  });

  it('creates one account and one email for concurrent sign-ups of the same address', async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () => register('race@example.test')),
    );
    expect(results.filter((r) => r.statusCode === 201)).toHaveLength(1);
    expect(await prisma.user.count({ where: { email: 'race@example.test' } })).toBe(1);
    expect(await created()).toHaveLength(1);
  });

  it('never repeats on a re-published event, even concurrently', async () => {
    const userId = (await register('nova@example.test')).json().user.id;
    const events = app.get(DomainEventsPublisher);
    await Promise.all(
      Array.from({ length: 3 }, () =>
        events.publish('user.account.created', { userId, locale: 'es' }),
      ),
    );
    const rows = await created();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.subject).toBe('Your Veritest account has been created');
  });

  it('joins through an invitation with one account email and no second invitation email', async () => {
    const workspace = await createWorkspace(app);
    const invited = await request('POST', '/api/v1/organizations/current/invitations', {
      payload: { email: 'newcomer@example.test', role: 'tester' },
      token: workspace.owner.accessToken,
      organizationId: workspace.organizationId,
    });
    expect(invited.statusCode).toBe(201);
    const invitationsBefore = await prisma.notification.count({
      where: { type: 'organization_invitation' },
    });

    const response = await register('newcomer@example.test', {
      invitationToken: invited.json().token,
    });
    expect(response.statusCode).toBe(201);
    const userId = response.json().user.id;

    expect(await prisma.organizationMember.count({ where: { userId } })).toBe(1);
    expect(await prisma.notification.count({ where: { type: 'organization_invitation' } })).toBe(
      invitationsBefore,
    );
    const rows = await created({ recipientUserId: userId });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ organizationId: null, status: 'sent' });
  });

  it('keeps the current failure of a bad invitation, sending only the account email', async () => {
    const workspace = await createWorkspace(app);
    const invited = await request('POST', '/api/v1/organizations/current/invitations', {
      payload: { email: 'someone-else@example.test', role: 'tester' },
      token: workspace.owner.accessToken,
      organizationId: workspace.organizationId,
    });
    expect(invited.statusCode).toBe(201);

    const response = await register('opportunist@example.test', {
      invitationToken: invited.json().token,
    });
    expect(response.statusCode).toBe(409);
    const user = await prisma.user.findFirstOrThrow({
      where: { email: 'opportunist@example.test' },
    });
    expect(await prisma.organizationMember.count({ where: { userId: user.id } })).toBe(0);

    const [row] = await created({ recipientUserId: user.id });
    expect(row).toMatchObject({ organizationId: null, status: 'sent' });
    expect(outbox.find(row!.id)?.text).not.toMatch(/organi[sz]ation|joined|acme/i);
  });

  it('retries a transient failure without a second row, and preferences do not mute it', async () => {
    const response = await register('nova+defer@example.test');
    const account = response.json();
    const [failed] = await created();
    expect(failed).toMatchObject({
      status: 'failed',
      attempts: 1,
      failureReason: 'provider_unavailable',
    });

    const muted = await request('PATCH', '/api/v1/notifications/preferences', {
      payload: { emailEnabled: false },
      token: account.accessToken,
    });
    expect(muted.statusCode).toBe(200);

    // The mock now accepts the address; the retry is due.
    await prisma.user.update({
      where: { id: account.user.id },
      data: { email: 'nova@example.test' },
    });
    await prisma.notification.update({
      where: { id: failed!.id },
      data: { recipientEmail: 'nova@example.test', nextAttemptAt: new Date(Date.now() - 1000) },
    });
    expect(await app.get(NotificationsService).drainOutbox()).toMatchObject({
      claimed: 1,
      sent: 1,
    });
    const rows = await created();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'sent', attempts: 2 });
  });

  it('never fails or changes the sign-up when the email pipeline breaks', async () => {
    vi.spyOn(app.get(NotificationsRepository), 'createPending').mockRejectedValueOnce(
      new Error('ledger unavailable for nova@example.test'),
    );
    const response = await register('nova@example.test');
    expect(response.statusCode).toBe(201);
    expect(response.json().user.email).toBe('nova@example.test');
    expect(await prisma.user.count({ where: { email: 'nova@example.test' } })).toBe(1);
    expect(await created()).toHaveLength(0);
  });

  it('is invisible to other users and to organization operators', async () => {
    const workspace = await createWorkspace(app);
    const nova = (await register('nova@example.test')).json();
    expect(await created({ recipientUserId: nova.user.id })).toHaveLength(1);

    for (const path of [
      '/api/v1/notifications',
      '/api/v1/notifications?scope=organization',
      '/api/v1/notifications/outbox',
    ]) {
      const seen = await request('GET', path, {
        token: workspace.owner.accessToken,
        organizationId: workspace.organizationId,
      });
      expect(seen.statusCode).toBe(200);
      expect(JSON.stringify(seen.json())).not.toContain(nova.user.id);
      expect(JSON.stringify(seen.json())).not.toContain('account_created');
    }
  });
});
