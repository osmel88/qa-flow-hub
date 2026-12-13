# 82 — Historical snapshots and trends

S8-F2 gives the platform a memory. Until now every QA answer (readiness,
coverage gaps, risk, quality) described the present only. This chapter shows
how to add history to a system that was built to recompute, without lying
about the past and without a queue. Code: `apps/api/src/modules/history/`,
`apps/api/src/modules/releases/release-readiness-snapshots.*`,
`packages/shared/src/history/history.contracts.ts`, migration
`20270627100000_historical_snapshots`. Decision record:
[ADR 0027](../adr/0027-historical-snapshots-and-trends.md).

## 1. Three kinds of history

Not all history is the same, and choosing the wrong storage for each is the
classic mistake:

| Question                                   | Storage                                                    | Why                                                |
| ------------------------------------------ | ---------------------------------------------------------- | -------------------------------------------------- |
| "What did readiness say when we shipped?"  | a **document** per capture                                 | must be reproduced exactly, whatever changes later |
| "When did this gap open, escalate, close?" | an **event log**                                           | any past state can be replayed from events         |
| "How did quality move over the month?"     | **change points** (a time series that only stores changes) | cheap, no duplicates, step-shaped data             |

Risk history (`risk_snapshots`) already existed as change points; S8-F2 only
moves who writes it.

## 2. Readiness snapshots: evidence inside the transaction

The product rule is strict: a release must never be published without its
evidence. That is an atomicity requirement, so the snapshot must be written in
the **same transaction** as the status change.

```ts
// ReleaseReadinessSnapshotsService.publish
const evidence = await this.evidence(releaseId, release.projectId);
return this.releases.transition(releaseId, 'released', async (tx, previous) => {
  await this.store(tx, releaseId, release.projectId, 'released', previous, evidence, userId);
});
```

`ReleasesService.transition` gained an optional `beforeCommit(tx, previous)`
callback. It runs after the release row is locked, updated and audited, and
before the commit. If it throws, PostgreSQL rolls back everything: the status,
its audit row, the snapshot and the snapshot's audit row.

Two details are worth studying:

- **Evidence is computed before the transaction.** Readiness is an expensive
  read (gaps, risk, flaky, plans, cycles, gates, defects). Computing it while
  holding the release row lock would block concurrent writers on that release
  for seconds. The trade-off: the snapshot reflects the state read at the
  start of the publish request, not under the lock (see debt 77).
- **Failures are translated.** Any unexpected error while computing or storing
  the evidence becomes `ReadinessSnapshotFailedError` (`503
READINESS_SNAPSHOT_FAILED`), and the Web says "the release was not
  published". A 404 or a permission error is passed through unchanged: those
  are not snapshot failures.

**Decision:** publishing could have succeeded and the snapshot been "retried
later". That gives an at-least-once snapshot taken _after_ publication, which
is no longer the evidence of the decision. Failing the publication is louder
but honest.

### A document with a version

The snapshot stores the whole `ReleaseReadinessView` as JSON plus the settings
in force (readiness thresholds, coverage gap settings, risk configuration,
review policy), the actor (id and name at capture time), the trigger
(`released` or `manual`), the release status before capture, the decision and
the blocker and warning counts as columns (for lists without parsing JSON).

JSON documents outlive the code that wrote them. `schemaVersion` (today `1`)
and a **tolerant reader** (`readSnapshotView`) protect the reader: missing
lists (reasons, blockers, warnings) become empty, missing objects (metrics,
thresholds) become `{}`, and a snapshot from a newer version is returned with
`compatible: false` instead of an error, so the Web can warn and still show
it.

### Immutable by the database

```sql
REVOKE UPDATE, DELETE ON "release_readiness_snapshots" FROM qaflow_app;
CREATE TRIGGER release_readiness_snapshots_no_update BEFORE UPDATE ...
```

The `REVOKE` stops the application role; the trigger also stops a superuser
`UPDATE` issued by mistake. Immutability is not a code convention here, it is
a property you can test with raw SQL (the integration suite does).

## 3. The history worker: reads never write

Before S8-F2, risk history was written while computing risk, so history
depended on someone opening a page. The fix is a worker that owns all history
writes. Its loop is the same shape as the S8-F1 projection worker:

1. `claim_history_refreshes(batch, lease, maxAge)` (a `SECURITY DEFINER`
   function) creates a `project_history_states` row per live project and
   claims those that are due, with a lease and `FOR UPDATE SKIP LOCKED`.
2. For each claim, `refreshProject` runs under that organization's tenant
   context (RLS applies).

A project is due when any of these holds:

- it was never processed;
- an S8-F1 dirty mark is not visible in the PostgreSQL snapshot of its last
  pass (some input changed since);
- `validUntil` passed (a time window moved, or an acceptance expired);
- the last pass is older than `HISTORY_MAX_AGE_MS` (one day by default).

Reusing the S8-F1 marks is the key design move: the history worker knows
"something changed" without any service having to tell it.

### Inside one pass

```text
snapshot = pg_current_snapshot()          -- before reading inputs
gaps, risk, settings, metrics = compute   -- outside the lock
BEGIN
  advisory lock on the project
  if a newer pass already committed → stop
  diff stored gap states ↔ current gaps → append events
  replace coverage_gap_states
  append changed risk rows
  append a quality point if the fingerprint changed
  store snapshot, computedAt, validUntil
COMMIT
```

