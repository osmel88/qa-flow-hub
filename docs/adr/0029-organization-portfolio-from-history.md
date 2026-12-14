# 0029 — Organization portfolio read from history points, with explicit rules

Status: accepted
Date: 2027-07-11
Related: [0026](0026-incremental-projections-snapshot-marks.md),
[0027](0027-historical-snapshots-and-trends.md),
[0028](0028-project-quality-configuration.md)

## Context

S8-F4 adds a portfolio view across the projects a person may analyse:
readiness, coverage gaps, risk, flaky tests, defects, releases and trends.
Computing those live means running the gap, risk, flaky and readiness
pipelines once per project — the opposite of the S8-F6 budget (p95 ≤ 800 ms
for the organization dashboard). Visibility rules must also hold: a hidden
project contributes nothing, not even to totals.

## Decision

1. **Source of the project metrics: the latest S8-F2 quality point.** The
   history worker already computes gaps, risk, flaky, pass rate and defects
   per project (through the S8-F1 projections) with the configuration in
   force (S8-F3) and stores a point when they change. The portfolio reads the
   latest point of every project with one `DISTINCT ON` query. Only open
   defect counts are live (one `GROUP BY`).
2. **Readiness = latest snapshot of the current release.** The current
   release is the next open one by target date, otherwise the last
   published one. No snapshot is reported as "not captured", never as a
   decision computed on the fly.
3. **Fixed number of batched queries**, each taking the whole authorized id
   list (`projectId = ANY(...)`): projects, latest points, worker states,
   defects, releases, latest snapshots, last activity, range points and
   range snapshots. The count does not depend on the number of projects.
4. **Missing data is typed** (`Measured<T>`: value, insufficient data with
   sample/required, unavailable with a reason) so neither the Web nor the CSV
   can turn "not tracked yet" into 0.
5. **Health is a rule list, not a score** (`portfolioHealth()` in
   `packages/shared`): the status is the most severe level among the rules
   that fire, and every fired rule is returned with its numbers.
6. **One endpoint for the view** (`GET /dashboard/organization/portfolio`)
   and its CSV (`…/portfolio/export.csv`). The releases list and the trend
   are part of the same response instead of separate endpoints: one round
   trip, one authorization pass, one consistent filter set.
7. The existing `GET /dashboard/organization` stays unchanged (backward
   compatibility); the new view lives next to it.

## Consequences

- The portfolio is as fresh as the history worker (60 s by default; a day at
  most for a project without changes). Each row shows when its metrics were
  computed.
- A project never processed by the worker shows "not tracked yet" and the
  status "Insufficient data" unless a live fact (a critical defect, a NO-GO
  snapshot) already makes it worse.
- No environment filter: quality points are per project, not per environment
  (debt 79).
- No migration: the existing `(projectId, recordedAt)` and
  `(releaseId, capturedAt)` indexes serve the batched reads.
