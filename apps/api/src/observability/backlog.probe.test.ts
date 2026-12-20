import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../database/prisma.service';
import { BacklogProbe } from './backlog.probe';
import { OperationalMetrics } from './operational-metrics';

describe('BacklogProbe', () => {
  it('converts the rows and caches them for ten seconds', async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValue([{ queue: 'notifications_pending', items: 3n, oldestSeconds: 7.25 }]);
    const probe = new BacklogProbe(
      { $queryRaw: queryRaw } as unknown as PrismaService,
      new OperationalMetrics(),
    );
    const rows = await probe.sample(1_000);
    expect(rows).toEqual([{ queue: 'notifications_pending', items: 3, oldestSeconds: 7.25 }]);
    await probe.sample(5_000);
    expect(queryRaw).toHaveBeenCalledTimes(1);
    await probe.sample(12_000);
    expect(queryRaw).toHaveBeenCalledTimes(2);
  });

  it('returns null and counts the error when the database cannot be read', async () => {
    const metrics = new OperationalMetrics();
    const probe = new BacklogProbe(
      { $queryRaw: vi.fn().mockRejectedValue(new Error('down')) } as unknown as PrismaService,
      metrics,
    );
    expect(await probe.sample()).toBeNull();
    expect(metrics.render(null)).toContain('backlog_read_errors_total 1');
  });
});
