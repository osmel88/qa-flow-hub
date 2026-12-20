import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service';
import { TenantContextService } from '../../database/tenant-context.service';
import { OperationalMetrics } from '../../observability/operational-metrics';
import { runWorkerPass } from '../../observability/worker-pass';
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
    @Optional() private readonly operational?: OperationalMetrics,
    @Optional() private readonly tenant?: TenantContextService,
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
      await runWorkerPass({
        worker: 'projections',
        logger: this.logger,
        tenant: this.tenant,
        metrics: this.operational,
        work: async () =>
          this.config.projections.enabled
            ? this.projections.drain()
            : { pruned: await this.projections.prune(), claimed: 0, refreshed: 0, failed: 0 },
        noteworthy: (result) => result.claimed > 0 || result.pruned > 0,
      });
    } finally {
      this.running = false;
    }
  }
}
