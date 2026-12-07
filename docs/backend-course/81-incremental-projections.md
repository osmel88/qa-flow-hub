# 81 — Incremental projections (S8-F1)

Until S8-F1, coverage gaps, risk and flaky status were recomputed from every
input on every read. This chapter explains how they are now stored without
ever answering differently from the live computation. Keep
[ADR 0026](../adr/0026-incremental-projections-snapshot-marks.md) and
`docs/stage-8-roadmap.md` § S8-F1 open alongside.

## 1. The problem: a cache that is never wrong

A cache answers fast. A wrong cache answers fast and wrongly, which is
worse than slow for a release decision. So the goal is not "cache for N
minutes" but "store the result and know, exactly, when it can no longer be
trusted". Three things can change a result:

1. **A write** to any input (a result, a link, a version, a setting…).
2. **Time alone**: "executed in the last 30 days" changes at midnight of the
   31st day with no write at all.
3. **Something we forgot to watch** (a new input table added later).

Each one has its own mechanism.

## 2. Writes: a mark per transaction, from a trigger

The obvious design is "every service marks the project dirty when it writes".
About forty tables feed the three results, through dozens of services and
bulk paths (imports, ingestion, clones). One forgotten call is a silent wrong
answer. So the marks come from the database:

```sql
CREATE TRIGGER projection_mark_dirty AFTER INSERT OR UPDATE OR DELETE ON "test_results"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('testRunId', 'test_runs');
```

The arguments tell the generic function how to find the project from the
changed row (here through `test_runs.projectId`). It inserts
`(projectId, pg_current_xact_id())` with `ON CONFLICT DO NOTHING`, so a bulk
import of 5,000 results writes **one** mark. Because the trigger runs inside
the writing transaction, a rollback removes the mark too — the mark is exactly
as atomic as the write. Read `migration.sql` of
`20270620100000_incremental_projections` for the full list of watched tables.

Note what a mark does _not_ contain: the kind or the entity. Risk depends on
defects and recent changes, gaps depend on risk, flaky depends on results;
nearly every input feeds every kind. Per-entity tracking would be more code
for almost no saved work and one more place to be wrong.

## 3. "Has this projection seen that write?" — snapshots

A timestamp comparison (`markedAt > computedAt`) looks right and is not: a
transaction can start before the computation, write, and commit after it. Its
`markedAt` is older than `computedAt`, yet the computation never saw it.

PostgreSQL already answers "was this transaction visible to me?" — that is
what MVCC snapshots are. Before reading any input, the rebuild stores
`pg_current_snapshot()`. Later:

```sql
NOT EXISTS (
  SELECT 1 FROM projection_dirty_marks m
  WHERE m."projectId" = p."projectId"
    AND NOT pg_visible_in_snapshot(m."xid", p."snapshot"::pg_snapshot))
```

A mark whose transaction was in progress or not yet started when the
snapshot was taken is "not visible", so the projection is stale. There is no
race: the snapshot is taken first, so anything the computation might have
missed is by definition invisible to it. (`ProjectionsService.rebuild()` and
its comment.)

## 4. Time: `validUntil`

Each builder returns, beside its value, the first instant time alone can
change it. `windowBoundary()` computes it: for every instant counted "within
the last N days", `instant + N days` is when it stops counting; the earliest
one wins.

- Coverage gaps: the latest result per case and `recentExecutionDays`, plus
  the risk's own limit (gaps embed risk).
- Risk: defect creation dates (`defectHistoryDays`) and content changes
  (`recentChangeDays`).
- Flaky: none — its window is the last 20 executions, not days.

Gap **acceptances** also expire, so they are never stored: the projection
holds the gaps without acceptances and `CoverageGapsService.compute()`
applies acceptances and every output filter on each read. The stored row
depends only on the evidence scope (`releaseId`, `testPlanId`, `testCycleId`,
`environmentId`), which keeps the number of rows small.

## 5. What we forgot: the freshness budget

`PROJECTIONS_FRESHNESS_MS` (default one hour) is the safety net. No row
older than it is ever served, even when no mark says it is stale.
`isServable()` is the whole decision:

