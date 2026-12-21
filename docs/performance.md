# Performance

How the platform was measured at realistic size (S8-F6), what the numbers
are, and how to reproduce them. Decisions: [ADR 0031](adr/0031-measured-performance-and-operable-workers.md).
Tutorial: [course chapter 86](backend-course/86-performance-and-operations.md).

## Budgets

| Group                                                          | p95 budget |
| -------------------------------------------------------------- | ---------- |
| Heavy project endpoints (QA metrics, gaps, risk, readiness, …) | ≤ 500 ms   |
| Lists and details                                              | ≤ 500 ms   |
| Organization analytics / dashboard                             | ≤ 800 ms   |

## Dataset

A separate database, never the development or staging seed:

```bash
# owner URL of your local stack; the database name gets the _perf suffix
npm run perf:seed -w @qa-flow-hub/api     # drop + create qa_flow_hub_perf, migrate, insert, ANALYZE
npm run perf:clean -w @qa-flow-hub/api    # drop it
```

`perf-env.ts` refuses any database whose name does not end in `_perf`. The
data is deterministic (`mulberry32`, seed `20261214`) and written through the
real tables and triggers. Projections, history points and gap events are not
inserted: start the API against the database and its workers derive them.

| Entity              | Total  | Project `PERF` |
| ------------------- | ------ | -------------- |
| Organizations       | 2      | —              |
| Projects            | 54     | —              |
| Test cases          | 10 300 | 5 000          |
| Test results        | 63 348 | ~50 000        |
| Test run cases      | 60 600 | —              |
| Requirements        | 2 590  | 1 000          |
| Work items          | 1 030  | 500            |
| Defects             | 665    | —              |
| Releases            | 61     | —              |
| Test plans / cycles | 63/126 | 10 / 20        |
| Risk assessments    | 533    | —              |

After the workers ran: 217 projections, 89 quality points, 2 697 coverage gap
events, 55 readiness snapshots. One organization holds 51 projects (the
portfolio and organization reads), the other 3 (tenant isolation).

## Running the benchmark

```bash
# API built and started against qa_flow_hub_perf on a spare port, e.g. 3100,
# with METRICS_ENABLED=true and NOTIFICATIONS_WORKER_ENABLED=false
BENCH_API_URL=http://localhost:3100/api/v1 \
BENCH_METRICS_URL=http://localhost:3100/metrics BENCH_METRICS_TOKEN=... \
BENCH_ITERATIONS=40 BENCH_WARMUP=3 BENCH_CONCURRENCY=4 \
BENCH_OUTPUT=var/perf/result.json \
  npm run perf:bench -w @qa-flow-hub/api
```

`BENCH_ONLY` / `BENCH_SKIP` take comma-separated name fragments. Percentiles
use the nearest-rank method; throughput is requests per second of the timed
loop; "queries" is the `db_queries_total` delta around one request — the
counter is per process, so it is an upper bound while workers run.

Environment of the recorded run: one laptop-class Linux VM, PostgreSQL 16 in
Docker, Node 24, one API process with projections enabled
(`PROJECTIONS_WORKER_INTERVAL_MS=2000`, history every 5 s), cache 64 MB.

## Results

Concurrency 4, 40 timed requests per endpoint after 3 warm-up requests.
"Before" is the first measurement of S8-F6 (30 requests, same concurrency),
before any optimization.

