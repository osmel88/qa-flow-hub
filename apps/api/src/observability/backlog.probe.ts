import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { BacklogRow, OperationalMetrics } from './operational-metrics';

/** A scraper every few seconds costs one aggregate query per this interval at most. */
const CACHE_MS = 10_000;

/**
 * Reads the worker queues' depth for GET /metrics through
 * `operational_backlog()` (S8-F6). A failed read is counted and the gauges
 * are left out of that scrape: /metrics keeps answering when the database
 * does not, which is when an operator needs the other series most.
 */
@Injectable()
export class BacklogProbe {
  private readonly logger = new Logger(BacklogProbe.name);
  private cached: { at: number; rows: BacklogRow[] } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly metrics: OperationalMetrics,
  ) {}

  async sample(now: number = Date.now()): Promise<BacklogRow[] | null> {
    if (this.cached !== null && now - this.cached.at < CACHE_MS) return this.cached.rows;
    try {
      const rows = await this.prisma.$queryRaw<
        Array<{ queue: string; items: bigint | number; oldestSeconds: number }>
      >`SELECT "queue", "items", "oldestSeconds" FROM operational_backlog()`;
      const sampled = rows.map((row) => ({
        queue: row.queue,
        items: Number(row.items),
        oldestSeconds: Math.max(0, Math.round(Number(row.oldestSeconds) * 1000) / 1000),
      }));
      this.cached = { at: now, rows: sampled };
      return sampled;
    } catch (error: unknown) {
      this.metrics.backlogFailed();
      this.logger.warn(
        `Backlog read failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }
}
