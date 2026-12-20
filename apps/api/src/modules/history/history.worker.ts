import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service';
import { TenantContextService } from '../../database/tenant-context.service';
import { OperationalMetrics } from '../../observability/operational-metrics';
import { runWorkerPass } from '../../observability/worker-pass';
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
    @Optional() private readonly operational?: OperationalMetrics,
    @Optional() private readonly tenant?: TenantContextService,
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
      await runWorkerPass({
        worker: 'history',
        logger: this.logger,
        tenant: this.tenant,
        metrics: this.operational,
        work: () => this.history.drain(),
        noteworthy: (result) => result.claimed > 0,
      });
    } finally {
      this.running = false;
    }
  }
}
