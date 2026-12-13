import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service';
import { HistoryService } from './history.service';

/**
 * The in-process scheduler of the history passes (S8-F2), on the pattern of
 * the projections worker: one per API replica, coordinated through the
 * database (lease + `SKIP LOCKED`), never overlapping itself.
 */
@Injectable()
export class HistoryWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(HistoryWorker.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly history: HistoryService,
    private readonly config: AppConfigService,
  ) {}

  onModuleInit(): void {
    const { workerEnabled, workerIntervalMs } = this.config.history;
    if (!workerEnabled) return;
    this.timer = setInterval(() => void this.tick(), workerIntervalMs);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const result = await this.history.drain();
      if (result.claimed > 0) {
        this.logger.log(
          `History pass: claimed=${result.claimed} refreshed=${result.refreshed} failed=${result.failed}`,
        );
      }
    } catch (error: unknown) {
      this.logger.error(
        `History pass failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.running = false;
    }
  }
}
