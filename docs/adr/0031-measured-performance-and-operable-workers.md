# 0031 — Measured performance budgets and operable background workers

Status: accepted
Date: 2027-07-25
Related: [0026](0026-incremental-projections-snapshot-marks.md),
[0027](0027-historical-snapshots-and-trends.md),
[0029](0029-organization-portfolio-from-history.md)

## Context

Stage 8 moved the analytics reads onto projections (S8-F1), history (S8-F2)
and a portfolio (S8-F4), with three in-process workers behind them
(projections, history, notification outbox). None of it had been measured at
a realistic size, and none of the workers was visible from the outside: a
stuck worker only showed up as stale numbers. The roadmap budgets are p95 ≤
500 ms for heavy project endpoints and p95 ≤ 800 ms for the organization
dashboard. Constraints: no new infrastructure (no Redis, Kafka, Elasticsearch,
APM vendor), no change to `/health`, `/health/ready`, ports or start commands.

## Decision

1. **A separate, deterministic benchmark database.** `npm run perf:seed`
   recreates `<db>_perf` (refuses any database whose name does not end in
   `_perf`), applies the migrations, inserts a fixed-seed dataset (one project
   with 5 000 cases, 1 000 requirements, 500 work items, ~50 000 results; 53
   smaller projects; a second tenant) through the same tables and triggers the
   application uses, and lets the workers derive projections and history.
   `perf:bench` measures p50/p95/p99 (nearest rank), throughput and the
   number of SQL statements per request against a running API. The dataset
   never touches the development or staging seed.
2. **Optimize only what the measurement flags, keep the semantics.** Every
   change kept the existing integration suites (including the projection
   parity suite, which compares projection-on and live answers) green:
   - an in-process LRU cache (`PROJECTIONS_CACHE_MB`, default 64) of decoded
     projection payloads, keyed by the stored row's version and served only
     after the freshness check that S8-F1 already does; payloads are frozen so
     a caller cannot corrupt the cache;
   - plan/cycle progress computed in batches (one scope query and one
     run-case query per list, not per plan) and shared by QA metrics and
     release readiness;
   - set-based SQL instead of per-row correlated subqueries in the legacy
     organization dashboard (coverage) and the QA metrics evolution, with
     `plan_cache_mode = force_custom_plan` and `enable_nestloop = off` scoped
     with `SET LOCAL` to the one evolution query whose row estimate RLS hides.
     No index was added: every slow plan was a query-shape problem, not a
     missing index.
3. **Workers report through the existing `/metrics`.** A global
   `OperationalMetrics` registry adds pass counts, pass duration histograms,
   item counts, last-success timestamps, outbox retry/exhaustion/dedupe
   counters, readiness snapshot failures and a process query counter. Queue
   depth and age come from one `SECURITY DEFINER` function,
   `operational_backlog()`, that returns counts only (no tenant rows) so the
   RLS-bound runtime role can read them; the probe caches them 10 s and
   reports a read failure as a counter, never as zeros. Every label comes from
   a closed set; no tenant, project, user or entity id.
4. **Each worker pass is a correlated unit.** `runWorkerPass()` gives every
   pass a request id (`<worker>-<uuid>`), measures it, logs failures once, and
   `runAsSystem()` keeps that id when the pass works inside a tenant, so logs
   of background work can be followed like a request.
5. **Recovery relies on durable state, and is proven.** Dirty marks, history
   states and outbox rows live in PostgreSQL with leases; a stopped worker
   loses nothing. The backup/restore drill and a worker-restart drill are run
   on the benchmark dataset and their results recorded in
   `docs/performance.md`.

## Consequences

- Budgets are evidence, not intent: `docs/performance.md` holds the before and
  after table, the dataset and how to reproduce it.
- The cache is per process; replicas warm independently, and memory is
  bounded by `PROJECTIONS_CACHE_MB`.
- Planner settings in one query are a hint that a future PostgreSQL version
  may not need; they are local to the transaction and documented in place.
- QA metrics was above its budget under concurrency until the `qa_metrics`
  projection (addendum below).
- Operators get alertable series for every background worker without
  installing anything new.

## Addendum: the `qa_metrics` projection

The first S8-F6 measurement left QA metrics at p95 ~0.63–0.74 s. Profiling
showed two branches of similar cost: the flaky evolution (every in-window
result read and re-classified per request) and the cycle progress (every run
case of the listed cycles). Both are recomputed from data that changes only
on writes, so they became one more S8-F1 projection kind instead of more SQL
tuning:

- **Kind `qa_metrics`, scope `project`** (migration
  `20270725100000_qa_metrics_projection` widens the `projections_kind`
  check). One payload per project answers every period, bucket and filter:
  - `flaky`: for every case, the instants where its detected status changes
    between counted statuses (flaky/suspect/failing/other), computed with the
    shared `analyzeFlakiness()` over the same newest `window` samples the
    live path reads, one evaluation per distinct `executedAt`;
  - `plans` / `cycles`: the progress summary of every unarchived plan and
    cycle, from the same batched services the live path calls;
  - `rules`: the flaky rules it was built with.
- **Read:** the request still selects its plans/cycles live (filters apply
  there) and takes their summaries from the payload; the evolution replays
  the transitions up to each bucket end. Linear in transitions plus buckets.
- **Fallback:** projections disabled, projection absent or stale (S8-F1
  rebuilds it), rules differing from the stored ones, or a plan/cycle missing
  from the payload: that part is computed live, as before.
- **Invalidation:** no new trigger. Results, run cases, runs, test cases,
  plans, cycles, their runs and scope items, and quality settings already
  mark the project dirty; the existing worker rebuilds the row under the
  organization's RLS context.
- **Parity:** the live evolution remains the reference. Unit tests compare
  replayed and live evolutions on generated histories (ties, iterations,
  versions, three rule sets, seven windows, three buckets); integration tests
  compare projection-on and projection-off responses for every filter, after
  new and modified results, rule changes, worker passes and across tenants.

QA metrics moved to p95 ~25–42 ms on the same dataset and benchmark.