The snapshot is taken **before** reading, exactly like S8-F1: a write that
commits during the computation is not visible in it, so its mark makes the
project due again on the next tick. The "newer pass already committed" check
keeps an old, slow pass from overwriting a newer one.

## 4. Gap events: diff, do not recompute

Gaps are derived values; they have no rows of their own. To give them a
history we keep a **working set**, `coverage_gap_states` (the gaps open at the
last pass), and diff it with the current gaps:

- `baseline` — first pass of a project: one event per gap open at that moment.
  This is the starting point, not a backfill; nothing before it is invented.
- `opened` / `resolved` — a subject appears or disappears.
- `changed` — same subject, different type, severity or reason, with the
  previous values stored next to the new ones.
- `accepted`, `revoked` — written by the acceptance service in the same
  transaction as the acceptance row and its audit row, with the actor.
- `expired` — nobody writes when an acceptance expires, so the worker writes
  it. The next expiry is part of `validUntil`, so the project is claimed right
  when it happens.

What is a "subject"? The gap id (`type:entityType:entityId`) changes when risk
escalates a gap (`requirement_uncovered` → `critical_risk_uncovered`). If we
keyed by gap id, an escalation would look like one gap closing and another
opening. So the subject is the **family**:

```ts
gapSubjectKey(type, entityType, entityId); // "uncovered:requirement:<id>"
```

with families `uncovered`, `not_executed` and `failing`. Escalation inside a
family is `changed`; moving to another family (the requirement got a test
case, so it is now "not executed") is `resolved` + `opened`. Within one pass,
resolutions are written before openings, so a replay never counts the same
item twice.

Duplicate suppression is free: if nothing changed, the diff is empty and no
row is written.

### Trend by replay

`GET /projects/:id/coverage-gaps/trend?from&to&granularity=day|week` reads
the events up to `to` and replays them (`replayGapTrend`): it walks the events
in order, maintains the open set, and at the end of each bucket emits the open
count by severity, how many are accepted, and how many opened and resolved in
the bucket. Buckets before tracking started are omitted, so a chart starts
where the data starts. Because the trend is a pure function of events, a test
can check any past day.

`GET /projects/:id/coverage-gaps/:gapId/history` returns the events of the
item the gap belongs to, all families, oldest first: one item, one story.

## 5. Risk history: change points written by the worker

`RiskService.recordHistory(projectId, views, config, at, tx)` compares each
item with its latest row and appends one only when the score, the effective
level or the computed level changed. New rows also store the factors and the
configuration in force; rows written before S8-F2 keep `factors` and `config`
as `NULL`, and the API returns `factors: null` for them. Old rows are neither
rewritten nor deleted.

## 6. Quality points: fingerprints

A quality point holds pass rate (last 30 days), requirement coverage, gaps by
severity (and accepted, high and critical uncovered), risk by level, flaky
counts and open defects by severity, plus the settings in force. The worker
hashes `stableStringify({ metrics, settings })` (keys sorted, so the hash does
not depend on property order) and appends a point only when the hash differs
from the last one.

`GET /projects/:id/quality-trend?from&to` returns the points in the range,
`daily` values (the last point at or before the end of each day, from the day
tracking started), and the readiness snapshots captured in the range.

## 7. Ranges

Both trends take `from` and `to` as `YYYY-MM-DD` (UTC days, inclusive). The
default is the last 30 days; ranges longer than 366 days are clipped to the
most recent 366, and `to` cannot be in the future. Validation is in the shared
Zod schema, so the API and the Web agree on it.

## 8. Configuration

| Variable                     | Default    | Meaning                                    |
| ---------------------------- | ---------- | ------------------------------------------ |
| `HISTORY_WORKER_ENABLED`     | `true`     | history starts at deployment               |
| `HISTORY_WORKER_INTERVAL_MS` | `60000`    | time between passes                        |
| `HISTORY_MAX_AGE_MS`         | `86400000` | a project is refreshed at least once a day |
| `HISTORY_BATCH`              | `10`       | projects per pass                          |

The claim orders due projects: inputs changed or a window passed first, then
never-processed projects, then the daily refreshes. A large backlog (the first
deployment of a big tenant) therefore never delays the history of a project
somebody just changed. The Playwright job runs the worker every 2 s, because
the risk spec waits for each history point.

## 9. What old data looks like

There is no retroactive backfill, on purpose:

- releases published before S8-F2 report `publishedWithoutSnapshot: true`;
- gap trends and quality trends start at each project's first pass after the
  deployment (`trackedSince`);
- risk rows written before S8-F2 stay in the history, without factors.

## 10. Exercises

1. Why does `publish` compute the evidence before opening the transaction?
   Write the version that computes it inside, and measure how long a
   concurrent `PATCH /releases/:id` waits.
2. Remove the "newer pass already committed" check and write a test with two
   interleaved passes that shows the stale one overwriting the working set.
3. Change `gapSubjectKey` to use the gap id. Which integration test fails, and
   what does the trend chart show for an escalation?
4. Add a `month` granularity to `rangeBuckets`. Which edge cases appear that
   `day` and `week` did not have?
