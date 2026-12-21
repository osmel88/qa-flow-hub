# 86 — Performance and operations: measure first, then make the invisible visible

> Stage 8, phase 6. Code: `apps/api/scripts/perf/*`,
> `apps/api/src/modules/projections/projection-cache.ts`,
> `apps/api/src/modules/test-plans/run-case-rows.ts`,
> `apps/api/src/modules/dashboard/{qa-metrics,analytics}.repository.ts`,
> `apps/api/src/observability/{operational-metrics,backlog.probe,worker-pass}.ts`,
> migration `20270718100000_operational_metrics`. ADR 0031. Results in
> [`docs/performance.md`](../performance.md).

## 1. The problem

Until now every performance claim in this course was an argument ("one query
per list, so it scales"). Arguments are useful for design and useless as
evidence. This chapter is about turning them into numbers, fixing what the
numbers expose, and making the background workers observable — because a
worker that silently stops is worse than a slow endpoint: everything looks
fine and is quietly wrong.

## 2. A benchmark dataset you can trust

Three rules shaped `scripts/perf/seed.ts`:

1. **It can never hit a real database.** `perf-env.ts` derives the URL from
   `DATABASE_MIGRATION_URL` and refuses to continue unless the database name
   ends in `_perf`. The seed drops and recreates it — a destructive script
   needs a guard that does not depend on the operator reading carefully.
2. **It writes through the real schema.** Rows go through the same tables,
   constraints and triggers as the application. That is how the seed found two
   bugs of its own: the `test_cases_version_recorded` trigger already writes
   version 1 (so the seed must not), and `risk_assessments` only accepts
   impact/probability 1–4. A seed that bypassed triggers would have measured a
   database the application never produces.
3. **Derived data is derived.** Projections, history points and gap events
   are not inserted: the API's own workers compute them after start-up. The
   benchmark therefore measures the read path as it is in production —
   projection rows written by the worker, not hand-made rows of the "right
   shape".

Determinism comes from a seeded PRNG (`mulberry32`, seed `20261214`): two runs
produce the same rows, so two measurements differ only by the code under test.
`ANALYZE` runs at the end so the planner sees realistic statistics.

## 3. Measuring: percentiles, not averages

`scripts/perf/bench.ts` logs in as two users (an owner and a tester with
access to some projects), discovers ids from the API, warms up, then runs N
requests per endpoint with a fixed concurrency and reports:

- **p50/p95/p99 with the nearest-rank method.** An average hides the slow
  tail users feel; p95 is what budgets are written against.
- **Throughput** (requests per second during the timed loop).
- **Queries per request,** from the `db_queries_total` counter read before and
  after one isolated request. The counter is per process, so background
  workers running at the same moment inflate it: read it as an upper bound.

Run the benchmark twice — at concurrency 4 and 1. Concurrency 1 tells you the
cost of one request; concurrency 4 tells you how it competes for the
connection pool and CPU. Both are in `docs/performance.md`.

## 4. What the first measurement found

The first run had four failures and one crash. Each taught something general.

### 4.1 A 500 that was a pool exhaustion

QA metrics returned 500: `Unable to start a transaction in the given time`.
It computed the progress of each plan and cycle in parallel, and each progress
opened its own transaction. With 10 plans and 20 cycles that is 30 concurrent
transactions on a pool of ~10 connections. The lesson: `Promise.all` over
something that opens a transaction is a resource leak in disguise. The fix is
not to make it sequential (that took 19 s) but to make it **batched**:
`progressSummaries()` loads the scope of every plan with one SQL `UNION ALL`
(direct cases plus suite cases), and every run case of every relevant run with
one aggregate query (`liveRunCaseRows()`). Grouping by case then happens in
memory in linear time. Release readiness reuses the same functions.

### 4.2 Decoding is not free

Risk ranking read a fresh projection and still took a second: the projection
payload is a large JSON document, and parsing plus validating it on every
request dominated. `ProjectionCache` keeps decoded payloads in an LRU bounded
by bytes (`PROJECTIONS_CACHE_MB`). Two details matter:

- the cache key includes the stored row's `computedAt` and database snapshot,
  and the cache is consulted only **after** the S8-F1 freshness check, so a
  cache hit can never serve something the database would not;
- payloads are deep-frozen. A cache shared between requests turns any
  in-place mutation into cross-request corruption; freezing turns it into an
  immediate `TypeError`. That is exactly how the benchmark found one: the
  flaky list sorted the cached array in place. The fix copies before sorting,
  and the projection parity suite now reads every endpoint a third time,
  from the cache.

### 4.3 Correlated subqueries under RLS

The legacy organization dashboard took 2.8 s at p95. `log_min_duration_statement`
pointed at one statement: "first link date per requirement", written as a
correlated subquery evaluated twice per requirement. Rewritten as one join and
`GROUP BY`, and the "is covered" predicate as an uncorrelated
`(id, projectId) IN (SELECT …)` that PostgreSQL hashes once, the endpoint fell
to ~250 ms. Correlated subqueries are not wrong, but under Row Level Security
every probe also evaluates the policy, and the planner's row estimates are
worse (the tenant predicate hides the selectivity).

### 4.4 When the planner guesses wrong

The QA metrics evolution reads every in-window result of the project (~50 000
rows) with a window function. Two planner behaviors cost more than the query
itself:

- After five executions a prepared statement may switch to a **generic plan**.
  Here the generic plan estimated 6 rows instead of 50 000 and sorted on disk.
  `SET LOCAL plan_cache_mode = force_custom_plan` plans each execution for its
  actual parameters.
- The RLS predicate made the estimate ~1 000 rows, so the planner chose
  50 000 nested-loop index lookups. `SET LOCAL enable_nestloop = off` lets it
  use hash joins.

Both are `SET LOCAL`: they die with the transaction and touch nothing else.
They are hints, documented next to the query, not global configuration. And
the rows leave PostgreSQL as one `json_agg` document, because decoding 50 000
rows through the driver cost more than running the query.

### 4.5 When tuning is not enough: project it

After 4.4 QA metrics still took ~0.6–0.7 s at p95. The profile of one request
had two halves running in parallel, both ~300–450 ms: the evolution (read
~50 000 results, then classify each case at every bucket end in JS) and the
cycle progress (read every run case of 20 cycles). No hint makes "read
everything on every request" cheap; the answer is to stop doing it per request.

The S8-F1 machinery already had everything a new projection needs: a table,
dirty marks written by triggers on every input table, a worker with leases,
freshness checks and a live fallback. The design questions were only:

1. **What is the scope key?** A payload per (period, bucket, filters) would
   rarely be reused. Instead the payload is filter-independent and the
   request does the cheap part:
   - for the evolution, store each case's _status transitions_ (instant, old
     status, new status). The count at any bucket end is the sum of the
     transitions before it, so one replay serves every period and bucket;
   - for plan/cycle progress, store the summary of every unarchived plan and
     cycle; the request keeps selecting which ones it shows (period, plan,
     cycle, release, environment filters) and picks them from the payload.