```ts
if (!state.clean) return false;
if (state.validUntil !== null && now >= state.validUntil) return false;
return now - state.computedAt <= freshnessMs;
```

## 6. One table, one generic service, zero business rules

```text
projections (organizationId, projectId, kind, scopeKey,
             payload JSONB, snapshot, computedAt, validUntil, durationMs,
             readAt, leaseUntil, lastError, lastErrorAt)
```

The payload is exactly what the module's live function returns, after a JSON
round trip (`jsonRoundTrip()`), which is also what the live path returns when
projections are on. Each module registers its builder at start-up:

```ts
this.projections.register('flaky', async (projectId, scopeKey) => ({
  value: await this.liveViews(projectId, filtersOf(scopeKey)['source'] ?? 'all'),
  validUntil: null,
}));
```

`ProjectionsService.read()` either serves the stored payload or calls the
builder and stores its output. Since the builder _is_ the S7 code path, parity
holds by construction, and the integration suite checks it response by
response (`test/projections.int-spec.ts`).

Consumers:

| Reader                                    | Projection used                                  |
| ----------------------------------------- | ------------------------------------------------ |
| `GET …/coverage-gaps`                     | `coverage_gaps` per evidence scope               |
| Release readiness                         | `coverage_gaps` (release scope), `risk`, `flaky` |
| Risk list, summary, plan/cycle            | `risk` (whole project)                           |
| Flaky list (no suite/text filter), counts | `flaky` per source                               |
| QA metrics flaky KPIs                     | `flaky` (through `FlakyService.views()`)         |

Flaky lists filtered by suite or free text are still computed live: those
filters narrow the database query itself.

## 7. The worker: refresh what people read

Read-through alone would make the first read after every write slow. The
`ProjectionsWorker` (the outbox worker pattern from chapter 47) runs
`ProjectionsService.drain()` every `PROJECTIONS_WORKER_INTERVAL_MS`:

1. `prune_projections()` drops rows nobody read for seven days and the marks
   every remaining row has already seen.
2. `claim_projection_refreshes()` leases up to `PROJECTIONS_BATCH` stale rows
   read in the last week, with `FOR UPDATE SKIP LOCKED` and a 120 s lease:
   two replicas never claim the same row.
3. Each row is rebuilt inside its own organization
   (`TenantContextService.runForOrganization`), so RLS applies.

Both functions are `SECURITY DEFINER` because they span tenants, and return
only keys — the same rule as `claim_notification_deliveries`.

### Recovery

- A crash mid-rebuild leaves the lease; it expires and the row is claimed
  again.
- A failing builder (a scoped release was deleted) records `lastError` on the
  row; it is retried after the lease and dropped once nobody reads it.
- Storing never fails a read: a broken projection table logs a warning and
  the live answer is returned.

### Why prune needs a guard

Deleting marks is safe only if no future store can be based on a snapshot
taken before them. Prune runs under the per-project advisory lock that
`store()` also takes, and records `projection_states.prunedAt`; `store()`
refuses a computation that started before the last prune. The answer is
still returned to its reader, only not stored.

## 8. Off by default

With `PROJECTIONS_ENABLED=false` every read takes the live path, nothing is
stored, and the worker only prunes marks (with no projection, all of them).
Turning it on needs no migration or backfill: the first read of each scope
computes and stores it.

## 9. Also in this phase: QA metrics environment

QA metrics matched runs to an environment by comparing the free-text
`test_runs.environment` with the environment name. It now uses
`test_runs.environmentId` (or a cycle in that environment), like coverage
gaps. Legacy runs whose text never matched exactly one environment are not
attributed (debt 75).

## 10. Exercises

1. Add a hypothetical input table to risk. Which line of which migration must
   you write so its writes invalidate risk? What happens if you forget?
2. Why is `snapshot()` called before the builder and not after? Construct the
   interleaving that would serve a stale result otherwise.
3. Compute `validUntil` by hand for a project whose last result is 29 days
   old with `recentExecutionDays = 30`.
4. Two replicas run `drain()` at the same instant. Follow
   `claim_projection_refreshes` and explain why each row is rebuilt once.
