# 0028 — One versioned quality configuration row per project

Status: accepted
Date: 2027-07-04
Related: [0026](0026-incremental-projections-snapshot-marks.md),
[0027](0027-historical-snapshots-and-trends.md)

## Context

After Stage 7 the numbers that decide readiness, flaky status and QA metrics
were global constants (`READINESS_MIN_VERDICTS`, `READINESS_MAX_FAILED_RATE`,
`FLAKY_*`, `QA_METRICS_*`), readiness had no notion of a required plan or an
optional cycle, and gates were evaluated without an environment (debts 67, 70,
72). Risk, coverage gap and review policy already had per-project tables.
S8-F2 snapshots must record what a decision was made with.

## Decision

- **One row per project, one JSONB document.** `project_quality_settings`
  stores `config = { readiness, flaky, qaMetrics }`, a `version`,
  `updatedById` and timestamps. JSONB instead of one column per number: the
  document is validated as a whole by one shared Zod schema (ranges and
  cross-field rules such as `minExecutions ≤ window`), read tolerantly
  section by section, and copied verbatim into snapshots.
- **No row means defaults, version 0.** The defaults are the former
  constants, so existing projects keep their behaviour without a backfill.
- **Existing settings stay where they are.** Risk, coverage gap and review
  settings already have tables, permissions and audit; merging them would
  rewrite three working features for no behavioural gain. The Web page
  groups them; snapshots store each one.
- **Optimistic concurrency on `version`.** `PUT` carries the version the
  editor read; a compare-and-set update (or the unique project index on the
  first save) turns a lost update into `409`.
- **Pure functions take settings as parameters** with the old constants as
  defaults (`decideReadiness`, `analyzeFlakiness`, `sampledRates`,
  `defectDensity`, `resolveAnalyticsPeriod`); the API loads the configuration
  once per request and passes the same values to live and projected paths.
- **Severities can only go up.** Ten warning rules can become blockers;
  safety blockers (failed required gate, blocker/critical defect, failed
  rate, required plan/cycle, critical coverage gap) cannot become warnings.
- **Plans and cycles carry `readinessRequired`** (plans `false`, cycles
  `true` = previous behaviour). It is an attribute of the plan/cycle, edited
  with its own permission, not a list in the settings document, so archiving
  or deleting a plan needs no settings clean-up.
- **A configured gate environment that disappears blocks** readiness
  (`gate_environment_unavailable`) instead of silently evaluating another
  environment.
- **Permissions:** read `analytics.read`, change `risk.manage` (the owner of
  the other quality settings).

## Consequences

- Readiness snapshots move to schema version 2 (`settings.quality`,
  `view.configuration`); schema 1 snapshots read as "not recorded".
- A settings write fires the S8-F1 dirty-mark trigger, so projections and the
  history worker pick up the change; quality points change fingerprint.
- Live views always use the current version; history keeps what was used.
