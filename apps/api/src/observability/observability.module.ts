import { Global, Module } from '@nestjs/common';
import { BacklogProbe } from './backlog.probe';
import { OperationalMetrics } from './operational-metrics';

/** Global: workers, the outbox and the database client all report here. */
@Global()
@Module({
  providers: [OperationalMetrics, BacklogProbe],
  exports: [OperationalMetrics, BacklogProbe],
})
export class ObservabilityModule {}
