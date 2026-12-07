import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../../config/app-config.service';
import { ProjectionsWorker } from './projections.worker';
import type { ProjectionsService } from './projections.service';

const config = (enabled: boolean) =>
  ({
    projections: { enabled, workerIntervalMs: 1_000, freshnessMs: 60_000, batch: 5 },
  }) as unknown as AppConfigService;

const service = () => ({
  drain: vi.fn().mockResolvedValue({ pruned: 0, claimed: 0, refreshed: 0, failed: 0 }),
  prune: vi.fn().mockResolvedValue(0),
});

describe('ProjectionsWorker', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('drains on every interval when enabled', async () => {
    vi.useFakeTimers();
    const projections = service();
    const worker = new ProjectionsWorker(
      projections as unknown as ProjectionsService,
      config(true),
    );
    worker.onModuleInit();
    await vi.advanceTimersByTimeAsync(3_000);
    worker.onModuleDestroy();
    expect(projections.drain).toHaveBeenCalledTimes(3);
    expect(projections.prune).not.toHaveBeenCalled();
  });

  it('only prunes marks when disabled', async () => {
    const projections = service();
    const worker = new ProjectionsWorker(
      projections as unknown as ProjectionsService,
      config(false),
    );
    await worker.tick();
    expect(projections.prune).toHaveBeenCalledTimes(1);
    expect(projections.drain).not.toHaveBeenCalled();
  });

  it('never overlaps itself and survives a failed pass', async () => {
    const projections = service();
    let release: () => void = () => undefined;
    projections.drain.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ pruned: 0, claimed: 1, refreshed: 1, failed: 0 });
        }),
    );
    const worker = new ProjectionsWorker(
      projections as unknown as ProjectionsService,
      config(true),
    );
    const first = worker.tick();
    await worker.tick();
    expect(projections.drain).toHaveBeenCalledTimes(1);
    release();
    await first;
    projections.drain.mockRejectedValueOnce(new Error('database down'));
    await expect(worker.tick()).resolves.toBeUndefined();
    await worker.tick();
    expect(projections.drain).toHaveBeenCalledTimes(3);
  });
});
