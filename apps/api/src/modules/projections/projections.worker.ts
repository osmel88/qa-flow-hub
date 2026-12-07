import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service';
import { ProjectionsService } from './projections.service';

/**
 * The in-process scheduler of the projections (S8-F1), on the pattern of the
 * notification outbox worker: one per API replica, coordinated through the
 * database (`FOR UPDATE SKIP LOCKED` plus a lease), never overlapping itself.
 * With PROJECTIONS_ENABLED false it only prunes: the triggers mark every
 * write regardless, and with no projection to invalidate every mark goes.
 */
@Injectable()
export class ProjectionsWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ProjectionsWorker.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly projections: ProjectionsService,
    private readonly config: AppConfigService,
  ) {}

  onModuleInit(): void {
    const { workerIntervalMs } = this.config.projections;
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
      if (!this.config.projections.enabled) {
        await this.projections.prune();
        return;
      }
      const result = await this.projections.drain();
      if (result.claimed > 0 || result.pruned > 0) {
        this.logger.log(
          `Projection pass: pruned=${result.pruned} claimed=${result.claimed} refreshed=${result.refreshed} failed=${result.failed}`,
        );
      }
    } catch (error: unknown) {
      this.logger.error(
        `Projection pass failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.running = false;
    }
  }
}
