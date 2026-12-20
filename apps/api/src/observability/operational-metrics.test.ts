import { describe, expect, it } from 'vitest';
import { OperationalMetrics } from './operational-metrics';

describe('OperationalMetrics', () => {
  it('reports every worker, even before its first pass', () => {
    const text = new OperationalMetrics().render(null);
    for (const worker of ['projections', 'history', 'notifications']) {
      expect(text).toContain(`worker_passes_total{worker="${worker}",outcome="ok"} 0`);
      expect(text).toContain(`worker_pass_duration_seconds_count{worker="${worker}"} 0`);
    }
    expect(text).not.toContain('worker_last_success_timestamp_seconds{');
    expect(text).not.toContain('worker_backlog_items');
  });

  it('counts passes, durations and items by worker', () => {
    const metrics = new OperationalMetrics();
    metrics.workerPass('projections', 'ok', 0.2, { claimed: 3, refreshed: 2, failed: 1 });
    metrics.workerPass('projections', 'ok', 0.03, { claimed: 0 });
    metrics.workerPass('projections', 'error', 4);
    const text = metrics.render(null);
    expect(text).toContain('worker_passes_total{worker="projections",outcome="ok"} 2');
    expect(text).toContain('worker_passes_total{worker="projections",outcome="error"} 1');
    expect(text).toContain('worker_pass_duration_seconds_bucket{worker="projections",le="0.05"} 1');
    expect(text).toContain('worker_pass_duration_seconds_bucket{worker="projections",le="0.25"} 2');
    expect(text).toContain('worker_pass_duration_seconds_bucket{worker="projections",le="+Inf"} 3');
    expect(text).toContain('worker_items_total{worker="projections",result="claimed"} 3');
    expect(text).toContain('worker_items_total{worker="projections",result="failed"} 1');
    expect(text).toMatch(/worker_last_success_timestamp_seconds\{worker="projections"\} \d+/);
  });

  it('counts outbox events, snapshot failures and queries', () => {
    const metrics = new OperationalMetrics();
    metrics.notification('retry_scheduled');
    metrics.notification('retry_scheduled');
    metrics.notification('deduplicated');
    metrics.readinessSnapshotFailed('store');
    metrics.dbQuery();
    metrics.backlogFailed();
    const text = metrics.render(null);
    expect(text).toContain('notification_events_total{event="retry_scheduled"} 2');
    expect(text).toContain('notification_events_total{event="retries_exhausted"} 0');
    expect(text).toContain('notification_events_total{event="deduplicated"} 1');
    expect(text).toContain('readiness_snapshot_failures_total{stage="store"} 1');
    expect(text).toContain('readiness_snapshot_failures_total{stage="compute"} 0');
    expect(text).toContain('db_queries_total 1');
    expect(text).toContain('backlog_read_errors_total 1');
  });

  it('renders the queue gauges when the backlog was read', () => {
    const text = new OperationalMetrics().render([
      { queue: 'projection_dirty_marks', items: 4, oldestSeconds: 12.5 },
    ]);
    expect(text).toContain('worker_backlog_items{queue="projection_dirty_marks"} 4');
    expect(text).toContain('worker_backlog_oldest_seconds{queue="projection_dirty_marks"} 12.5');
  });

  it('never labels a series with a tenant, project or user id', () => {
    const metrics = new OperationalMetrics();
    metrics.workerPass('history', 'ok', 1, { claimed: 1 });
    const labels = [...metrics.render(null).matchAll(/\{([^}]*)\}/g)].flatMap((match) =>
      (match[1] ?? '').split(',').map((pair) => pair.split('=')[0]),
    );
    expect(new Set(labels)).toEqual(
      new Set(['worker', 'outcome', 'le', 'result', 'event', 'stage']),
    );
  });
});
