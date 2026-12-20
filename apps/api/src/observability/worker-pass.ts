import { Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { TenantContextService } from '../database/tenant-context.service';
import {
  OperationalMetrics,
  WORKER_ITEM_RESULTS,
  WorkerItemResult,
  WorkerName,
  secondsSince,
} from './operational-metrics';

/**
 * One background worker pass, measured and correlated (S8-F6). The pass runs
 * under its own correlation id (`<worker>-<uuid>`) in the request context, so
 * every log line written during it — the pass summary, a project that failed
 * to refresh, an alert scan the pass triggered — carries the same `requestId`
 * and can be followed like a request. Item counts are the numeric fields of
 * the result whose names are known item results; nothing else becomes a label.
 */
export async function runWorkerPass<T extends object>(options: {
  worker: WorkerName;
  logger: Logger;
  work: () => Promise<T>;
  /** Whether the pass did something worth an info line; idle passes stay silent. */
  noteworthy: (result: T) => boolean;
  tenant?: TenantContextService | undefined;
  metrics?: OperationalMetrics | undefined;
}): Promise<void> {
  const { worker, logger, tenant, metrics } = options;
  const pass = async (): Promise<void> => {
    const started = performance.now();
    try {
      const result = await options.work();
      const seconds = secondsSince(started);
      metrics?.workerPass(worker, 'ok', seconds, itemsOf(result));
      if (options.noteworthy(result)) {
        logger.log({
          msg: 'worker pass',
          worker,
          durationMs: Math.round(seconds * 1000),
          ...result,
        });
      }
    } catch (error: unknown) {
      const seconds = secondsSince(started);
      metrics?.workerPass(worker, 'error', seconds);
      logger.error({
        msg: 'worker pass failed',
        worker,
        durationMs: Math.round(seconds * 1000),
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };
  if (tenant === undefined) return pass();
  return tenant.run({ requestId: `${worker}-${randomUUID()}` }, pass);
}

function itemsOf(result: object): Partial<Record<WorkerItemResult, number>> {
  const items: Partial<Record<WorkerItemResult, number>> = {};
  for (const key of WORKER_ITEM_RESULTS) {
    const value = (result as Record<string, unknown>)[key];
    if (typeof value === 'number') items[key] = value;
  }
  return items;
}
