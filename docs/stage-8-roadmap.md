# Stage 8 roadmap — Analytics, Performance & Operations

Stage 7 delivered the QA management layer, but almost every QA answer
(coverage gaps, risk, flaky status, QA metrics, release readiness) is
recomputed on every read, has no memory of the past, and uses thresholds that
are global constants. Stage 8 makes those answers cheap, historical,
configurable, visible across projects and actionable, and gives the platform
the operational tooling to prove it.

**Status:** approved (`9e26dae`). S8-F1 to S8-F5 implemented; S8-F6 not
started, awaiting approval.

| Phase | Status                     |
| ----- | -------------------------- |
| S8-F1 | implemented (see As built) |
| S8-F2 | implemented (see As built) |
| S8-F3 | implemented (see As built) |
| S8-F4 | implemented (see As built) |
| S8-F5 | implemented (see As built) |
| S8-F6 | not started                |

## Rules for the whole stage

- One feature per phase: phase → validation (lint, typecheck, build, unit,
  integration, E2E, `db:migrations:check`) → commit and push to
  `devin/stage-2-commercial` → report with debt → **stop** → explicit approval.
- No new business rules inside projections: every projection is produced by the
  same pure functions that answer on read today (`evaluateCoverage()`,
  `computeRisk()`, the flaky classifier, `decideReadiness()`). A projection may
  be stale for a bounded time, never different.
- No Redis, queues or microservices. Background work runs in the API process
  with the pattern of `NotificationOutboxWorker` (interval, batch,
  `FOR UPDATE SKIP LOCKED`, safe with several instances).
- Every new table has `organizationId`, `projectId` where it applies, RLS for
  `qaflow_app`, and the app role loses `DELETE` (and `UPDATE` on append-only
  tables).
- Every new environment variable has a default that keeps today's behaviour,
  so no deployment configuration has to change. Railway, ports, start
  commands, `/health` and `/health/ready` are not touched.
- A project without a settings row keeps today's behaviour.
- EN/ES for every screen; API messages stay English with codes the Web
  translates.

## Phase order

| Phase | Name                          | Depends on   | Main Stage 7 debt removed                                    |
| ----- | ----------------------------- | ------------ | ------------------------------------------------------------ |
| S8-F1 | Incremental Projections       | —            | computed on every read (67, 70, 73, 75); QA metrics env (70) |
| S8-F2 | Historical Snapshots & Trends | S8-F1        | no readiness/gap history (72, 75); risk history on read (73) |
| S8-F3 | Project Quality Configuration | —            | global thresholds and rules (67, 70, 72)                     |
| S8-F4 | Organization Analytics        | S8-F1, S8-F2 | — (new portfolio capability)                                 |
| S8-F5 | Operational Notifications     | S8-F1, S8-F3 | no gap alerts, expiry or review reminders (74, 75)           |
| S8-F6 | Performance & Operations      | S8-F1…F5     | unmeasured scale, unverified restore (67, 70, 72)            |

S8-F3 has no technical dependency and could move before S8-F2 if preferred;
it is placed third so F2 snapshots can record the settings in force once F3
exists (F2 records `settingsVersion: null` until then).

---

## S8-F1 — Incremental Projections

### Goal

Serve coverage gaps, current risk and flaky status from stored projections that
are refreshed when their inputs change, instead of loading the whole project on
every read, without changing a single result.

### Scope

- Projections for three derived views, per project:
  - **coverage gaps** (the current gap list with reason, evidence and risk);
  - **current risk** per requirement, work item and test case;
  - **flaky status** per test case.
- A **dirty-marking** step in the same transaction as every write that can
  change an input: results, run case edits, test case versions and archive,
  traceability and work item links, review decisions and policy, risk
  assessments and settings, coverage gap settings and acceptances, flaky marks.
- A **projection worker** that rebuilds dirty projects (or, where cheap, dirty
  entities) with the existing pure functions.
- **Read path:** a fresh projection answers directly; a project with pending
  dirty marks older than the freshness budget is recomputed on read (today's
  path) and the projection is written, so a reader never sees a result older
  than the budget.
- QA metrics, Release Readiness and the risk/flaky pages read the projections
  through the existing services; their contracts do not change except for an
  added `computedAt`.
- QA metrics environment filter switched from the free-text name to
  `test_runs.environmentId` (with the cycle environment), as coverage gaps
  already do.

Out of scope: QA metrics daily aggregates (S8-F2), org-level rollups (S8-F4).

### Model / API

- `projection_dirty_marks` (`organizationId`, `projectId`, `kind`
  `coverage_gaps | risk | flaky`, optional `entityType`/`entityId`, `markedAt`).
- `coverage_gap_projections` (one row per current gap: `gapId`, type, severity,
  entity, reason JSON, evidence JSON, risk level, `computedAt`).
