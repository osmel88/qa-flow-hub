# Stage 7 roadmap — QA planning

Stage 7 builds the QA planning layer above suites and runs. Everything stays
local; no external provider is involved.

**Status: functionally closed.** S7-F1 to S7-F11 are completed; S7-F12 was not
started. The [final summary](#stage-7-final-summary) lists the delivered
capabilities and the [consolidated debt](#stage-7-consolidated-technical-debt).

| Phase  | Capability                  | Status    | Commits                       |
| ------ | --------------------------- | --------- | ----------------------------- |
| S7-F1  | Test Plans                  | Completed | `f58f15a`                     |
| S7-F2  | Test Cycles                 | Completed | `cadeb37`                     |
| S7-F3  | Parameterized Testing       | Completed | `692a3c4`                     |
| S7-F4  | Test Case Versioning        | Completed | `9bde637`                     |
| S7-F5  | Exploratory Testing         | Completed | `cf47418`                     |
| S7-F6  | Flaky Test Detection        | Completed | `51dcdef`                     |
| S7-F7  | QA Metrics Dashboard        | Completed | `3adba94`                     |
| S7-F8  | Release Readiness Report    | Completed | `0de2de3`                     |
| S7-F9  | Risk-Based Testing          | Completed | `7476afd`, debt fix `61f6db7` |
| S7-F10 | Test Case Review & Approval | Completed | `59b904e`, debt fix `3b87f5c` |
| S7-F11 | Coverage Gap Detection      | Completed | `ce3a7b7`, debt fix `c79729f` |

## S7-F1 — Test Plans

**Status:** completed.

- 1 migration: `test_plans` (project, name unique per project ignoring
  case, description, status, owner, optional release, start/end dates,
  `scopeVersion`, `frozenAt`, lifecycle timestamps, `version`), join tables
  `test_plan_environments`, `test_plan_suites`, `test_plan_cases` (direct
  cases) and `test_plan_runs` (a run belongs to at most one plan), and
  `test_plan_scope_items` (the frozen scope, append-only). Every foreign key
  carries `projectId`, so a suite, case, run, release or environment of
  another project or tenant is refused by the database; the service answers
  404 first. RLS on all of them; the app cannot delete plans nor edit frozen
  scope rows.
- Lifecycle: `draft` → `active` → `completed` → `archived`; draft and active
  can be cancelled, a draft can be archived directly. Invalid moves answer
  422; completed, cancelled and archived plans are read-only (409).
- Scope: suites (all their live cases) plus direct cases. Starting the plan
  freezes it as scope version 1; afterwards suite/case edits of the plan are
  refused (409) and changes to the suites do not alter it.
  `POST /test-plans/:id/scope/refresh` appends a new version; older versions
  stay stored.
- Progress (`GET /test-plans/:id/progress`, one REPEATABLE READ snapshot):
  per scope case, the latest executed result among the plan's live runs;
  passed/failed/blocked/skipped/untested counts, completion, pass rate,
  coverage (scope cases present in a plan run) and related defects (from the
  plan runs or the scope cases).
- Concurrency: every write locks the plan (`FOR UPDATE`) and accepts an
  optional `version` (409 on mismatch); starting twice freezes once.
- API: `/test-plans` list (filters status, release, environment, owner,
  search; archived hidden unless asked), create, get, `PATCH`, `start`,
  `complete`, `cancel`, `archive`, `scope/refresh`, `runs` attach/detach.
  Permissions: `testruns.read`; `testruns.create` to create, edit, refresh
  and attach runs; `testruns.manage` for lifecycle actions. All audited.
- Web: Test plans page (filters, create) and plan detail (scope, lifecycle,
  runs, progress, cases and defects).
- Tests: `test-plans.int-spec.ts`, `test-plan.contracts.test.ts`,
  `test-plans.e2e.spec.ts`.

## S7-F2 — Test Cycles

**Status:** completed.

- 1 migration: `test_cycles` (plan, name unique per plan ignoring case,
  description, status, owner, optional environment and release, dates,
  `frozenAt`, `planScopeVersion`, lifecycle timestamps, `version`),
  `test_cycle_runs` (a run belongs to at most one cycle) and
  `test_cycle_scope_items` (append-only). Composite `projectId` foreign keys
  and RLS on all of them; the app cannot delete cycles nor edit frozen scope.
- Lifecycle: `planned` → `active` → `completed` → `archived`; planned and
  active can be cancelled, a planned cycle can be archived directly. Invalid
  moves answer 422; finished cycles and cycles of a closed plan are
  read-only (409).
- Scope: a planned cycle follows its plan. A cycle starts only inside an
  active plan and copies the plan's current frozen scope version; later plan
  refreshes do not alter it. Once started, environment and release are
  frozen too (409).
- Target: the environment must belong to the project and, if the plan lists
  environments, be one of them; the release defaults to the plan's.
- Runs: a cycle run must belong to the cycle's plan; a run of no plan is
  attached to the plan as well, a run of another plan or cycle answers 409.
  A plan cannot detach a run that a cycle uses.
- Progress (`GET /test-cycles/:id/progress`): same derivation as plans, over
  the cycle's runs only; defects found in those runs.
- API: `/test-cycles?testPlanId=` (filters status, environment, release,
  owner), create, get, `PATCH`, `start`, `complete`, `cancel`, `archive`,
  `runs` attach/detach. Same permissions as test plans. All audited; a cycle
  or plan of another tenant or a hidden project answers 404.
- Web: Cycles section in the plan detail and a cycle detail page.
- Tests: `test-cycles.int-spec.ts`, `test-cycle.contracts.test.ts`,
  `test-cycles.e2e.spec.ts`.

## S7-F3 — Parameterized Testing

**Status:** completed.

- 1 migration: `test_cases.parameters` and `test_cases.dataset` (JSONB,
  versioned with the case) and, on `test_run_cases`, `iterationKey`,
  `iterationLabel`, `iterationIndex` and `parameterValues`. The run-case
  uniqueness becomes `(testRunId, testCaseId, iterationKey)`; a plain case
  keeps `iterationKey = ''`. A trigger rejects any update of the snapshot,
  the version or the dataset row of an execution, from any code path.
- Parameters: name (letters, digits, `_`, unique ignoring case), type
  (`string`, `number`, `boolean`, `date` as `YYYY-MM-DD`), required, default
  and description. Rows: stable id, label and typed values. Validation is
  shared by the API and the editor: wrong types, unknown columns, duplicate
  names or row ids and missing required values (without default) answer 400.
- `PUT /test-cases/:id/parameters` replaces the whole definition and bumps
  the case version; `version` makes a stale editor fail with 409. Edits lock
  the case row. Audited.
- Expansion: including a case with a dataset in a run creates one execution
  per row with the resolved values (defaults applied) and the parameter
  definition in the snapshot. Each execution has its own append-only results.
- Filters on `GET /test-runs/:id/cases`: `testCaseId`, `datasetRowId` and
  `parameterized=true|false`.
- Plans and cycles count a parameterized case once, with the worst status of
  its rows in the newest executed run.
- CSV: `GET /test-cases/:id/dataset/export.csv` (`data.export`) writes `_id`,
  `_label` and one column per parameter; `POST /test-cases/:id/dataset/import`
  (`test_design.import`) types every cell, rejects the whole file on the first
  bad line and keeps row ids, so export → import is a round trip.
- Web: parameters and dataset editor on the case page (CSV import/export
  included); the run page shows the row label, the values used, the values
  next to the latest result, and a dataset-row filter.

## S7-F4 — Test Case Versioning

**Status:** completed.

- 1 migration: `test_case_versions` (append-only for the app, RLS, composite
  `projectId` foreign key) holds an immutable copy of title, description,
  preconditions, expected result, type, priority, steps, parameters and
  dataset, with author, timestamp, optional reason and `restoredFromVersion`.
  `test_run_cases`, `test_results`, `test_plan_scope_items` and
  `test_cycle_scope_items` gain `testCaseVersionId`; results also get
  `caseVersion`. Insert triggers fill them on every write path, and a deferred
  constraint trigger records the version of any case created or bumped
  outside the service (imports, seeds, scripts).
- Backfill: every case gets its current version; older executed versions are
  recovered from run snapshots (without description and dataset, which the
  snapshot never stored).
- Only content creates a version; status, tags, section, estimate and custom
  fields change in place. Saving identical steps is not a version. Every edit
  locks the case row and accepts `version` (409 when stale) and
  `changeReason`.
- API: `GET /test-cases/:id/versions`, `GET /test-cases/:id/versions/:version`,
  `GET /test-cases/:id/versions/diff?from=&to=` (`test_design.read`) and
  `POST /test-cases/:id/versions/:version/restore` (`test_design.write`),
  which copies the old content into a new version and is audited as
  `restore`. A deleted case answers 404; its versions and executions stay.
- Runs, results, plan and cycle progress show the exact version; the
  traceability matrix keeps linking the logical case and adds
  `lastExecutedVersion`.
- Web: version history on the case page (author, date, reason, view, compare,
  restore with reason), change reason on save, executed version on runs and
  results with a link to that version, version column in plan and cycle cases
  and in the traceability matrix.

## S7-F5 — Exploratory Testing

**Status:** completed.

- 1 migration: `exploratory_sessions` (title, charter, owner, status,
  optional environment, release, test plan and test cycle, timebox, notes,
  risks, link/attachment metadata, start/pause/end and active duration,
  `version`), `exploratory_session_events` (append-only timeline),
  `exploratory_findings` (kind, severity, optional defect) and link tables to
  work items and defects. Composite `projectId` foreign keys, RLS on all;
  `defects` gains a unique `(id, projectId)`.
- Lifecycle: `planned` → `active` ⇄ `paused` → `completed` → `archived`;
  planned, active and paused can be cancelled, planned can be archived.
  Invalid moves answer 422. A tester runs one active session per project
  (partial unique index, 409).
- Immutability: triggers refuse any change to a completed or cancelled
  session except archiving, any change to an archived one, and findings,
  notes or links outside an open session. The API answers 409 first.
- Findings are recorded while the session is active or paused; one can
  become a new defect (`defects.create`, severity copied, environment name,
  audited) or point at an existing defect of the same project, once.
- Metrics, derived on read: active duration (pauses excluded), findings by
  kind and severity, defects created, defects related, notes.
- API `/exploratory-sessions`: list (filters), create, view, edit, start,
  pause, resume, complete, cancel, archive, notes, findings, finding → defect,
  finding ↔ defect, work item and defect links. Reading `testruns.read`;
  running and recording `testruns.execute`; cancel and archive
  `testruns.manage`.
- Web: Exploratory testing page (filters, new session) and session page
  (actions, notes, risks, links, findings, defects, work items, timeline,
  metrics).

## S7-F6 — Flaky Test Detection

**Status:** completed.

- 1 migration `20270425100000_flaky_test_detection`: `test_case_flaky_marks`
  (append-only manual marks: `flaky`, `not_flaky`, `cleared`, with reason,
  author and time; composite `(testCaseId, projectId)` foreign key; RLS;
  `UPDATE`/`DELETE` revoked from `qaflow_app`) and an index
  `test_run_cases(organizationId, testCaseId)` for the window query. No
  derived state is stored.
- Rules (constants in `packages/shared/src/flaky/flaky.contracts.ts`, no
  environment variable):
  - **Signal:** only `passed` and `failed` results. `blocked`, `skipped` and
    `untested` say nothing about the test and are ignored.
  - **Window:** the latest **20** signal results of the test case, over runs
    that are not deleted, manual and automated alike (a run is automated
    when an ingestion report created it). Deleted test cases are left out.
  - **Minimum:** fewer than **5** signal results → `insufficient_data`,
    never flaky.
  - **Comparisons and flips:** each result is compared with the previous one
    of the same dataset row (`iterationKey`) and the same case version. A
    flip is a comparison whose outcome differs. Outcome changes across a
    version change are explained by the edit and are not compared; dataset
    rows never compare with each other. `flipRate = flips / comparisons`.
  - **Classification**, in this order:
    1. `insufficient_data`: fewer than 5 results;
    2. `stable`: no failure;
    3. `flaky`: at least **2** flips and a flip rate of at least **0.25**;
    4. `failing` (stable failure): the last **3** results of the case, or of
       one dataset row, failed;
    5. `stable`: at most one flip and the last result passed (a fix);
    6. `suspect`: any other mix of passes and failures.
  - **Manual marks:** the newest mark is current. `flaky` always reads
    flaky (confirmed). `not_flaky` turns a detected `flaky` or `suspect` into
    `stable` (dismissed) until a flip happens after the mark. `cleared`
    removes the effect. The detected status is always returned too.
  - **Recalculation:** on every read, from the results at that moment. A new
    manual result, an ingestion or a deleted run changes the status at once;
    there is no job, cache or stored status to drift.
- API `/flaky-tests`: list (filters `status`, `source=all|manual|automation`,
  `suiteId`, `q`, `marked`; sort `status|flipRate|failRate|executions|
lastExecutedAt|key`, `order`), detail with rules, history (result, run,
  run case, source, version, dataset row, flip) and mark history, and
  `POST /flaky-tests/:testCaseId/marks`. Reading `testruns.read`; marking
  `test_design.write` (audited). A case of another tenant, of a hidden
  project or deleted answers 404.
- Web: Flaky tests page (filters, sorting, metrics) and a case stability
  page (rules, metrics, source filter, history linked to runs, marks).

## Login findings (between S7-F6 and S7-F7)

- **Show/hide password:** `PasswordField` in `packages/ui` (login, register,
  reset). Only `type` changes; the toggle is a `<button type="button">` with
  `aria-label` "Show password"/"Hide password", `aria-pressed` and
  `aria-controls`.
- **Password recovery:** migration `20270502100000_password_reset`
  (`password_reset_tokens`, account level like `sessions`, no RLS; enum values
  `NotificationType.password_reset` and `AuditAction.password_reset`).
  - `POST /auth/password/forgot` always answers 202 `{ accepted: true }`. A
    token is 32 random bytes (base64url); only its SHA-256 is stored. It
    expires in 30 minutes, works once, and a newer request invalidates older
    ones. At most 3 links per account per 15 minutes (extra requests are
    silently dropped). Both routes share the per-IP auth rate limit
    (`AUTH_RATE_LIMIT_MAX`).
  - The email goes through the notifications ledger (organization `null`, not
    opt-out). With `EMAIL_PROVIDER=mock` and `NODE_ENV` other than
    `production`, the response also carries `mockResetUrl` (or `null`) so the
    flow can be finished without a mailbox, as the invitation link is shown to
    the inviter. Production never returns it.
  - `POST /auth/password/reset` spends the token with a guarded `updateMany`
    (single use, also under concurrency), sets the password, clears the
    lockout counters, invalidates other links, revokes every session
    (`revokedReason = 'password_reset'`), audits both steps and sends the
    "password changed" email. A spent, expired, superseded or unknown token
    answers 400 with one message.
  - Web: "Forgot password?" on Login, `/forgot-password`, `/reset-password`
    (the token is removed from the address bar on load).
- **i18n:** `apps/web/src/i18n` (provider, `t()`, catalogs `en` and `es`,
  fallback to English, choice stored in `localStorage` `qaflow.locale`,
  `<html lang>` follows it). Selector in the app header and on every public
  auth screen. Translated: Login (incl. MFA step), Register, password
  recovery, main navigation and header. Pending screens: see
  `docs/frontend-architecture.md` § Internationalization.
- **Project key:** `ProjectsPage` validates with the shared `projectKeySchema`
  while typing and shows `PROJECT_KEY_RULE` ("2 to 8 uppercase letters or
  digits, starting with a letter.") as hint and error; Create project stays
  disabled until Name and Key are valid. The API keeps the same schema.

## Web i18n completion (between S7-F6 and S7-F7)

- Every product screen and shared component uses `t()` keys with English
  and Spanish catalogs split by screen (`apps/web/src/i18n/messages/<locale>/`).
  No page is duplicated and no screen branches on the language.
- Domain values go through `humanize()` → `valueLabel()` (`value.<raw>`).
- `packages/ui` defaults (`DataState`, `PasswordField`) come from
  `UiStringsProvider`, filled by `I18nProvider`.
- Shared Zod messages shown by the Web are mapped centrally in
  `i18n/validation.ts`. The project key rule is a catalog key
  (`projects.keyRule`); the API keeps `PROJECT_KEY_RULE`.
- API error messages stay English (debt 69). No API, migration or
  environment change.

## S7-F7 — QA Metrics Dashboard

**Status:** completed.

A per-project page that consolidates the QA data that already exists. Nothing
is stored: every number is computed on read from the same tables (and, where
one exists, the same function) that feed the plan, cycle, run, defect,
exploratory and flaky screens. Route: `GET /projects/:projectId/qa-metrics`,
permission `analytics.read` (the dashboards permission), `@ProjectScoped`, so a
hidden project answers 404 and a project-level revoke 403.

### Filters

- **Window** `from`/`to`/`bucket`: same rules as the analytics dashboards
  (default last 30 days, at most 366 days, bucket sized to the window).
- **Test plan / Test cycle / Release / Environment** (ids of the project; an id
  of another project or tenant answers 404). They narrow the runs in scope:
  - plan: runs attached to the plan (`test_plan_runs`) or to one of its cycles;
  - cycle: runs attached to the cycle (`test_cycle_runs`);
  - release: runs with that `releaseId`;
  - environment: runs whose free-text `environment` equals the environment
    name (case-insensitive) or that belong to a cycle in that environment.
    The same filters narrow plans, cycles and exploratory sessions by their own
    `releaseId`, `environmentId`, `testPlanId` and `testCycleId`.

### KPIs and how each is computed

- **Runs in scope:** non-deleted, non-aborted runs created before `to` and not
  completed before `from` (the analytics definition), after the filters.
- **Execution** (`executionKpis`, shared with the analytics dashboard): the
  latest status of every run case in scope. `planned` = run cases;
  `executed` = not `untested`; `pending` = `untested`; verdicts = passed +
  failed + blocked; pass/fail/blocked rate = each / verdicts; progress =
  executed / planned.
- **Minimum sample:** rates are `null` (shown as "not enough data") while the
  scope has fewer than 5 verdicts (`QA_METRICS_MIN_VERDICTS`); counts are
  always shown.
- **Trend:** per bucket, every result recorded (`test_results.executedAt`) on
  runs in scope: passed, failed, blocked and pass rate (null for a bucket with
  no verdicts).
- **Plan and cycle progress:** the existing plan and cycle progress
  (`computePlanProgress` over the frozen or live scope) for the plans and
  cycles alive in the window, at most 20 of each, newest first.
- **Open defects by severity:** non-deleted defects in an open status
  (`open`, `triaged`, `in_progress`, `reopened`). Without a plan, cycle,
  release or environment filter: every open defect of the project; with one:
  only defects raised from a run in scope.
- **Defect density:** defects raised from runs in scope during the window /
  executed run cases, shown only with at least 20 executed run cases
  (`QA_METRICS_MIN_EXECUTED_FOR_DENSITY`); otherwise `null`.
- **Flaky tests:** counts by effective status (detected status plus the
  current manual mark) with the S7-F6 rules over each case's newest 20
  results. Flaky detection is per test case over its own window, so it does not
  follow the time window or the run filters.
- **Flaky evolution:** at the end of each bucket, the number of cases whose
  detected status (S7-F6 rules over the newest 20 results before that instant,
  without manual marks) is `flaky`, `suspect` or `failing`.
- **Exploratory:** sessions alive in the window (created before `to`, not
  ended before `from`) after the filters: count by status, total active
  duration of ended sessions, findings by kind and severity, and defects
  created from findings.

### Isolation

Every statement filters by `organizationId` and the authorized `projectId` and
runs inside a tenant transaction, so RLS applies under `qaflow_app`.

## S7-F8 — Release Readiness Report

**Status:** completed.

**Goal:** one release-scoped answer to "can we ship?", derived on every read
from the QA evidence that already exists, with the reason behind it. Nothing
is stored: the report is recomputed from quality gates, release execution,
plans and cycles, defects, traceability, flaky detection and exploratory
testing.

### API

`GET /api/v1/releases/:id/readiness` — project-scoped (`@ProjectScoped()`),
permission `analytics.read`. The release is loaded through
`ReleasesService.get()`, so a release of another organization or project (or
a project whose `analytics.read` was revoked) answers 404/403 exactly like
the other release routes. The project is resolved from the release, never
from a client-supplied id.

The response (`ReleaseReadinessView` in `packages/shared`) carries:
`release`, `project`, `decision`, `reasons`, `blockers`, `warnings`,
`metrics` (quality gates, execution, plans, cycles, defects, requirements,
flaky, exploratory), `thresholds` and `computedAt`. Each reason has a stable
`code`, the `source` it comes from (`quality_gates`, `execution`, `defects`,
`test_cycles`, `test_plans`, `coverage`, `review`, `flaky`, `exploratory`), a
`severity` (`blocker`, `warning`, `info`), a `count`, an English `message`
(for example `2 blocker/critical defects remain open.`) and the linked
`items` (id + label) that caused it. The Web translates by `code`.

### Sources reused

| Evidence       | Source of truth                                                                  |
| -------------- | -------------------------------------------------------------------------------- |
| Quality gates  | `QualityGatesService.evaluate(releaseId)` (default environment)                  |
| Execution      | `ReleasesService.summary()` → `executionKpis()`, `sampledRates()`                |
| Plans / cycles | plans/cycles with `releaseId`, `TestPlansService/TestCyclesService.progress()`   |
| Defects        | non-deleted defects raised from runs of the release                              |
| Coverage       | `CoverageGapsService.forRelease()` (since the S7-F11 debt fix; was traceability) |
| Flaky tests    | `FlakyService.views()` (S7-F6 rules + manual marks) for release cases            |
| Exploratory    | sessions with `releaseId` and their findings                                     |

### Decision rules (`decideReadiness()`, deterministic)

Thresholds: `READINESS_MIN_VERDICTS = 5` (= `QA_METRICS_MIN_VERDICTS`) and
`READINESS_MAX_FAILED_RATE = 10` (%). Rates are `null` below 5 verdicts.

**Blockers** (any one → `NO-GO`):

1. `required_gate_failed` — a required quality gate evaluates to `failed`.
2. `critical_defects_open` — an open (`open`, `triaged`, `in_progress`,
   `reopened`) defect with severity `blocker` or `critical`.
3. `failed_rate_above_threshold` — failed rate > 10% (only with ≥ 5 verdicts).
4. `cycle_incomplete` — a release cycle still `planned` or `active`.

**Warnings** (no blocker, ≥ 5 verdicts, any one → `GO WITH RISKS`):

`required_gate_pending`, `optional_gate_failed`, `high_defects_open` (open
`major`), `defects_reopened`, `tests_failed` (failed rate ≤ 10%),
`tests_blocked`, `executions_pending` (untested run cases),
the coverage gaps of the release (`requirement_uncovered`,
`work_item_uncovered`, `covered_not_executed`, `coverage_failing`,
`high_risk_*`, accepted gaps as `coverage_gaps_accepted`; see the S7-F11 debt
fix, which replaced the original `requirements_*` codes),
`flaky_tests` (effective status `flaky`, `suspect` or `failing`; a dismissed
mark removes the case), `plan_incomplete` (plan `draft` or `active`),
`exploratory_incomplete` (session `planned`, `active` or `paused`),
`findings_open` (bug finding without a defect).

**Order:**

1. any blocker → `NO-GO` (blockers win even with too few verdicts);
2. fewer than 5 verdicts → `INSUFFICIENT DATA` (`not_enough_verdicts`);
3. any warning → `GO WITH RISKS`;
4. otherwise → `GO` (`all_checks_passed`).

### Web

Release Detail shows a "Release readiness" section (users with
`analytics.read`): decision badge, executive summary, blockers, warnings,
quality gates table, execution, plan/cycle progress, defects by severity,
requirements coverage, flaky tests and exploratory testing, in English and
Spanish. `/print/releases/:releaseId/readiness` is the printable report
(release, project, generation date, decision, reasons, KPIs, blockers,
warnings) using the existing print toolbar.

### Tests

- Shared: `release-readiness.contracts.test.ts` (every rule and the order).
- Integration: `release-readiness.int-spec.ts` (empty release, < 5 verdicts,
  GO, NO-GO by critical defects and failed rate, required vs optional gate,
  incomplete cycle, risks, other tenant 404, revoked permission 403).
- Web: `ReleaseReadiness.test.tsx` (EN/ES, sample threshold, printable).
- E2E: `release-readiness.e2e.spec.ts`.

No migration, no new environment variable.

## S7-F9 — Risk-Based Testing

**Status:** completed.

**Goal:** give requirements, work items and test cases an explainable risk
score so QA executes the riskiest items first, and surface high/critical items
that have no tests or were not executed — in plans, cycles, QA metrics and
release readiness.

### Scope

- Manual inputs per item: impact (1–4), probability (1–4), manual level
  (`low`, `medium`, `high`, `critical`) and a rationale. Stored in
  `risk_assessments` (one row per project + entity type + entity id; RLS,
  no DELETE grant for `qaflow_app`). The score itself is never stored.
- Derived factors from data that already exists: priority (default impact),
  defect history, open defect severity, test coverage, latest results,
  flaky/suspect status (S7-F6, manual marks respected) and recent change.
- Testing priority `P1`–`P4` derived from the effective level.
- Filters (`entityType`, exact `level`, `minLevel`, `priority`, `q`) and sort
  (`score` or `key`, `asc`/`desc`).
- Integration: Requirement, Work Item and Test Case detail panels, a `/risk`
  ranking page, Test Plan and Test Cycle risk coverage, QA Metrics summary,
  Release Readiness reasons and metrics.

### Score (`computeRisk()` in `packages/shared/src/risk/risk.contracts.ts`)

Deterministic and capped at 100. Every factor returns `points`, `max`, the
raw `values` and an English `reason`; the Web translates from `code` +
`values`.

| Factor (`code`)        | Max | Rule                                                                                                                   |
| ---------------------- | --: | ---------------------------------------------------------------------------------------------------------------------- |
| `impact_probability`   |  40 | `round(impact × probability / 16 × 40)`; impact defaults from priority (low 1 … critical 4), probability defaults to 2 |
| `defect_history`       |  10 | `min(defects raised in the last 90 days, 5) × 2`                                                                       |
| `open_defect_severity` |  15 | worst open defect (`open`, `triaged`, `in_progress`, `reopened`): blocker/critical 15, major 8, minor 3, trivial 1     |
| `coverage`             |  10 | requirement or work item with no linked test case: 10 (never for a test case)                                          |
| `recent_results`       |  10 | any latest result `failed`: 10; else any `blocked`: 5                                                                  |
| `flaky`                |  10 | any linked case `flaky`/`failing`: 10; else any `suspect`: 5                                                           |
| `recent_change`        |   5 | item updated in the last 14 days: 5                                                                                    |

Defects, results and flaky status come from the item's linked cases: a test
case uses itself, a requirement its traceability links, a work item the cases
of the requirements it implements.

**Level:** score ≥ 70 `critical`, ≥ 45 `high`, ≥ 20 `medium`, else `low`.
A manual level replaces the effective `level` and `priority` but never the
score or `computedLevel`, so both stay visible.

**Priority:** critical `P1`, high `P2`, medium `P3`, low `P4`.

### API

Reads need `analytics.read`; writes need the new `risk.manage` (QA lead and
above by default; project overrides apply). Every route is project-scoped:
the project comes from the entity, plan or cycle, never from the client
(except `projectId` on the list/summary, which goes through
`ProjectAccessService`).

| Route                                    | Purpose                                                                |
| ---------------------------------------- | ---------------------------------------------------------------------- |
| `GET /api/v1/risk?projectId=…`           | Paginated ranking with filters and sort                                |
| `GET /api/v1/risk/summary?projectId=…`   | Counts by type and level, uncovered and unexecuted high/critical items |
| `GET /api/v1/risk/:entityType/:entityId` | Score, levels, priority, factors, assessment                           |
| `PUT /api/v1/risk/:entityType/:entityId` | Upsert manual inputs (audited `create`/`update`)                       |
| `GET /api/v1/risk/test-plans/:id`        | Plan cases by score, high/critical coverage, gaps                      |
| `GET /api/v1/risk/test-cycles/:id`       | Same for a cycle (frozen scope)                                        |

### Release Readiness rules

Items considered: requirements of the release traceability, work items
assigned to the release and cases of the release runs. "Uncovered" means a
requirement/work item with no linked case; "not executed" means a requirement
whose linked cases are all `untested` in the release, or a release case still
`untested`. The effective level (manual override included) decides.

| Code                         | Severity | Condition                        |
| ---------------------------- | -------- | -------------------------------- |
| `critical_risk_uncovered`    | blocker  | a critical item has no test case |
| `critical_risk_not_executed` | blocker  | a critical item was not executed |
| `high_risk_uncovered`        | warning  | a high item has no test case     |
| `high_risk_not_executed`     | warning  | a high item was not executed     |

Blockers keep their precedence (they win even with fewer than 5 verdicts).
The readiness metrics gain `risk: { high, critical, uncovered, notExecuted }`.

### Tests

- Shared: `risk.contracts.test.ts` (every factor, thresholds, override,
  determinism, schemas) and new readiness cases.
- Integration: `risk.int-spec.ts` (score and factors, propagation to work
  items, filters/sort, manual override + audit + `risk.manage`, no DELETE
  under RLS, plan/cycle coverage, summary, readiness warning/blocker, other
  tenant/project, revoked `analytics.read`).
- Web: `Risk.test.tsx` (factors EN/ES, override, read-only viewer, scope
  coverage, list filters).
- E2E: `risk.e2e.spec.ts` (ranking, factors, override, EN/ES).

Migration: `20270509100000_risk_based_testing`. No new environment variable.

### Debt fix (before S7-F10)

Migration `20270516100000_risk_settings_history_links` adds three tables,
all with tenant RLS.

- **Per-project configuration** (`risk_settings`, one row per project):
  factor weights (must add up to 100), level thresholds (critical > high >
  medium), defect-history and recent-change windows (1–365 days) and the
  default probability (1–4). Without a row the defaults apply: 40/10/15/10/
  10/10/5, thresholds 70/45/20, windows 90 and 14 days, probability 2.
  `GET /risk/settings?projectId=` (`analytics.read`), `PUT` (`risk.manage`,
  audited with before/after). The app role cannot delete a row.
- **Significant change** (`recent_change`, source returned in the factor):
  - requirement: a `RequirementVersion` after the first whose title,
    description, acceptance criteria or type differs from the previous one;
  - test case: a `TestCaseVersion` after the first;
  - work item: an audited update touching title, description, type or
    estimate;
  - development: a linked artifact that happened (or was linked) in the
    window.

  Status, priority, assignee, rank, sprint, release, parent, labels and
  creation do not count.

- **History and trend** (`risk_snapshots`, append-only): a point is stored
  only when an item's score, computed level or effective level changes.
  `GET /risk/:type/:id/history?days=` and `GET /risk/trend?projectId=&days=`
  (levels per day, replayed from snapshots, no recalculation).
- **Direct work item coverage** (`work_item_test_cases`):
  `GET|POST /work-items/:id/test-cases`, `DELETE …/:testCaseId`
  (`work_items.read` / `work_items.write`, audited). A work item's cases are
  its direct cases plus those of its requirements, without duplicates.
- **Plan/cycle scope:** uncovered high-risk requirements are only those
  linked to a case of the plan/cycle or implemented by a work item of its
  release.
- **EN/ES:** severities use `value.<severity>`; change sources have their
  own keys. Enums are unchanged.
- Not included: bulk editing.

## S7-F10 — Test Case Review & Approval

**Status:** completed.

**Goal:** a formal review and approval workflow for test cases, so a team can
tell which cases are ready for controlled use. The approval belongs to one
version of the case (S7-F4) and never carries over silently to a newer one.

### Scope

- A review state per case, separate from the existing `status`
  (`draft | active | deprecated`, unchanged): `reviewStatus` is `draft`,
  `in_review`, `approved` or `changes_requested`. Existing cases start as
  `draft`; execution rules do not change (unapproved cases can still be
  planned and run).
- Review rounds (`test_case_reviews`): each submission records the case
  version, the submitter, an optional note, one or more reviewers, their
  decisions (`pending | approved | changes_requested`), comments, who decided
  and when. Rounds, decisions and comments are never deleted.
- Web: review section in Test Case Detail, review-state filter and badge in
  Test Cases, review state of each case in Test Plan and Test Cycle progress,
  EN/ES.

### Lifecycle

| From                         | Action                      | To                             |
| ---------------------------- | --------------------------- | ------------------------------ |
| `draft`, `changes_requested` | submit (with reviewers)     | `in_review`                    |
| `in_review`                  | every reviewer approves     | `approved`                     |
| `in_review`                  | a reviewer requests changes | `changes_requested`            |
| `in_review`                  | submitter withdraws         | `draft`                        |
| `in_review`                  | new content version         | `draft` (round superseded)     |
| `approved`                   | new content version         | `draft` (approval invalidated) |

A content version is any change S7-F4 versions: title, description,
preconditions, expected result, type, priority, steps, parameters, dataset or
a restore. `approvedVersion` keeps the last approved version, so the UI can
say "version 5, last approved 3". `changes_requested` stays as is when the
author edits (that is the rework). Archiving keeps the current rules; an
archived case is read-only, so review actions answer 409 until it is
restored.

### Permissions and separation of duties

| Action                                        | Permission            | Default roles |
| --------------------------------------------- | --------------------- | ------------- |
| Edit the case                                 | `test_design.write`   | QA lead+      |
| Submit, re-submit, withdraw, change reviewers | `test_design.submit`  | QA lead+      |
| Comment on a review                           | `test_design.review`  | Tester+       |
| Be a reviewer; approve or request changes     | `test_design.approve` | QA lead+      |

- Reviewers must have access to the project and hold `test_design.approve`
  there; another project or tenant answers 400 (not an eligible reviewer).
- **No self-approval:** the submitter and the author of the submitted version
  cannot be reviewers, and the API rejects their decision. A project with a
  single QA lead therefore needs a second approver.
- **Unanimous:** the case is approved when every assigned reviewer approved.
  Requesting changes needs a comment and closes the round at once.
- Submit and decisions take the case `version` the user saw; a stale one
  answers 409. The case row is locked while the round changes.

### API

- `GET /test-cases/:id/reviews` — rounds with reviewers, decisions, comments.
- `GET /test-cases/:id/reviewer-candidates` — members who may review it.
- `POST /test-cases/:id/reviews` `{ reviewerIds, note?, version }` — submit.
- `PUT /test-cases/:id/reviews/current/reviewers` `{ reviewerIds }`.
- `POST /test-cases/:id/reviews/current/withdraw`.
- `POST /test-cases/:id/reviews/current/decision`
  `{ decision, comment?, version }`.
- `POST /test-cases/:id/reviews/current/comments` `{ body }`.
- `GET /test-cases?reviewStatus=…` filter; case views add `reviewStatus` and
  `approvedVersion`; plan/cycle progress rows add
  `review: { status, currentVersion, approvedVersion }`.

Audited: submit, approve, request changes, reviewer changes, withdraw and the
invalidation of an approval by a new version.

### Tests

Integration: draft → in_review, approve, request changes, re-submit, new
version invalidates the approval (edit, steps, parameters, dataset import,
restore), administrative edits keep it, history kept, no permission, reviewer
of another project/tenant, self-approval, stale version, filters, plan/cycle
progress. Web unit EN/ES and a full E2E with an author and a QA lead.

### Debt fix (before S7-F11)

Migration `20270530100000_test_case_review_policy`.

**Project policy** (`test_case_review_settings`, one row per project; no row =
defaults, so every existing project behaves exactly as before):

| Field               | Values                   | Default     |
| ------------------- | ------------------------ | ----------- |
| `reviewRequired`    | `false` / `true`         | `false`     |
| `approvalMode`      | `unanimous` / `minimum`  | `unanimous` |
| `requiredApprovals` | 1–10 (used by `minimum`) | 1           |
| `selfApproval`      | `forbidden` (only value) | `forbidden` |

`GET /test-case-review-settings?projectId=` (`test_design.read`), `PUT`
(`test_design.manage`, audited with before/after). Another tenant or a hidden
project answers 404.

**Approval rule.** Each round snapshots `approvalMode` and
`requiredApprovals` at submission; a later policy change never alters an open
round. `unanimous`: every active reviewer approves. `minimum`: N approvals
close the round, so submitting or changing reviewers needs at least N of
them (400 otherwise). Any change request still closes the round.
Self-approval is the explicit policy `forbidden`: the submitter and the
author of the submitted version can never review it, with no admin bypass.

**Enforcement** (only with `reviewRequired = true`). A case is approved only
when `reviewStatus = approved` and `approvedVersion = version`; a newer
version is not approved. Refusals answer 409 `TEST_CASE_NOT_APPROVED` with
`details: [{ path: <case key>, message }]`.

| Action                                                    | Cases checked                |
| --------------------------------------------------------- | ---------------------------- |
| Create a plan / add cases to a plan (`testCaseIds`)       | the cases added now          |
| Start a plan, refresh its frozen scope                    | the whole live scope         |
| Start a cycle                                             | the plan's frozen scope, now |
| Attach a run to a plan or cycle                           | every case of the run        |
| Add cases to a run that belongs to a plan                 | the cases added              |
| Start a run that belongs to a plan (cycle runs always do) | every case of the run        |

Not checked, for compatibility: standalone runs (not in a plan), plans and
cycles already active, links made before the policy (a plan keeps them but
cannot start until they are approved), recording results.

**Notifications** (existing ledger, outbox and preferences; new opt-out
category `test_case_reviews`, preference `testCaseReviews`, default on):
`test_case_review_requested` to each reviewer on submission or when added;
`test_case_review_changes_requested` and `test_case_review_approved` to the
submitter and the version author when the round closes. The actor is never
notified.

**Risk and readiness.** Test case risk views carry `review` (status,
versions, `approved`, `outdated`, `operational` = high/critical and not
approved). It adds **0 points**: the score and level do not change. With
`reviewRequired`, release readiness adds two **warnings** (never blockers):
`cases_not_approved` (release cases not approved at their current version)
and `high_risk_not_approved` (those among them with high/critical effective
risk); `metrics.review` is `null` when review is optional.

## S7-F11 — Coverage Gap Detection

**Status:** completed.

**Goal:** one project-level list of QA coverage gaps — requirements, work
items and risky cases without enough tests, without recent valid evidence, or
with failing evidence. It is computed on read from data other phases already
own, and never stored as a second source of truth.

### What it reuses (no duplication)

| Source                          | Used for                                            |
| ------------------------------- | --------------------------------------------------- |
| Traceability (requirement→case) | requirement coverage                                |
| Work item links (S7-F9 debt)    | direct cases plus cases inherited from requirements |
| Risk (S7-F9, `evaluate()`)      | effective risk level and score of each item         |
| Review policy (S7-F10)          | whether an unapproved case counts as coverage       |
| Results of runs                 | latest valid execution of each case                 |
| Plans, cycles, releases         | scope filters (cases in scope, runs that count)     |

### Settings (`coverage_gap_settings`, one row per project; no row = defaults)

| Field                        | Default | Meaning                                                          |
| ---------------------------- | ------- | ---------------------------------------------------------------- |
| `recentExecutionDays`        | 30      | 1–365; an execution older than this is stale                     |
| `blockedCountsAsEvidence`    | false   | `blocked` is never a pass; when false it is a failing signal     |
| `unapprovedCountsAsCoverage` | false   | only read when review is required: unapproved cases do not count |

`GET/PUT /projects/:projectId/coverage-gaps/settings`: read `analytics.read`,
write `risk.manage`, audited with before/after.

### Rules (per requirement and work item; risky test cases too)

- **Linked cases:** requirement → its traced cases; work item → its direct
  cases plus those of the requirements it implements (deduplicated).
- **Effective cases:** linked, not archived, and — when the project requires
  review and `unapprovedCountsAsCoverage` is false — approved at their
  current version.
- **Valid execution:** latest result of a case with status `passed` or
  `failed` (and `blocked` when `blockedCountsAsEvidence`), inside the scope's
  runs; recent when `executedAt` is within `recentExecutionDays`. `skipped`
  and `untested` are never evidence.

| Type                                                    | When                                                                                                      | Severity        |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | --------------- |
| `requirement_uncovered`                                 | no effective case (reason `no_cases`, `only_archived`, `only_unapproved`)                                 | medium          |
| `work_item_uncovered`                                   | same, for a work item (direct or inherited)                                                               | medium          |
| `covered_not_executed`                                  | effective cases, but none with a recent valid execution (`never_executed`, `stale`)                       | low             |
| `coverage_failing`                                      | the latest recent result of an effective case is `failed`, or `blocked` when blocked is not evidence      | high            |
| `high_risk_uncovered` / `critical_risk_uncovered`       | the uncovered gap of a high/critical item (replaces the base type)                                        | high / critical |
| `high_risk_not_executed` / `critical_risk_not_executed` | the not-executed gap of a high/critical item, or a high/critical test case without recent valid execution | high / critical |

One entity yields at most one gap per condition: the risk types replace the
base type instead of repeating it. The id is `type:entityType:entityId`.

### API

`GET /projects/:projectId/coverage-gaps` (`analytics.read`), filters: `type`,
`severity`, `entityType`, `requirementId`, `workItemId`, `riskLevel`
(minimum), `releaseId`, `testPlanId`, `testCycleId`, `environmentId`,
`status` (entity status), paginated. A release, plan or cycle limits both
the entities (traced to the release, in the plan/cycle scope) and the runs
whose results count; an environment limits the runs. Each gap returns its
id, type, severity, entity (type, id, key, title, status), project, risk
(level, score), reason (code, values, English message) and evidence (linked
and effective cases, executed cases, last execution and status, case list),
plus a summary by type and severity. Foreign or hidden projects answer 404;
a revoked `analytics.read` answers 403.

### Web

Coverage gaps page (filters, summary, table, settings card), links from
Test Plan, Test Cycle and Release detail with their filter, EN/ES.

### Tests

Shared rule tests; integration: each gap type and reason, risk escalation,
review policy and `unapprovedCountsAsCoverage`, blocked setting, recent
window, release/plan/cycle/environment filters, tenant/project isolation,
permissions, settings validation and audit; Web unit EN/ES; E2E.

### Debt fix (S7-F11 debt, `c79729f`)

Three corrections, migration `20270613100000_coverage_gap_acceptances_run_environment`:

1. **Release Readiness reuses Coverage Gaps.** `ReleaseReadinessService` calls
   `CoverageGapsService.forRelease()` (same rules, settings and acceptances as
   `GET …/coverage-gaps?releaseId=`) and no longer derives requirement or risk
   coverage itself. `ReadinessFacts.requirements` and `ReadinessFacts.risk` are
   replaced by `ReadinessFacts.coverage`; each item carries `gap` (id, type,
   severity, reason, risk level, priority, acceptance). Mapping:
   - blockers (NO-GO): `critical_risk_uncovered`, `critical_risk_not_executed`,
     `coverage_failing` of a critical-risk item;
   - warnings (GO WITH RISKS): every other gap, with the gap type as reason code
     (`high_risk_uncovered`, `high_risk_not_executed`, `coverage_failing`,
     `requirement_uncovered`, `work_item_uncovered`, `covered_not_executed`).
     The release scope covers every live requirement (as release traceability
     does), the release's work items and the cases of its runs. The old codes
     `requirements_uncovered | requirements_not_executed | requirements_failing`
     are gone; `metrics.requirements` and `metrics.risk` counts come from the gaps.
2. **Accepted gaps.** `POST /projects/:id/coverage-gaps/acceptances`
   (`risk.manage`) with `gapId`, a justification of 10–2000 characters and an
   optional `expiresAt` (future, at most 365 days). The gap must exist now;
   one active acceptance per gap (409 otherwise); `DELETE …/acceptances/:id`
   revokes and keeps the row; `GET …/acceptances` lists history. Create and
   revoke are audited; the table has RLS and the app role cannot delete rows.
   Accepted gaps stay in every list, marked with who, when, why and until when.
   In readiness, `acceptanceDegrades()` decides: `critical_risk_uncovered` and
   failing coverage of a critical item keep blocking (the acceptance is shown on
   the blocker); every other accepted gap moves to the
   `coverage_gaps_accepted` warning. An expired acceptance no longer applies.
3. **Stable environment filter.** `test_runs.environmentId` (composite FK to
   the same project's environment) is set from the run create/edit form or
   API; the free-text `environment` stays. The migration backfills only
   unambiguous same-project name matches. The coverage filter uses
   `environmentId` and the cycle's environment, never names.

## Stage 7 final summary

Stage 7 turned suites and runs into a QA management layer. Every capability is
multi-tenant (`organizationId` + RLS for the `qaflow_app` role), project-scoped
(404 for foreign or hidden resources, 403 for a project-level revoke),
audited, available in English and Spanish, and works without any external
provider.

| Capability                  | What was delivered                                                                                                                                                                         |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Test Plans                  | Plans with scope by suites, cases and filters, frozen scope with versions, lifecycle, progress and coverage, runs attached to plans.                                                       |
| Test Cycles                 | Cycles inside a plan with environment and release, lifecycle, frozen plan scope, progress per cycle.                                                                                       |
| Parameterized Testing       | Parameters and datasets on cases (versioned), one iteration per dataset row in runs, CSV import/export of datasets.                                                                        |
| Test Case Versioning        | Immutable versions on every content change, history, per-field diff, restore as a new version, run snapshots linked to versions.                                                           |
| Exploratory Testing         | Chartered, timeboxed sessions with notes, findings, timeline and metrics; findings converted into defects.                                                                                 |
| Flaky Test Detection        | Windowed detection (flaky, suspect, failing), CI results included, manual confirm/dismiss/clear marks with history.                                                                        |
| QA Metrics                  | Project dashboard: execution KPIs, rates with a minimum sample, plan/cycle progress, defects, flaky evolution, filters by plan, cycle, release and environment.                            |
| Release Readiness           | GO / GO WITH RISKS / NO-GO / INSUFFICIENT DATA from gates, execution, plans, cycles, defects, coverage gaps, review, flaky and exploratory evidence; printable view.                       |
| Risk-Based Testing          | Explainable score per requirement, work item and case; manual assessment; per-project weights and thresholds; history and trend; direct work item ↔ case links.                            |
| Test Case Review & Approval | `draft → in_review → approved` per version, reviewers, comments, history; per-project policy (`reviewRequired`, unanimous or N of M, self-approval forbidden), enforcement, notifications. |
| Coverage Gap Detection      | Gaps for requirements, work items and risky cases (uncovered, not executed, failing, risk-escalated); per-project settings; audited acceptance with expiry; single source for readiness.   |

**Per-project configuration added in Stage 7** (no row = safe defaults that
keep the previous behaviour):

| Setting                  | Table                       | Read               | Change               |
| ------------------------ | --------------------------- | ------------------ | -------------------- |
| Risk weights, thresholds | `risk_settings`             | `analytics.read`   | `risk.manage`        |
| Test case review policy  | `test_case_review_settings` | `test_design.read` | `test_design.manage` |
| Coverage gap settings    | `coverage_gap_settings`     | `analytics.read`   | `risk.manage`        |

**Migrations of Stage 7** (16, plus `20270502100000_password_reset` from the
login findings in between): `20270321100000_test_plans` …
`20270613100000_coverage_gap_acceptances_run_environment`. The repository has
44 migrations in total.

## Stage 7 consolidated technical debt

Nothing here blocks Stage 8. Details and history live in
[`technical-debt.md`](technical-debt.md) (entries 62–67 and 70–75).

**Performance and storage**

- Flaky detection, QA metrics, readiness, risk and coverage gaps are computed
  on every read; large projects need cached or incremental projections (67,
  70, 72, 73, 75).
- Readiness has no snapshot at release time; gaps have no history or trend
  (72, 75). Risk history is written on read, not by a background job (73).

**Configuration still global**

- Flaky rules, QA metrics sample sizes and readiness thresholds
  (`READINESS_MIN_VERDICTS`, `READINESS_MAX_FAILED_RATE`) are constants (67,
  70, 72).
- Readiness evaluates quality gates for the default environment only and has
  no "required" plans or cycles (72).

**Data model gaps**

- Plans and cycles have no direct requirement link (73, 75).
- Runs are not generated from plans or cycles, and a run's environment is not
  checked against its cycle's environment (62, 63).
- `test_runs.environmentId` exists since the S7-F11 debt fix, but the QA
  metrics environment filter still compares the free-text name; legacy runs
  without an unambiguous match keep only the text (70, 75).
- Recovered test case versions from before S7-F4 are partial; version diff is
  per field and per step position (65).
- Parameters are not interpolated into steps; ingestion ignores datasets (64).
- Exploratory attachments are metadata only; findings cannot be edited (66).

**Workflow limits**

- Review: no self-approval exception, no threaded or editable comments, no
  bulk submit/approve, exports/imports ignore review state, any version
  invalidates the approval, standalone runs are not controlled, no required
  reviewers or reminders (74).
- Risk: test case versions are not diffed for relevance, any development
  artifact counts as a change, no bulk editing of risk inputs (73).
- Coverage gaps: acceptance is lost when a gap changes type, no admin override
  for critical uncovered gaps, no expiry reminders, no notification when a gap
  appears (75).
- Flaky marks have no optimistic locking; retries inside a run count as
  separate results (67).

**i18n**

- API messages are English; the Web translates by error and reason codes (69,
  75).
