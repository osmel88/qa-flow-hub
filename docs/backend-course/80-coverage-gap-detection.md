# 80 — Coverage gap detection (S7-F11)

This chapter explains how the API answers "where is our testing thin?" for a
whole project without storing a second copy of coverage. The rules are in
`docs/stage-7-roadmap.md` § S7-F11; keep it open alongside.

## 1. Derived on read, not persisted

A gap is a fact about other data: a requirement has no effective case, a
case has no recent valid result. Persisting gaps would mean keeping them in
sync with traceability links, archives, reviews, runs and risk. Instead the
endpoint reads that data and evaluates it on each request. The only new table
is `coverage_gap_settings` (one row per project, organization RLS, the app
role cannot delete it). No row means the defaults, so existing projects need
no backfill.

## 2. One pure rule function

`evaluateCoverage()` in `packages/shared/src/coverage-gaps/` receives facts
(`archived`, `approved`, latest result per case), the effective risk level,
whether review is required and the settings, and returns the gaps. Because it
has no I/O it is unit-tested directly; the service only gathers the facts.

- **Effective case:** not archived and, when review is required and
  `unapprovedCountsAsCoverage` is false, approved at its current version
  (`isApprovedVersion()` from S7-F10).
- **Valid evidence:** `passed` or `failed`, plus `blocked` when
  `blockedCountsAsEvidence`; `skipped` and `untested` never count.
- **Recent:** executed within `recentExecutionDays`.
- **Escalation:** a high/critical risk replaces `requirement_uncovered`,
  `work_item_uncovered` or `covered_not_executed` with the risk type, so one
  condition yields one gap. Test cases only produce risk gaps.

The stable id `type:entityType:entityId` lets a client keep selection or
compare two reads without a database id.

## 3. Reusing other phases

| Need                    | Source                                           |
| ----------------------- | ------------------------------------------------ |
| Requirement → cases     | traceability links                               |
| Work item → cases       | direct links + cases of implemented requirements |
| Risk level and score    | `RiskService.evaluate()` (S7-F9)                 |
| Review required         | `TestCaseReviewPolicyService.policy()` (S7-F10)  |
| Scope of a plan / cycle | plan cases or frozen scope, cycle scope          |

The service never recomputes risk or approval on its own; when those rules
change, gaps follow.

## 4. Scope filters

A release limits runs to the release's runs and entities to cases executed
there plus work items of the release. A plan or cycle limits entities to its
case scope and runs to its attached runs. An environment limits runs only
(by run environment name or cycle environment). Filters on another
project's release, plan, cycle or environment answer 404, so ids never leak.

## 5. Tenant safety

Every query goes through `CoverageGapsRepository`, a `TenantAwareRepository`
whose `scope()` adds `organizationId`; RLS in PostgreSQL is the second
line. The integration suite runs as `qaflow_app`, so a missing scope would
return nothing instead of another tenant's rows.

## 6. Exercises

1. Add a `waived` state with a rationale: which table would you add, and how
   would the stable id help?
2. Measure the endpoint on a project with 5 000 cases and sketch an
   incremental projection.
3. Make Release Readiness reuse `evaluateCoverage()` instead of its own
   requirement coverage rule.

## Debt fix: one source of truth, accepted gaps and stable environments

**Why readiness must not re-derive coverage.** Two implementations of "is this
requirement covered?" drift: one learns about archived cases or the review
policy, the other does not, and the release page contradicts the gaps page.
The fix is structural: `CoverageGapsModule` exports `CoverageGapsService`,
`ReleasesModule` imports it, and `ReleaseReadinessService` maps each gap to a
`ReadinessLink` with a `gap` reference. The pure function `coverageReasons()`
in the shared package turns gaps into blockers and warnings, so the mapping is
unit-tested without a database. The integration test "feeds Release Readiness
with exactly the release coverage gaps" compares both lists id by id after
each change of risk and settings: if anyone adds a rule to only one side, it
fails.

**Accepting without hiding.** An acceptance is a row, not a flag on a derived
object: gaps are computed on read, so the acceptance is joined by the stable
gap id. Rows are revoked, never deleted (`REVOKE DELETE` for the app role) and
a partial unique index (`WHERE "revokedAt" IS NULL`) allows one active
acceptance per gap. Expiry is evaluated on read, so nothing needs a scheduler.
The policy that decides whether an acceptance may turn a blocker into a
warning (`acceptanceDegrades()`) lives in the shared package, next to the
readiness rules, so the API and the Web agree.

**From names to ids with a safe backfill.** Adding `environmentId` is easy;
filling it for old rows is where data gets corrupted. The migration only links
a run when its text matches exactly one live environment of the same project,
and the composite foreign key `(environmentId, projectId)` makes a cross-project
link impossible in the database. Ambiguous rows keep their text and are
documented as debt instead of being guessed.
