import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaService } from '../src/database/prisma.service';
import { BREVO_FREE_TIER_QUOTA } from '../src/integrations/email-brevo/brevo-email.adapter';
import { EmailSendQuotaRepository } from '../src/modules/notifications/email-send-quota.repository';
import { createTestApp } from './utils/create-test-app';

/**
 * Brevo increment 2 (ADR 0033): the persistent, account-wide send quota.
 * Rows are aged with the database clock, the same clock the function reads,
 * so the 24 h window is tested without waiting or faking time.
 */
describe('email send quota', () => {
  let app: NestFastifyApplication;
  let prisma: PrismaService;
  let quota: EmailSendQuotaRepository;
  let asApp: PrismaClient;

  const appRoleUrl = (): string => {
    const url = new URL(
      process.env['TEST_DATABASE_URL'] ??
        'postgresql://qaflow:qaflow@localhost:5433/qa_flow_hub_test?schema=public',
    );
    url.username = 'qaflow_app';
    url.password = process.env['TEST_APP_DATABASE_PASSWORD'] ?? 'qaflow_app_test';
    return url.toString();
  };

  /** `count` reservations made `ageSeconds` ago by the database clock. */
  const fill = (count: number, ageSeconds: number, provider = 'brevo') =>
    prisma.$executeRaw`
      INSERT INTO "email_send_reservations" ("provider", "reservedAt")
      SELECT ${provider}, clock_timestamp() - make_interval(secs => ${ageSeconds}::double precision)
      FROM generate_series(1, ${count}::int)`;

  const used = (provider = 'brevo') => prisma.emailSendReservation.count({ where: { provider } });

  const dbNow = async (): Promise<number> => {
    const [row] = await prisma.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
    return row!.now.getTime();
  };

  /** A reservation from another process: its own connection, as the runtime role. */
  const reserveFrom = async (client: PrismaClient): Promise<boolean> => {
    const [row] = await client.$queryRaw<Array<{ granted: boolean }>>`
      SELECT granted FROM reserve_email_send('brevo', 300, 86400)`;
    return row!.granted;
  };

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    quota = app.get(EmailSendQuotaRepository);
    asApp = new PrismaClient({ datasources: { db: { url: appRoleUrl() } } });
  });

  beforeEach(async () => {
    await prisma.truncateAllTables();
  });

  afterAll(async () => {
    await asApp.$disconnect();
    await app.close();
  });

  it('grants the 300th send of a window and refuses the 301st', async () => {
    await fill(299, 3600);
    expect(await quota.reserve('brevo', BREVO_FREE_TIER_QUOTA)).toEqual({ granted: true });
    expect(await used()).toBe(300);

    const refused = await quota.reserve('brevo', BREVO_FREE_TIER_QUOTA);
    expect(refused.granted).toBe(false);
    expect(await used()).toBe(300);

    // The oldest reservation (an hour old) leaves the window in 23 h.
    const [oldest] = await prisma.$queryRaw<Array<{ at: Date }>>`
      SELECT min("reservedAt") AS at FROM "email_send_reservations"`;
    expect(!refused.granted && refused.retryAt.getTime()).toBe(
      oldest!.at.getTime() + 86_400_000 + 1,
    );
  });

  it('counts a rolling 24 h window, not a calendar day', async () => {
    await fill(300, 86_401);
    expect(await quota.reserve('brevo', BREVO_FREE_TIER_QUOTA)).toEqual({ granted: true });

    await prisma.truncateAllTables();
    await fill(300, 86_399);
    const before = await dbNow();
    const refused = await quota.reserve('brevo', BREVO_FREE_TIER_QUOTA);
    expect(refused.granted).toBe(false);
    const wait = refused.granted ? Number.NaN : refused.retryAt.getTime() - before;
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThan(5_000);
  });

  it('never lets concurrent replicas take more than the limit', async () => {
    await fill(290, 60);
    const results = await Promise.all([
      ...Array.from({ length: 15 }, () =>
        quota.reserve('brevo', BREVO_FREE_TIER_QUOTA).then((r) => r.granted),
      ),
      ...Array.from({ length: 15 }, () => reserveFrom(asApp)),
    ]);
    expect(results.filter(Boolean)).toHaveLength(10);
    expect(await used()).toBe(300);
  });

  it('remembers across a restart: a new process sees the same count', async () => {
    await fill(300, 60);
    const restarted = new PrismaClient({ datasources: { db: { url: appRoleUrl() } } });
    try {
      expect(await reserveFrom(restarted)).toBe(false);
    } finally {
      await restarted.$disconnect();
    }
    expect(await used()).toBe(300);
  });

  it('keeps each provider account apart', async () => {
    await fill(300, 60, 'brevo');
    expect(await quota.reserve('other', BREVO_FREE_TIER_QUOTA)).toEqual({ granted: true });
    expect(await used('other')).toBe(1);
  });

  it('prunes reservations a day past the window', async () => {
    await fill(5, 86_400 * 2 + 60);
    await fill(3, 86_400 + 60);
    await quota.reserve('brevo', BREVO_FREE_TIER_QUOTA);
    expect(await used()).toBe(4);
  });

  it('gives the runtime role no way to read, reset or forge the count', async () => {
    await fill(1, 60);
    await expect(asApp.$queryRaw`SELECT count(*) FROM "email_send_reservations"`).rejects.toThrow(
      /permission denied/,
    );
    await expect(asApp.$executeRaw`DELETE FROM "email_send_reservations"`).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      asApp.$executeRaw`INSERT INTO "email_send_reservations" ("provider") VALUES ('brevo')`,
    ).rejects.toThrow(/permission denied/);
    expect(await used()).toBe(1);
  });

  it('fails closed on an invalid policy instead of granting', async () => {
    await expect(quota.reserve('brevo', { limit: 0, windowSeconds: 86_400 })).rejects.toThrow();
    await expect(quota.reserve('', BREVO_FREE_TIER_QUOTA)).rejects.toThrow();
    expect(await prisma.emailSendReservation.count()).toBe(0);
  });
});