| Endpoint                                |                            Dataset | Before p95 |    p50 |    p95 |    p99 | Target | Result |
| --------------------------------------- | ---------------------------------: | ---------: | -----: | -----: | -----: | -----: | ------ |
| QA metrics (`qa_metrics` projection)    |            `PERF`, ~50 000 results |   HTTP 500 |  26 ms |  42 ms |  71 ms | 500 ms | PASS   |
| Coverage gaps                           |                   `PERF`, 482 gaps |      97 ms |  11 ms |  13 ms |  18 ms | 500 ms | PASS   |
| Coverage gap trend                      |                    `PERF`, 30 days |      92 ms |  14 ms |  20 ms |  26 ms | 500 ms | PASS   |
| Quality trend                           |                    `PERF`, 30 days |      41 ms |  10 ms |  17 ms |  21 ms | 500 ms | PASS   |
| Risk ranking                            |                `PERF`, 6 500 items |    1119 ms |  12 ms |  14 ms |  20 ms | 500 ms | PASS   |
| Risk summary                            |                             `PERF` |    1180 ms |   9 ms |  14 ms |  15 ms | 500 ms | PASS   |
| Flaky tests                             |                `PERF`, 5 000 cases |     158 ms |   9 ms |  12 ms |  23 ms | 500 ms | PASS   |
| Release readiness                       | `PERF` release, 10 plans/20 cycles |    1759 ms | 331 ms | 439 ms | 461 ms | 500 ms | PASS   |
| Project dashboard                       |                             `PERF` |     180 ms |  29 ms |  46 ms |  58 ms | 500 ms | PASS   |
| Test cases list                         |                `PERF`, 5 000 cases |      20 ms |  16 ms |  23 ms |  28 ms | 500 ms | PASS   |
| Test case detail                        |                           one case |       8 ms |   7 ms |  13 ms |  17 ms | 500 ms | PASS   |
| Test runs list                          |                    `PERF`, 25 runs |      31 ms |  28 ms |  37 ms |  39 ms | 500 ms | PASS   |
| Test run detail                         |                            one run |      13 ms |   6 ms |   9 ms |  14 ms | 500 ms | PASS   |
| Test run cases                          |               run with 2 000 cases |      12 ms |  10 ms |  17 ms |  21 ms | 500 ms | PASS   |
| Notifications                           |                       owner ledger |      65 ms |  63 ms |  74 ms |  82 ms | 500 ms | PASS   |
| Organization analytics (owner)          |                        51 projects |      61 ms |  50 ms |  73 ms |  80 ms | 800 ms | PASS   |
| Organization analytics (partial access) |         tester, subset of projects |      66 ms |  42 ms |  56 ms |  66 ms | 800 ms | PASS   |
| Organization analytics CSV              |                        51 projects |      62 ms |  53 ms |  73 ms |  81 ms | 800 ms | PASS   |
| Organization dashboard (legacy)         |                        51 projects |    2763 ms | 169 ms | 292 ms | 450 ms | 800 ms | PASS   |

Variance between runs is real on this machine. Two further runs of the two
heaviest endpoints (60 timed requests each):

| Endpoint          | Concurrency |    p50 |    p95 |    p99 |
| ----------------- | ----------: | -----: | -----: | -----: |
| QA metrics        |           1 | 503 ms | 665 ms | 730 ms |
| QA metrics        |           4 | 444 ms | 628 ms | 790 ms |
| Release readiness |           1 | 297 ms | 456 ms | 739 ms |
| Release readiness |           4 | 297 ms | 366 ms | 423 ms |

A full run at concurrency 1 gave readiness p95 711 ms once, so readiness sits
close to its budget. The QA metrics rows above are from before its projection;
the next section has the before/after.

### QA metrics: from live evolution to the `qa_metrics` projection

The first S8-F6 measurement left QA metrics at p95 744 ms (628–665 ms in
repeat runs). Profiling one request at concurrency 1 split the time into two
parallel branches of similar size:

| Phase (one request, `PERF`)                                    | Time        |
| -------------------------------------------------------------- | ----------- |
| Evolution SQL (every in-window result + flaky window before)   | ~300–450 ms |
| Evolution in JS (group by case, `analyzeFlakiness` per bucket) | ~70–180 ms  |
| Cycle progress (all run cases of 20 cycles)                    | ~270–440 ms |
| Plan progress, plan/cycle refs, flaky counts                   | < 100 ms    |

Projecting only the evolution would have left the cycle branch near the
budget, so the projection stores both (ADR 0031, addendum): per-case flaky
status transitions and the progress summary of every unarchived plan and
cycle. A request replays the transitions over its buckets and picks the
summaries of its (filtered) plans and cycles.

Same dataset, same benchmark, before → after:

| Run                                     | Before p50 / p95 / p99 | After p50 / p95 / p99 | Queries (before → after) |
| --------------------------------------- | ---------------------- | --------------------- | ------------------------ |
| Full benchmark, concurrency 4, 40 req.  | 593 / 744 / 1038 ms    | 26 / 42 / 71 ms       | 58 → 37                  |
| QA metrics only, concurrency 4, 40 req. | —                      | 21 / 25 / 27 ms       | 37                       |
| QA metrics only, concurrency 1, 60 req. | 503 / 665 / 730 ms     | 25 / 41 / 64 ms       |                          |
| QA metrics only, concurrency 4, 60 req. | 444 / 628 / 790 ms     | 25 / 31 / 37 ms       |                          |

Every other endpoint of the full run stayed within its budget (readiness p95
443 ms, legacy organization dashboard p95 326 ms). Building the projection of
`PERF` takes ~0.9 s and stores ~113 KiB; the worker pays it after a write, or
the first request if it reads a stale projection before the worker does.

Parity on the benchmark data: a second API process with
`PROJECTIONS_ENABLED=false` answered 48 QA metrics requests (`PERF` and three
small projects; 7/30/90/365-day and past windows, day/week/month buckets,
plan, cycle, release and environment filters) byte-for-byte like the
projected process, timestamps aside.

## What changed, endpoint by endpoint

