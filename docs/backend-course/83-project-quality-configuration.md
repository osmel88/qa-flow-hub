# 83 — Project quality configuration

> S8-F3. Code: `packages/shared/src/quality-settings/`,
> `apps/api/src/modules/quality-settings/`, the readiness, flaky and QA
> metrics services, `apps/web/src/pages/QualitySettingsPage.tsx`.
> Decision record: ADR 0028.

## 1. The problem: constants that are really policy

Until Stage 7, "how many verdicts before readiness may say GO" was
`READINESS_MIN_VERDICTS = 5` in shared code. That is a policy decision, and
different projects legitimately want different policies: a payment service
may tolerate 0 % failures, an internal tool 15 %. Moving such a number into
configuration is easy; doing it without breaking existing projects, without
letting the past silently change and without races between two editors is the
interesting part.

## 2. The shape of the configuration

```ts
interface ProjectQualityConfig {
  readiness: { minVerdicts; maxFailedRate; gateEnvironmentId; severities };
  flaky: { window; minExecutions; minFlips; minFlipRate; failingTail };
  qaMetrics: { minVerdicts; minExecutedForDensity; defaultWindowDays };
}
```

It is stored as one JSONB document in `project_quality_settings.config`,
with `version`, `updatedById`, `createdAt` and `updatedAt` as real columns.
Why JSONB rather than eleven columns?

- The document is validated as a whole: the flaky rules have cross-field
  constraints (`minExecutions ≤ window`, `minFlips < window`) that a single
  Zod `superRefine` expresses better than column `CHECK`s.
- Snapshots copy the document verbatim; there is no mapping layer to forget a
  field in.
- Adding a rule later needs no migration: `readQualityConfig()` reads each
  section tolerantly and fills a missing severity with `warning`.

The cost: the database does not enforce the ranges. The API is the only
writer (the app role cannot delete, RLS limits rows to the tenant) and always
validates with `projectQualityConfigSchema`, the same schema the Web form
mirrors.

## 3. Defaults without a backfill

A project without a row is "version 0" and gets
`DEFAULT_PROJECT_QUALITY_CONFIG`, which is built from the old constants. So
the migration creates an empty table, and every existing test that never
heard of the settings keeps passing — that is the compatibility proof.

The same idea applies to the two new columns:
`test_plans.readinessRequired DEFAULT false` and
`test_cycles.readinessRequired DEFAULT true` encode exactly what readiness
did before (open plans warned, open cycles blocked).

## 4. Pure functions take settings as parameters

```ts
decideReadiness(facts, (settings = DEFAULT_READINESS_SETTINGS));
analyzeFlakiness(samples, (rules = DEFAULT_FLAKY_RULES));
sampledRates(kpis, (minVerdicts = QA_METRICS_MIN_VERDICTS));
defectDensity(defects, executed, (minExecuted = QA_METRICS_MIN_EXECUTED_FOR_DENSITY));
```

The functions stay pure and keep their unit tests; only the source of the
numbers moves. The services load the configuration once
(`QualitySettingsService.inForce(projectId)`) and pass it down — including to
the SQL that limits flaky samples to the newest `window` results, so the
live path and the S8-F1 projections see the same window.

## 5. Severities that only go up

The readiness rules split in two:

- **Safety blockers**: a failed required gate, an open blocker/critical
  defect, a failed rate above the threshold, an unfinished required plan or
  cycle, a critical coverage gap, a missing gate environment. They always
  block.
- **Ten warning rules** (`tests_blocked`, `flaky_tests`, …) default to
  `warning` and can be raised to `blocker`.

Allowing a project to _lower_ a blocker would let a configuration turn a
release with open critical defects into GO. Making the asymmetry part of the
type (`READINESS_CONFIGURABLE_REASONS`) means the UI cannot even offer it.

## 6. Optimistic concurrency

Two QA leads edit the page at the same time. Without a guard the second save
silently overwrites the first. The `PUT` body carries the `version` the
editor read:

```ts
const { count } = await tx.projectQualitySetting.updateMany({
  where: { organizationId, projectId, version: expected },
  data: { config, updatedById, version: { increment: 1 } },
});
if (count === 0) throw new ConflictError(...); // 409
```

The first save (version 0 → 1) is an `INSERT`; two concurrent first saves
collide on the unique `projectId` index (`P2002`), which is also turned into 409. No row lock is needed: the compare-and-set is the lock.

## 7. Audit

Each change writes one audit row with the version before/after, the list of
changed paths (`flaky.window`, `readiness.severities.tests_blocked`) and the
full before and after documents. The summary line is readable in the audit
screen; the JSON answers "who allowed 30 % failures, and when?".

## 8. History must not move

S8-F2 snapshots froze the readiness view. S8-F3 adds what it was decided
with: `settings.quality = { version, config }` and
`view.configuration = { version, customized, thresholds, gate environment,
severities }`. The snapshot schema version goes from 1 to 2; old snapshots
read `configuration: null` and the Web says "not recorded". Because the
snapshot stores a copy, a later `PUT` cannot change it — the integration test
saves three versions around a manual capture and a publication and checks
each snapshot keeps its own.

## 9. Gate environment and archived data

Readiness now evaluates quality gates for one configured environment. If that
environment is archived or deleted later, readiness does not fall back to
"no environment" (which would be a different, silently weaker evaluation): it
reports the blocker `gate_environment_unavailable` until someone picks
another one.

## 10. Permissions and isolation

- `GET` needs `analytics.read`, `PUT` needs `risk.manage`, as for the other
  quality settings; `readinessRequired` follows the plan/cycle edit
  permission.
- Another tenant or a project the member cannot see answers 404; a project
  revoke answers 403; a gate environment of another project is a 400.
- RLS on `organizationId`, no `DELETE` for the app role, and the S8-F1
  trigger marks the project dirty on every settings write.

## Exercises

1. Add a configurable rule: make `cases_not_approved` raisable to a blocker.
   Which lists, schemas and translations change? Why do stored rows still
   read correctly?
2. Write a test proving that lowering `flaky.window` changes the SQL sample
   limit, not only the classifier.
3. Sketch per-release overrides: where would they live, and how would the
   snapshot record them?