- `risk_projections` (entity, score, level, factors JSON, `computedAt`).
- `flaky_projections` (test case, status, metrics JSON, `computedAt`).
- `projection_states` (project, kind, `computedAt`, `inputsVersion`, last
  duration, last error).
- Env: `PROJECTIONS_ENABLED` (default `false` → reads stay on today's path),
  `PROJECTIONS_WORKER_INTERVAL_MS`, `PROJECTIONS_FRESHNESS_MS`,
  `PROJECTIONS_BATCH`.
- API: unchanged routes; responses gain `computedAt` and `source:
'projection' | 'live'`. New read-only
  `GET /projects/:projectId/projections/status` for operators.

### Data and migrations

One migration with the five tables, RLS and grants. No backfill: projections are
built lazily on first read or by the worker; `PROJECTIONS_ENABLED=false` keeps
them unused. Rows are replaced per project and kind inside one transaction.

### Permissions

Reads keep the permission of the view they serve (`analytics.read`,
`testruns.read`, etc.). Projection status: `analytics.read`. No write API; the
worker runs with the tenant context of each project.

### Multi-tenant / RLS

Every table is RLS-scoped by `organizationId`; the worker sets
`app.current_organization` per project before touching rows, exactly like the
outbox worker. A dirty mark of one tenant can never trigger work under another.

### Integration with existing capabilities

Reuses `CoverageGapsService.compute()`, `RiskService`, `FlakyService` and their
shared functions; Release Readiness keeps consuming
`CoverageGapsService.forRelease()`, which filters the projection by release
scope. Domain events (`DomainEventsPublisher`) are not used for marking because
marks must commit atomically with the write.

### Risks

- A missed dirty mark silently serves stale data → parity tests per write path
  and the freshness budget fallback.
- Write amplification on bulk imports → marks are per project and kind and
  coalesce.
- Concurrent workers on several instances → `SKIP LOCKED` on marks and a
  per-project advisory lock while rebuilding.
- Time-based inputs (recent-execution window, recent-change window, acceptance
  expiry) change without a write → the worker refreshes each projection at
  least daily and on read when `computedAt` crosses a window boundary.

### Acceptance criteria

- With projections on and off, every coverage gap, risk, flaky, QA metrics and
  readiness response is identical for the whole integration suite fixtures.
- Each listed write marks the right project and kind.
- A reader never gets a result older than `PROJECTIONS_FRESHNESS_MS`.
- QA metrics filters runs by `environmentId`.
- `PROJECTIONS_ENABLED=false` (default) is byte-for-byte today's behaviour.

### Tests

- Unit: dirty-mark coalescing, freshness decision, worker batching.
- Integration: parity suite (live vs projection) for every gap type, risk
  level and flaky status; one test per write path; expiry/window boundary;
  RLS and tenant isolation of the five tables; two concurrent workers.
- E2E: the existing gap, risk, flaky, QA metrics and readiness flows pass with
  `PROJECTIONS_ENABLED=true`.

### Stage 7 debt removed

67 (flaky computed on every read), 70 (QA metrics cost and environment filter
by name), 73 (current risk computed on every read), 75 (gaps computed on every
read; legacy runs without `environmentId` stay documented).

### As built

Migration `20270620100000_incremental_projections`;
[ADR 0026](adr/0026-incremental-projections-snapshot-marks.md); course
chapter 81. Two deliberate changes from the proposal above:

- **Marks come from triggers, per project and transaction**
  (`projection_dirty_marks (projectId, xid)`), not from service code per
  kind/entity. Every input table has `projection_mark_dirty()`, so no write
  path can forget to mark and a rollback leaves no mark. Freshness is
  `pg_visible_in_snapshot(mark.xid, projection.snapshot)`, not a timestamp.
- **One generic `projections` table** keyed by `(projectId, kind, scopeKey)`
  holds the JSON output of the existing service function, instead of three
  per-kind tables. `projection_states` only records when marks were last
  pruned.

Stored per kind:

| Kind            | Scope key                                                             | Expires by time                          |
| --------------- | --------------------------------------------------------------------- | ---------------------------------------- |
| `coverage_gaps` | `project` or the evidence filters (release, plan, cycle, environment) | execution window, risk windows           |
| `risk`          | `project`                                                             | defect history and recent-change windows |
| `flaky`         | `source=all\|manual\|automation`                                      | never (window counts executions)         |

Acceptances, output filters, pagination and the summary are applied on read.
Flaky lists filtered by suite or text stay live. QA metrics reuses the flaky
projection and filters by `test_runs.environmentId`. Release readiness reads
gaps, risk and flaky through the same services. The worker always prunes and
refreshes only with `PROJECTIONS_ENABLED=true`. Remaining debt: entry 76.

---

## S8-F2 — Historical Snapshots & Trends

### Goal

Answer "what did we know then?": the readiness decision at the moment a release
shipped, how coverage gaps and project quality evolved, and a risk history that
does not depend on someone reading the page.

### Scope

- **Readiness snapshots:** captured automatically when a release moves to
  `released`, and on demand ("Capture snapshot") for open releases. Stored with
  the full view, decision, thresholds and settings in force.
- **Gap events and trend:** the projection worker diffs the previous and new gap
  set and records `opened`, `closed`, `escalated`, `accepted`, `expired`
  events; a daily per-project count by type and severity feeds the trend.
- **Project quality trend:** one daily point per project (pass rate, coverage,
  open defects by severity, flaky count, high/critical uncovered, gaps by
  severity).
- **Risk history** written by the worker on change (replaces "written on read").
- Web: snapshot list and view on Release Detail (printable), gap trend and
  history on Coverage Gaps, quality trend on QA Metrics.

### Model / API

- `release_readiness_snapshots` (append-only: release, trigger
  `released | manual`, decision, view JSON, `capturedById`, `capturedAt`).
- `coverage_gap_events` (append-only: `gapId`, event, from/to severity,
  `occurredAt`).
- `project_quality_snapshots` (append-only, unique per project and day).
- API:
  - `GET /releases/:id/readiness/snapshots`, `GET …/snapshots/:snapshotId`,
    `POST …/snapshots` (manual capture);
  - `GET /projects/:projectId/coverage-gaps/trend?from&to&granularity`,
    `GET …/coverage-gaps/:gapId/history`;
  - `GET /projects/:projectId/quality-trend?from&to`.

### Data and migrations

One migration with three append-only tables (`REVOKE UPDATE, DELETE` for the
app role). No backfill of the past: trends start at deployment; released
releases before S8-F2 show "no snapshot" explicitly. Retention: kept
indefinitely (daily rows are small); a retention setting is debt.

### Permissions

Read: `analytics.read`. Manual readiness capture: `releases.manage`. The
automatic capture runs inside the release transition, which already requires
`releases.manage`.

### Multi-tenant / RLS

RLS by `organizationId`; snapshots store `projectId` and are loaded through the
release or project, so foreign or hidden resources answer 404.

### Integration with existing capabilities

Reads projections (S8-F1) and the existing readiness, QA metrics and risk
services. The release `release` transition (S3-F4/S6) gains the capture step in
its transaction; a failing capture fails the transition (no silent release
without evidence). Existing `risk_snapshots` stay the risk history table.

### Risks

- Snapshot JSON shape drift across versions → a `schemaVersion` field and a
  tolerant reader.
- Daily jobs missing a day (instance down) → the worker fills the missing day on
  the next run, marked `backfilled`.
- Large view JSON → bounded item lists (top N per reason, counts are exact).

### Acceptance criteria

- Releasing a release stores exactly the readiness view a reader saw at that
  moment; later data changes do not alter it.
- Gap events reconstruct the gap count of any past day.
- Risk history points appear without anybody opening the risk page.
- Every snapshot is immutable for the app role.

### Tests

- Unit: gap diff → events, trend bucketing, tolerant snapshot reader.
- Integration: capture on release and on demand, immutability, permissions,
  tenant isolation, gap events across open/close/escalate/accept/expire,
  missing-day fill, risk history without reads.
- Web: EN/ES snapshot view and trends.
- E2E: release a release, open its snapshot, see the gap trend.

### Stage 7 debt removed

72 (no readiness history), 73 (risk snapshots written on read), 75 (no gap
history or trend).

### As built

Migration `20270627100000_historical_snapshots`;
[ADR 0027](adr/0027-historical-snapshots-and-trends.md); course chapter 82.

| Structure                     | Kind                      | Holds                                                                                                     |
| ----------------------------- | ------------------------- | --------------------------------------------------------------------------------------------------------- |
| `release_readiness_snapshots` | append-only               | trigger, decision, release status before capture, schema version, view JSON, settings JSON, counts, actor |
| `coverage_gap_events`         | append-only               | event, subject, gap id, entity, type/severity/reason (and previous), risk level, acceptance, actor        |
| `coverage_gap_states`         | working set (worker only) | gaps open at the last pass of each project, with `openedAt`                                               |
| `project_quality_points`      | append-only               | metrics JSON, settings JSON, fingerprint                                                                  |
| `project_history_states`      | worker state              | PostgreSQL snapshot, `computedAt`, `validUntil`, lease                                                    |
| `risk_snapshots` (existing)   | now append-only           | new nullable `factors` and `config`                                                                       |

All have RLS by `organizationId`; the app role cannot update or delete the
append-only tables (`REVOKE` plus a `BEFORE UPDATE` trigger).
`claim_history_refreshes()` claims due projects; `prune_projections()` now
keeps an S8-F1 mark until the history snapshot of its project sees it.

API as proposed: `GET|POST /releases/:id/readiness/snapshots`,
`GET …/snapshots/:snapshotId`, `GET /projects/:id/coverage-gaps/trend?from&to&granularity=day|week`,
`GET …/coverage-gaps/:gapId/history`, `GET /projects/:id/quality-trend?from&to`.

Changes from the proposal above:

- **One worker writes all history** (`HISTORY_WORKER_ENABLED`, on by default,
  every `HISTORY_WORKER_INTERVAL_MS` = 60 s), separate from the S8-F1
  projection worker, which stays off by default. It reuses the S8-F1 marks to
  know a project changed; reads never write history.
- **Quality points are change points, not one row per day.** A point is
  stored when the fingerprint of metrics + settings changes; the API derives
  daily values. There is no missing day to fill, so no `backfilled` marker.
- **Gap events:** `baseline`, `opened`, `changed` (escalation or severity /
  reason change inside a family), `resolved`, `accepted`, `revoked`,
  `expired`. Gaps are followed by family (`uncovered`, `not_executed`,
  `failing`), so a risk escalation is one `changed` event. The gap history
  endpoint returns the whole item's events.
- **Snapshot view JSON is stored whole** (no top-N trimming): the readiness
  view already bounds its lists.
- **Manual capture** is for open releases (`planned`, `in_progress`) only; a
  released or archived release keeps its publication snapshot.
- Publication failing because of the snapshot answers
  `503 READINESS_SNAPSHOT_FAILED` and leaves the release unpublished.

Remaining debt: entry 77.

---

## S8-F3 — Project Quality Configuration

### Goal

Replace the remaining global QA constants with documented, audited per-project
settings, and give the project one place to see every quality setting.

### Scope

- Per-project settings for:
  - readiness: minimum verdicts, maximum failed rate, environment used to
    evaluate quality gates;
  - flaky detection: window size, minimum results, flip threshold;
  - QA metrics: minimum verdicts for rates, minimum executed cases for defect
    density.
- **Required plans and cycles for readiness:** a `readinessRequired` flag on
  plans and cycles; only required ones block, the rest warn (today every open
  cycle blocks — the default keeps that).
- A **Quality configuration** page that groups the new settings with links to
  the existing risk, review policy and coverage gap settings (those tables stay
  where they are).
- Readiness and snapshots (S8-F2) record the settings version used.

### Model / API

- `project_quality_settings` (one row per project, `version`, audited).
- `test_plans.readinessRequired` and `test_cycles.readinessRequired`
  (default: plans `false`, cycles `true` = today's behaviour).
- `GET/PUT /projects/:projectId/quality-settings`; plan/cycle edit accepts
  `readinessRequired`.

### Data and migrations

One migration: the settings table and two boolean columns with defaults that
reproduce current behaviour. Defaults equal today's constants
(`READINESS_MIN_VERDICTS = 5`, `READINESS_MAX_FAILED_RATE = 10`, current flaky
and QA metrics constants).

### Permissions

Read: `analytics.read`. Change: `risk.manage` (same owner as coverage gap
settings), audited with before/after. `readinessRequired` follows the plan or
cycle edit permission (`testruns.create`).

### Multi-tenant / RLS

RLS by `organizationId`; the app role cannot delete rows; foreign or hidden
project → 404, project-level revoke → 403.

### Integration with existing capabilities

`decideReadiness()`, the flaky classifier and QA metrics receive settings as
parameters instead of constants (pure functions stay pure). A settings change
marks projections dirty (S8-F1).

### Risks

- Settings that make every release GO (e.g. 100 % failed rate allowed) →
  validated ranges and a visible "customized" badge on readiness.
- Changing settings rewrites how the past looks → snapshots keep the settings
  version they used; live views say which version applies.

### Acceptance criteria

- Without a settings row, every existing readiness, flaky and QA metrics test
  passes unchanged.
- Each setting changes the corresponding decision as documented.
- Only required cycles block; optional ones warn.

### Tests

- Shared: each rule with custom settings, validation ranges.
- Integration: defaults compatibility, change + audit, permissions, tenant
  isolation, required/optional plans and cycles, gate environment.
- Web/E2E: configuration page EN/ES, read-only without permission.

### Stage 7 debt removed

67 (flaky rules are global constants), 70 (fixed QA metrics thresholds), 72
(global readiness thresholds, no required plans/cycles, gates on the default
environment only).

### As built

- **Migration** `20270704100000_project_quality_settings`: table
  `project_quality_settings` (`config` JSONB, `version`, `updatedById`,
  timestamps; unique `projectId`; RLS by `organizationId`; the app role cannot
  delete; S8-F1 dirty-mark trigger) and `test_plans.readinessRequired`
  (default `false`) / `test_cycles.readinessRequired` (default `true`). No
  backfill: no row = defaults = version 0.
- **One source of truth** (`ProjectQualityConfig` in
  `packages/shared/src/quality-settings`): `readiness` (`minVerdicts`,
  `maxFailedRate`, `gateEnvironmentId`, `severities`), `flaky` (`window`,
  `minExecutions`, `minFlips`, `minFlipRate`, `failingTail`) and `qaMetrics`
  (`minVerdicts`, `minExecutedForDensity`, `defaultWindowDays`). Ranges and
  cross-field rules live in one Zod schema used by the API and the Web form.
  Risk, coverage gap and review settings keep their tables and are shown on
  the same page (no parallel model).
- **Beyond the roadmap:** readiness rule severities. Ten warning rules
  (`required_gate_pending`, `optional_gate_failed`, `high_defects_open`,
  `defects_reopened`, `tests_failed`, `tests_blocked`, `executions_pending`,
  `flaky_tests`, `exploratory_incomplete`, `findings_open`) can be raised to
  blockers; blockers can never be lowered. QA metrics also gained the default
  period (30 days), also used as the quality-trend execution window.
- **API:** `GET/PUT /projects/:projectId/quality-settings` (read
  `analytics.read`, change `risk.manage`; `PUT` carries the `version` read and
  answers 409 when stale). Plan/cycle create and edit accept
  `readinessRequired` (`testruns.create`, audited like any edit).
- **Integration:** `decideReadiness(facts, settings)`,
  `analyzeFlakiness(samples, rules)`, `sampledRates(kpis, min)`,
  `defectDensity(defects, executed, min)` and
  `resolveAnalyticsPeriod(query, now, days)` take settings with the old
  constants as defaults. Readiness evaluates gates for the configured
  environment; an archived/deleted one is the blocker
  `gate_environment_unavailable`. The readiness view, QA metrics and the
  flaky detail report the settings and version used.
- **Snapshots:** readiness snapshots are schema version 2 and store
  `settings.quality` (version + full config) and `view.configuration`; later
  changes never touch them. Quality points (S8-F2) include the configuration
  in their fingerprint, so a change starts a new point.
- **Web:** _Quality configuration_ page (`/settings/quality`, EN/ES) with
  value, default, description and range per option; read-only without
  `risk.manage`. Plan and cycle pages show and toggle "Required for release
  readiness".
- ADR 0028, course chapter 83, debt entry 78.

---

## S8-F4 — Organization Analytics

### Goal

A portfolio view of QA health across the projects a person may analyse, built
on projections and snapshots so it stays fast with many projects.

### Scope

- Extend `GET /dashboard/organization` (today: execution, coverage, defects,
  trends, activity) with per-project:
  - readiness of open releases (live decision and latest snapshot);
  - coverage gaps by severity, accepted gaps, critical blockers;
  - risk distribution (high/critical counts);
  - flaky count;
  - quality trend sparkline (S8-F2).
- Release calendar across projects (open releases with target date and
  readiness).
- Drill-down links to each project page with filters preserved.
- CSV export of the portfolio table.

### Model / API

- No new tables; rollups read the S8-F1 projections and S8-F2 daily snapshots.
- `GET /dashboard/organization` (extended, backward compatible),
  `GET /dashboard/organization/releases`,
  `GET /dashboard/organization/export.csv`.

### Data and migrations

None expected. If rollups prove slow, an index migration only.

### Permissions

Rows only for projects where the caller has `analytics.read`
(`ProjectAccessService.projectsAllowing()`, as today). Organization totals are
computed only over those rows. Export: `data.export` plus `analytics.read`.

### Multi-tenant / RLS

All reads under the caller's organization context; no cross-organization
aggregation exists. A hidden project contributes nothing, not even to totals.

### Integration with existing capabilities

Reuses the existing organization dashboard, projections, snapshots and the
export streaming and CSV-injection escaping from S3-F1.

### Risks

- Leaking a hidden project through totals or the release calendar → tests with
  a member who sees a subset.
- Cost with many projects → reads only projections and snapshots, never the
  live path; a project without a projection shows "not computed yet".

### Acceptance criteria

- A member sees only allowed projects, and totals match the visible rows.
- The page answers within the S8-F6 budget for 50 projects.
- Export matches the table and escapes formulas.

### Tests

- Integration: visibility subsets, totals, tenant isolation, export
  permission and escaping, projection missing.
- Web: EN/ES portfolio and calendar.
- E2E: two projects, one hidden for a member.

### Stage 7 debt removed

None directly; it is the consumer that makes S8-F1/F2 visible at portfolio
level.

### As built

- **No migration**: the existing `(projectId, recordedAt)` and
  `(releaseId, capturedAt)` indexes serve the batched reads.
- **API:** `GET /dashboard/organization/portfolio` (`analytics.read`) and
  `GET /dashboard/organization/portfolio/export.csv` (`analytics.read` +
  `data.export`, both checked per project). Deviation: the releases list and
  the trend are part of the portfolio response instead of separate
  endpoints (one round trip, one authorization pass, one filter set). The
  existing `GET /dashboard/organization` is unchanged.
- **Filters** (view and CSV): `projectId`, `from`/`to` (≤ 366 days; day
  buckets up to 62 days, then weeks), `readiness` (`go`, `go_with_risks`,
  `no_go`, `insufficient_data`, `not_captured`, `no_release`), `health`,
  `releaseStatus`. No environment filter (debt 79).
- **Data:** metrics from the latest S8-F2 quality point of each project
  (computed by the history worker through the S8-F1 projections with the
  S8-F3 configuration); open defects live; readiness = latest snapshot of
  the current release (next open by target date, else last published). Ten
  batched statements per request, none per project.
- **Health rules** (`portfolioHealth()` in `packages/shared/src/portfolio`):
  Critical (blocker/critical defect, critical gap, NO-GO snapshot) → Needs
  attention (major defect, high gap, flaky test, GO WITH RISKS, failed rate
  above `readiness.maxFailedRate`) → Insufficient data (not tracked,
  verdicts below `qaMetrics.minVerdicts`, INSUFFICIENT DATA snapshot) →
  Healthy. Every fired rule is returned with its numbers.
- **Missing data** is typed (`Measured<T>`): value, insufficient data
  (sample/required) or unavailable (`not_tracked_yet`, `no_release`,
  `not_captured`); the Web and the CSV never show it as 0.
- **Web:** _Organization analytics_ page (`/analytics/organization`, EN/ES):
  summary cards, status rules, project table with reasons, releases with
  drill-down, trend table with interval and tracked projects, CSV export.
- ADR 0029, course chapter 84, debt entry 79.

---

## S8-F5 — Operational Notifications

### Goal

Tell the right people when QA quality degrades or a commitment is about to
lapse, using the existing notification ledger, outbox and preferences.

### Scope

New notification types:

| Type                               | When                                                 | Recipients                                          |
| ---------------------------------- | ---------------------------------------------------- | --------------------------------------------------- |
| `coverage_gap_critical_opened`     | a blocker gap appears for an open release's scope    | project members with `risk.manage`                  |
| `coverage_gap_acceptance_expiring` | an active acceptance expires within N days           | the accepting user (and `risk.manage` if they left) |
| `release_readiness_degraded`       | an open release's decision worsens (e.g. GO → NO-GO) | release owner and members with `releases.manage`    |
| `test_case_review_stale`           | a review stays open more than N days                 | pending reviewers and the submitter                 |

- One new optional category `quality_alerts` (on by default, user can turn it
  off); review reminders use the existing `test_case_reviews` category.
- N comes from project quality settings (S8-F3), with defaults.
- Deduplication: one notification per (type, subject, occurrence), e.g. per gap
  opening, not per worker run.
- Triggered by S8-F1 gap events and S8-F2 readiness changes, plus a daily scan
  for expiries and stale reviews.

### Model / API

- New `NOTIFICATION_TYPES` and the category in `@qa-flow-hub/shared`,
  templates EN/ES, a `dedupeKey` unique per organization on the ledger.
- Settings fields: `acceptanceExpiryNoticeDays`, `reviewStaleDays`.
- No new route; preferences use the existing profile endpoint.

### Data and migrations

One migration: `dedupeKey` column and partial unique index on the existing
ledger; new enum values if the ledger uses an enum. No backfill (no
notifications for situations that existed before deployment, documented).

### Permissions

Recipients are resolved with the same project permission checks as the
screens; a user who lost access stops receiving alerts.

### Multi-tenant / RLS

Ledger rows are already RLS-scoped; recipients are resolved inside the
project's organization only.

### Integration with existing capabilities

Reuses ledger, outbox worker, preferences, templates and the mock email
provider; no parallel system. Same rule as today: the actor is never notified
of their own action, and a disabled category records `skipped`
(`category_disabled`).

### Risks

- Alert fatigue → deduplication, daily scan instead of per-write, and an
  optional category.
- Flapping gaps (open/close/open) → one alert per opening within a cool-down
  window.

### Acceptance criteria

- Each type is sent once per occurrence to the documented recipients only.
- Disabled preference → `skipped`; no access → no notification.
- Expiry and stale-review notices respect N from the project settings.

### Tests

- Unit: dedupe keys, recipient resolution, cool-down.
- Integration: each type, preferences, access loss, tenant isolation, daily
  scan idempotency, no actor self-notification.
- Web: preference toggle EN/ES.
- E2E: a critical gap opening produces a ledger entry visible to the operator.

### Stage 7 debt removed

74 (no reminders for open reviews), 75 (no notification when a gap appears,
no expiry reminders).

### As built

- **Migration** `20270711100000_operational_notifications`: four
  `NotificationType` values, `notification_preferences.qualityAlerts`
  (default `true`), `notifications.readAt`, and `automatic` as a readiness
  snapshot trigger. No backfill.
- **Trigger:** the history worker publishes `project.history.refreshed`
  after each project pass; `QualityAlertsService` scans that project. Expiries
  and stale reviews are therefore checked at least daily (the worker's daily
  visit) and on every change.
- **Types and recipients:** critical gap → members with `risk.manage` +
  `analytics.read`; expiring acceptance → the accepting user, or those
  members if the user left or lost the permission; readiness degraded →
  members with `releases.manage` + `analytics.read` and the release creator;
  stale review → pending reviewers and the submitter who still see the
  project. Deviation: a critical gap alerts for the whole project, not only
  an open release's scope (gaps are not release-scoped).
- **Dedupe:** `{type}:{organizationId}:{occurrenceId}:{userId}` on the
  existing unique ledger key (the organization id makes it per tenant, so no
  new index). Occurrences: gap event, acceptance, readiness snapshot, review
  round. 24-hour cool-down for a critical gap reopening.
- **Readiness:** the scan stores an `automatic` snapshot when an open
  release's live decision differs from its latest snapshot, then alerts on
  GO → GO WITH RISKS, GO → NO-GO, GO WITH RISKS → NO-GO only. The first
  observation of an open release stores a baseline `automatic` snapshot.
  The S8-F4 portfolio ignores `automatic` snapshots (its readiness stays the
  latest manual or publication snapshot); release detail and the quality
  trend list them.
- **Settings:** `alerts.acceptanceExpiryNoticeDays` (7) and
  `alerts.reviewStaleDays` (5) in the S8-F3 configuration.
- **Delivery:** existing ledger/outbox; re-checked at delivery (inactive,
  no access, `alert_obsolete`, preferences). No actor exists for these
  scan-made alerts; a manual readiness capture does not alert its author.
- **API:** `PATCH /notifications/:id/read` (own rows), `category` filter on
  `GET /notifications`, `readAt`/`projectId`/`link` on each row.
- **Web:** Notifications shows icon, localized title and description,
  project, read state, contextual link, category filter (EN/ES); Profile has
  the _Quality alerts_ toggle; Quality configuration has an _Alerts_ section;
  Coverage gaps reads `type`/`severity` from the link.
- ADR 0030, course chapter 85, debt entry 80.

---

## S8-F6 — Performance & Operations

### Goal

Prove the platform at realistic size and make it operable: measured budgets,
visible background work, and a restore that is tested, not assumed.

### Scope

- **Performance dataset:** a local-only seed (`npm run perf:seed`) creating a
  project with 5 000 test cases, 1 000 requirements, 500 work items and 50 000
  results, plus 50 small projects for portfolio reads.
- **Benchmark script** measuring p50/p95 of the heavy endpoints (coverage gaps,
  risk ranking, flaky, QA metrics, readiness, organization dashboard) with and
  without projections; budgets documented and checked in a CI job that runs on
  demand.
- **Query review:** `EXPLAIN ANALYZE` of the heavy queries, missing indexes
  added by migration.
- **Observability:** extend the existing Prometheus exposition (`GET /metrics`,
  behind `METRICS_ENABLED` and `METRICS_TOKEN`) with projection lag, worker run
  duration and errors, dirty-mark backlog and outbox backlog.
- **Backup and restore drill:** a script that restores the latest
  `scripts/db-backup.sh` dump into a scratch database, runs
  `db:migrations:check` and a row-count/RLS smoke test, and reports the
  measured RTO; runbook updated in `docs/deployment.md`.
- Operations runbook: worker stuck, projection drift, backlog growth.

### Model / API

No product API. New metrics on `/metrics`; scripts under `scripts/`.
`/health` and `/health/ready` stay as they are.

### Data and migrations

Index-only migrations if the query review justifies them; none otherwise.

### Permissions

`/metrics` keeps its token guard. Scripts run with operator credentials
locally, never in the app.

### Multi-tenant / RLS

The perf seed creates its own organizations; metrics carry no tenant
identifiers (no `organizationId` label) to avoid leaking tenant data and label
explosion.

### Integration with existing capabilities

Builds on `HttpMetrics`, the outbox worker, S8-F1 workers,
`scripts/db-backup.sh` and the deployment runbook.

### Risks

- Benchmarks noisy on shared CI → budgets checked on demand, with a tolerance,
  not on every push.
- A heavy seed slowing local work → separate database name, opt-in script.

### Acceptance criteria

- Documented p95 budgets met on the perf dataset with projections enabled
  (target: heavy project endpoints ≤ 500 ms, organization dashboard ≤ 800 ms;
  to be confirmed by the first measurement).
- Metrics show projection lag and backlogs.
- The restore drill passes and records its RTO.

### Tests

- Unit: new metric collectors, drill report parsing.
- Integration: `/metrics` output with the new series, token guard.
- Script smoke test in CI (small dataset).

### Stage 7 debt removed

The scale and verification side of 67, 70 and 72 (query volume with many plans
and cycles), with measured evidence instead of assumptions.

### As built

- **Dataset:** `npm run perf:seed -w @qa-flow-hub/api` recreates
  `qa_flow_hub_perf` (refuses names without `_perf`), applies migrations,
  inserts a deterministic dataset (seed `20261214`): 2 organizations, 54
  projects, 10 300 test cases, 63 348 results, 2 590 requirements, 1 030 work
  items, 665 defects, 61 releases, 63 plans, 126 cycles, 533 risk
  assessments; project `PERF` alone has 5 000 cases, 1 000 requirements, 500
  work items and ~50 000 results. Projections, history and gap events are
  derived by the workers. `perf:clean` drops it. Never used as a dev seed.
- **Benchmark:** `perf:bench` (p50/p95/p99 nearest rank, throughput, queries
  per request from `db_queries_total`, JSON output). Run by hand, not in CI:
  numbers from shared runners would be noise (deviation from "CI job on
  demand").
- **Optimizations** (no new index was justified): projection payload LRU
  cache (`PROJECTIONS_CACHE_MB`, 64), batched plan/cycle progress shared by
  QA metrics and readiness, set-based coverage SQL in the legacy organization
  dashboard, QA metrics evolution with `force_custom_plan` and hash joins,
  aggregate JSON rows. Fixed on the way: QA metrics 500 (pool exhaustion) and
  the flaky list sorting a cached payload in place.
- **Results:** every measured endpoint meets its budget; release readiness is
  close to its budget. QA metrics first measured p95 ~0.75 s and now 42 ms
  with the `qa_metrics` projection below. Table in
  [`performance.md`](performance.md); remaining work in debt 81.
- **QA metrics projection** (migration `20270725100000_qa_metrics_projection`,
  ADR 0031 addendum): new S8-F1 kind `qa_metrics`, one payload per project
  with per-case flaky status transitions (shared `analyzeFlakiness()`), the
  progress summaries of every unarchived plan and cycle, and the rules used.
  Existing dirty marks and worker; live fallback for disabled, stale or
  absent projections, other rules, or plans/cycles missing from the payload.
- **Migration** `20270718100000_operational_metrics`: `operational_backlog()`
  (`SECURITY DEFINER`, counts only, executable by `qaflow_app`).
- **Metrics:** worker passes/duration/items/last success, backlog items and
  age per queue, outbox retry/exhaustion/dedupe, readiness snapshot failures,
  `db_queries_total`, `backlog_read_errors_total`; closed label sets only.
- **Correlation:** each worker pass has its own `requestId`
  (`<worker>-<uuid>`), kept by `runAsSystem()`.
- **Drills:** backup 4 s / 17 MB, restore drill 8 s with migrations, RLS,
  grants and per-tenant counts identical; worker restart absorbed 54 dirty
  projects in ~34 s without errors. Runbook in `deployment.md`.
- `/health`, `/health/ready`, ports and start commands unchanged.
- ADR 0031, course chapter 86, debt entry 81.

---

## Stage 7 debt that stays outside Stage 8

Candidates for **Stage 9 — Defects & Releases** or later:

- Plans and cycles without a direct requirement link; runs not generated from
  plans or cycles; run environment not validated against the cycle (62, 63,
  73, 75).
- Review workflow limits: self-approval exception, threaded/editable comments,
  bulk submit/approve, exports/imports of review state, uncontrolled
  standalone runs, required reviewers (74).
- Coverage gap acceptance lost on type change, no admin override for critical
  uncovered gaps (75).
- Partial pre-S7-F4 versions, step-position diff (65); parameter interpolation
  and dataset-aware ingestion (64); exploratory attachments and editable
  findings (66); flaky mark locking and retries in one run (67).
- Risk relevance of version changes, weighting of development artifacts, bulk
  risk editing (73).
- API messages in English (69, 75).
