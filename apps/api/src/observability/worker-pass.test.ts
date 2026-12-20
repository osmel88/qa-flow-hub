import { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { TenantContextService } from '../database/tenant-context.service';
import { OperationalMetrics } from './operational-metrics';
import { runWorkerPass } from './worker-pass';

const logger = () => {
  const log = vi.fn();
  const error = vi.fn();
  return { log, error, instance: { log, error } as unknown as Logger };
};

describe('runWorkerPass', () => {
  it('records a successful pass and logs it when noteworthy, under one correlation id', async () => {
    const tenant = new TenantContextService();
    const metrics = new OperationalMetrics();
    const { log, instance } = logger();
    const seen: Array<string | undefined> = [];
    await runWorkerPass({
      worker: 'history',
      logger: instance,
      tenant,
      metrics,
      work: async () => {
        seen.push(tenant.requestId);
        await Promise.resolve();
        seen.push(tenant.runAsSystem('org-1', () => tenant.requestId));
        return { claimed: 2, refreshed: 2, failed: 0 };
      },
      noteworthy: (result) => result.claimed > 0,
    });
    expect(seen[0]).toMatch(/^history-[0-9a-f-]{36}$/);
    expect(seen[1]).toBe(seen[0]);
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ msg: 'worker pass', worker: 'history', claimed: 2 }),
    );
    const text = metrics.render(null);
    expect(text).toContain('worker_passes_total{worker="history",outcome="ok"} 1');
    expect(text).toContain('worker_items_total{worker="history",result="refreshed"} 2');
  });

  it('keeps idle passes out of the log', async () => {
    const { log, instance } = logger();
    await runWorkerPass({
      worker: 'notifications',
      logger: instance,
      work: async () => ({ claimed: 0 }),
      noteworthy: (result) => result.claimed > 0,
    });
    expect(log).not.toHaveBeenCalled();
  });

  it('counts and logs a failed pass without throwing', async () => {
    const metrics = new OperationalMetrics();
    const { error, instance } = logger();
    await expect(
      runWorkerPass({
        worker: 'projections',
        logger: instance,
        metrics,
        work: async () => {
          throw new Error('database unavailable');
        },
        noteworthy: () => true,
      }),
    ).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ msg: 'worker pass failed', error: 'database unavailable' }),
    );
    expect(metrics.render(null)).toContain(
      'worker_passes_total{worker="projections",outcome="error"} 1',
    );
  });
});
