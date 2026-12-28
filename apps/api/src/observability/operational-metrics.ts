import { Injectable } from '@nestjs/common';

/**
 * Operational series for GET /metrics (S8-F6): the background workers, the
 * notification outbox, readiness snapshot failures and the database query
 * count. Same rules as {@link HttpMetrics}: every label value comes from a
 * closed set written here, never from a tenant, project, user or entity id.
 */

export const WORKERS = ['projections', 'history', 'notifications'] as const;
export type WorkerName = (typeof WORKERS)[number];

/** What a pass did, per item; the outcome of the pass itself is separate. */
export const WORKER_ITEM_RESULTS = [
  'claimed',
  'refreshed',
  'failed',
  'pruned',
  'sent',
  'skipped',
] as const;
export type WorkerItemResult = (typeof WORKER_ITEM_RESULTS)[number];

export const NOTIFICATION_EVENTS = [
  'retry_scheduled',
  'retries_exhausted',
  'deduplicated',
  'quota_deferred',
] as const;
export type NotificationEvent = (typeof NOTIFICATION_EVENTS)[number];

export const SNAPSHOT_FAILURE_STAGES = ['compute', 'store'] as const;
export type SnapshotFailureStage = (typeof SNAPSHOT_FAILURE_STAGES)[number];

export interface BacklogRow {
  queue: string;
  items: number;
  oldestSeconds: number;
}

const PASS_BUCKETS_SECONDS = [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120];

interface Histogram {
  buckets: number[];
  sum: number;
  count: number;
}

@Injectable()
export class OperationalMetrics {
  private readonly passes = new Map<string, number>();
  private readonly durations = new Map<WorkerName, Histogram>();
  private readonly items = new Map<string, number>();
  private readonly lastSuccess = new Map<WorkerName, number>();
  private readonly notificationEvents = new Map<NotificationEvent, number>();
  private readonly snapshotFailures = new Map<SnapshotFailureStage, number>();
  private queries = 0;
  private backlogErrors = 0;

  workerPass(
    worker: WorkerName,
    outcome: 'ok' | 'error',
    seconds: number,
    items: Partial<Record<WorkerItemResult, number>> = {},
  ): void {
    increment(this.passes, `${worker}|${outcome}`);
    const histogram = this.durations.get(worker) ?? emptyHistogram();
    PASS_BUCKETS_SECONDS.forEach((bound, index) => {
      if (seconds <= bound) histogram.buckets[index] = (histogram.buckets[index] ?? 0) + 1;
    });
    histogram.sum += seconds;
    histogram.count += 1;
    this.durations.set(worker, histogram);
    for (const result of WORKER_ITEM_RESULTS) {
      const count = items[result] ?? 0;
      if (count > 0) increment(this.items, `${worker}|${result}`, count);
    }
    if (outcome === 'ok') this.lastSuccess.set(worker, Date.now() / 1000);
  }

  notification(event: NotificationEvent): void {
    increment(this.notificationEvents, event);
  }

  readinessSnapshotFailed(stage: SnapshotFailureStage): void {
    increment(this.snapshotFailures, stage);
  }

  dbQuery(): void {
    this.queries += 1;
  }

  backlogFailed(): void {
    this.backlogErrors += 1;
  }

  /** `backlog` null: the database could not be read; the gauges are omitted, not zeroed. */
  render(backlog: readonly BacklogRow[] | null): string {
    const lines: string[] = [
      '# HELP worker_passes_total Background worker passes, by worker and outcome.',
      '# TYPE worker_passes_total counter',
    ];
    for (const worker of WORKERS) {
      for (const outcome of ['ok', 'error']) {
        lines.push(
          `worker_passes_total{worker="${worker}",outcome="${outcome}"} ${this.passes.get(`${worker}|${outcome}`) ?? 0}`,
        );
      }
    }

    lines.push(
      '# HELP worker_pass_duration_seconds Duration of a background worker pass.',
      '# TYPE worker_pass_duration_seconds histogram',
    );
    for (const worker of WORKERS) {
      const histogram = this.durations.get(worker) ?? emptyHistogram();
      PASS_BUCKETS_SECONDS.forEach((bound, index) => {
        lines.push(
          `worker_pass_duration_seconds_bucket{worker="${worker}",le="${bound}"} ${histogram.buckets[index] ?? 0}`,
        );
      });
      lines.push(
        `worker_pass_duration_seconds_bucket{worker="${worker}",le="+Inf"} ${histogram.count}`,
        `worker_pass_duration_seconds_sum{worker="${worker}"} ${histogram.sum}`,
        `worker_pass_duration_seconds_count{worker="${worker}"} ${histogram.count}`,
      );
    }

    lines.push(
      '# HELP worker_items_total Items handled by background worker passes, by worker and result.',
      '# TYPE worker_items_total counter',
    );
    for (const [key, value] of this.items) {
      const [worker, result] = key.split('|');
      lines.push(`worker_items_total{worker="${worker}",result="${result}"} ${value}`);
    }

    lines.push(
      '# HELP worker_last_success_timestamp_seconds Unix time of the last successful pass; absent before the first.',
      '# TYPE worker_last_success_timestamp_seconds gauge',
    );
    for (const [worker, at] of this.lastSuccess) {
      lines.push(`worker_last_success_timestamp_seconds{worker="${worker}"} ${at}`);
    }

    lines.push(
      '# HELP notification_events_total Outbox retries scheduled, retry budgets exhausted and duplicate notifications suppressed.',
      '# TYPE notification_events_total counter',
    );
    for (const event of NOTIFICATION_EVENTS) {
      lines.push(
        `notification_events_total{event="${event}"} ${this.notificationEvents.get(event) ?? 0}`,
      );
    }

    lines.push(
      '# HELP readiness_snapshot_failures_total Readiness snapshots that could not be computed or stored.',
      '# TYPE readiness_snapshot_failures_total counter',
    );
    for (const stage of SNAPSHOT_FAILURE_STAGES) {
      lines.push(
        `readiness_snapshot_failures_total{stage="${stage}"} ${this.snapshotFailures.get(stage) ?? 0}`,
      );
    }

    lines.push(
      '# HELP db_queries_total Database queries sent by this process.',
      '# TYPE db_queries_total counter',
      `db_queries_total ${this.queries}`,
      '# HELP backlog_read_errors_total Scrapes whose queue depth could not be read.',
      '# TYPE backlog_read_errors_total counter',
      `backlog_read_errors_total ${this.backlogErrors}`,
    );

    if (backlog !== null) {
      lines.push(
        '# HELP worker_backlog_items Work waiting for a background worker, by queue (all tenants).',
        '# TYPE worker_backlog_items gauge',
      );
      for (const row of backlog)
        lines.push(`worker_backlog_items{queue="${row.queue}"} ${row.items}`);
      lines.push(
        '# HELP worker_backlog_oldest_seconds Age of the oldest waiting item, by queue (the worker lag).',
        '# TYPE worker_backlog_oldest_seconds gauge',
      );
      for (const row of backlog) {
        lines.push(`worker_backlog_oldest_seconds{queue="${row.queue}"} ${row.oldestSeconds}`);
      }
    }
    return `${lines.join('\n')}\n`;
  }
}

function emptyHistogram(): Histogram {
  return { buckets: PASS_BUCKETS_SECONDS.map(() => 0), sum: 0, count: 0 };
}

function increment<K>(map: Map<K, number>, key: K, by = 1): void {
  map.set(key, (map.get(key) ?? 0) + by);
}

/** Seconds elapsed since a `performance.now()` reading. */
export function secondsSince(started: number): number {
  return (performance.now() - started) / 1000;
}