| Endpoint                                           | Finding                                                                                                                                                                                                    | Change                                                                                                                                                                                                                                                                                                                                                                         |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| QA metrics                                         | 500: each plan/cycle progress opened its own transaction in parallel and exhausted the pool. Sequential: 19 s. Then 0.7 s: the evolution and cycle progress re-read every result and run case per request. | Batched progress (one scope query, one aggregate run-case query per list), aggregates and progress in two transactions; evolution query with `force_custom_plan`, `enable_nestloop = off`, rows as one `json_agg`, limited to the flaky window before the period. Then the `qa_metrics` projection: stored flaky transitions and plan/cycle progress summaries, live fallback. |
| Release readiness                                  | Same per-plan/per-cycle progress queries.                                                                                                                                                                  | Reuses the batched progress summaries.                                                                                                                                                                                                                                                                                                                                         |
| Risk ranking / summary, coverage gaps, flaky       | Fresh projections, but the JSON payload was parsed and validated on every request.                                                                                                                         | In-process LRU of decoded payloads (`PROJECTIONS_CACHE_MB`), served only after the freshness check; payloads frozen.                                                                                                                                                                                                                                                           |
| Organization dashboard (legacy), project dashboard | "First link per requirement" as a correlated subquery evaluated twice per requirement (1.7 s alone).                                                                                                       | One join + `GROUP BY`; "covered" as an uncorrelated `(id, projectId) IN (…)`.                                                                                                                                                                                                                                                                                                  |
| Flaky tests                                        | 500 once the cache froze payloads: the list sorted the cached array.                                                                                                                                       | Copy before sorting; the parity suite now reads each endpoint a third time, from the cache.                                                                                                                                                                                                                                                                                    |

No index was added: every slow plan was a query-shape problem, and the
existing indexes on `(organizationId, projectId, …)`, `traceability_links`
and the run tables were used once the query shape allowed it.

## Limits and pagination

Collections that can grow with the dataset are paginated with
`pageSize` ≤ 100 (`MAX_PAGE_SIZE`), a stable order (sort key plus id) and
filters on indexed columns. Checked against the dataset: test cases, test
runs, run cases, requirements, work items, defects, releases, flaky tests,
risk, coverage gaps, notifications, test plans and projects all answer
`pageSize=1000` with 400. Aggregates (dashboards, trends) return grouped
numbers with fixed caps (portfolio: 100 releases, 20 000 points, 5 000
snapshots; trends ≤ 366 days). Release readiness is the one response that
grows with scope (~700 KiB for 10 plans and 20 cycles; debt 81).

## Backup and restore

On the benchmark database (`scripts/db-backup.sh`, then
`scripts/restore-drill.sh` with `KEEP_DRILL_DB=1` to inspect the copy):

| Step                                                  | Result                                                                                                                  |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Backup (`pg_dump -Fc`, checksum, `pg_restore --list`) | 17 MB, 4 s                                                                                                              |
| Restore into `qa_flow_hub_perf_restore_drill`         | 6 s (drill total 8 s)                                                                                                   |
| Migrations                                            | 49 applied, 49 in the repository                                                                                        |
| Row Level Security                                    | 81 tables, policies identical to the source                                                                             |
| Runtime role                                          | `qaflow_app` has its grants                                                                                             |
| Tenants                                               | projects / test cases / results per organization identical (51/10 000/62 721 and 3/300/627)                             |
| Isolation after restore                               | `qaflow_app` sees 0 test cases without a tenant, and only its organization's 10 000 with `app.current_organization` set |

The scratch database was dropped afterwards. Runbook: [`deployment.md`](deployment.md#backup-restore-and-disaster-recovery).

## Worker recovery

- **Projections and history:** with the API stopped, one requirement was
  updated in each of the 54 projects. `operational_backlog()` reported 54
  dirty marks that stayed put (nothing lost while no worker ran). After the
  restart the workers drained them in ~34 s: 173 projections refreshed, 54
  history refreshes, 54 marks pruned, 0 failed passes
  (`worker_items_total`, `worker_passes_total`).
- **Outbox:** a row left leased by a crash is reclaimed only once its lease
  expires, and is visible as `notifications_pending` meanwhile; transient
  failures are retried with backoff and counted (`retry_scheduled`,
  `retries_exhausted`); the unique `dedupeKey` turns a repeated alert into
  `deduplicated` (integration suite `notification-outbox`, `quality-alerts`).

## Health and readiness

Unchanged. `/health/ready` checks the database, migrations, storage and the
runtime role — the dependencies traffic needs. Workers are not part of it: a
stopped worker leaves durable backlog and shows up in
`worker_last_success_timestamp_seconds` and `worker_backlog_*`, not as an
instance taken out of the load balancer.