2. **How do we avoid a second implementation of the rules?** The builder calls
   the same `analyzeFlakiness()` on the same newest `window` samples the live
   path uses, after each distinct `executedAt` (results of the same instant
   enter together, as they do at a bucket end). The live function stays and
   the unit test replays generated histories against it.
3. **What makes it stale?** Results, runs, run cases, test cases, plans,
   cycles and quality settings already had dirty triggers. The stored payload
   also records the flaky rules it used: if they differ from the rules in
   force, the request computes the evolution live.

Result: p95 744 ms → 42 ms in the full benchmark, ~1 s of rebuild work moved to
the worker. Read `qa-metrics-evolution.ts` side by side with the live
`evolution()` in the same file.

### 4.6 What did not need fixing

Lists (test cases, runs, run cases, requirements, defects, notifications…)
were already paginated with a maximum page size of 100 and stable ordering;
asking for 1 000 rows answers 400. No index was missing: every slow plan was
a query-shape problem. Not adding indexes "just in case" keeps writes cheap.

## 5. Making workers visible

A worker has four questions an operator must answer without reading code:
_is it running, is it succeeding, how long does it take, is work piling up?_

- `runWorkerPass()` wraps every pass of the three workers: it measures the
  duration, records `worker_passes_total{worker,outcome}` and the histogram,
  adds the pass's item counts (`claimed`, `refreshed`, `failed`, …) and stamps
  `worker_last_success_timestamp_seconds`. Failures are logged once, with the
  duration, and never thrown into the timer.
- **Backlog** cannot be read by the runtime role directly: dirty marks and
  outbox rows are under RLS, and a worker-side count would only see one
  tenant. `operational_backlog()` is a `SECURITY DEFINER` function with a
  fixed `search_path` that returns only counts and ages per queue. It is the
  same pattern as `claim_notification_deliveries()` (chapter on the outbox):
  a narrow, audited hole in RLS instead of a privileged connection.
- A read failure increments `backlog_read_errors_total` and omits the gauges.
  Emitting `0` on failure would say "no backlog" exactly when you cannot know.
- Labels come from closed sets (`worker`, `outcome`, `result`, `queue`,
  `event`, `stage`). A label with a project or user id would create a series
  per entity — unbounded memory in Prometheus, and tenant data in a system
  that has no tenant isolation.

**Correlation:** a request already had a `requestId` in `AsyncLocalStorage`.
A worker pass now gets its own (`history-<uuid>`), and `runAsSystem()` keeps
it when the pass does tenant work, so every line of one pass shares an id.

## 6. Recovery is a property of the data, not of the process

Workers keep no state in memory that matters. Dirty marks, history states
and outbox rows are rows; claims are leases with an expiry. Stopping the API
and restarting it is therefore safe by construction — and the drill in
`docs/performance.md` shows it: 54 projects marked dirty while the API was
down were all refreshed about half a minute after it came back, with no
errors. The outbox side is covered by the integration suite (a row left
leased by a crash is reclaimed once its lease expires; retries and exhaustion
are now also counted).

## 7. Backups you have restored

`scripts/db-backup.sh` and `scripts/restore-drill.sh` existed; S8-F6 ran them
on the benchmark database and recorded the numbers: a 17 MB dump, a 6 s
restore, every migration and every RLS policy identical, per-tenant row counts
identical, and the runtime role still blind without a tenant. An untested
backup is a hope.

## 8. Exercises

1. Run `perf:seed`, start the API against it, run `perf:bench` with
   `BENCH_ONLY=QA` and read the evolution query with `EXPLAIN (ANALYZE,
BUFFERS)` as `qaflow_app`, with and without the two `SET LOCAL` lines.
2. Change one result's `executedAt` in `psql` on the benchmark database and
   watch the `qa_metrics` projection go stale and the worker rebuild it
   (`GET /projects/:id/projections/status`). Why does the payload not depend
   on the requested period?
3. Stop the API, update a requirement in ten projects with `psql`, start the
   API and watch `worker_backlog_items{queue="projection_dirty_marks"}` drain.
