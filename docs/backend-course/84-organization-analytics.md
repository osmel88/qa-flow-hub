# 84 — Organization analytics: a portfolio without N+1

> Stage 8, phase 4. Code: `packages/shared/src/portfolio`,
> `apps/api/src/modules/dashboard/portfolio.*`,
> `apps/web/src/pages/OrganizationAnalyticsPage.tsx`. ADR 0029.

## 1. The problem

A QA lead with 30 projects wants one page that answers "where should I look
first?". The naive implementation loops over the projects and calls the
per-project services (coverage gaps, risk, flaky, readiness). Each of those
is several queries plus CPU-heavy pure functions; 30 projects × ~10 queries
is 300 round trips and seconds of work — and it gets worse with every
project. This chapter shows how S8-F4 avoids that by reading what earlier
phases already computed.

## 2. Authorization first, then data

```ts
const all = await this.analytics.activeProjects();
let allowed = await this.access.projectsAllowing('analytics.read', ids(all));
if (forExport) allowed = await this.access.projectsAllowing('data.export', allowed);
```

`projectsAllowing()` applies the whole permission chain (organization role,
project grant, overrides). Membership of the organization alone is not
enough: a tester sees the projects they were granted, an owner every
project, an admin every project unless an override says otherwise. Every
later query receives only the allowed ids, so a hidden project cannot leak
through a total, a release or a trend bucket — there is simply no row for it.

The `projectId` filter answers like the project routes: a project the caller
cannot see (or of another tenant) is 404; one they see but may not analyse
(or export) is 403.

Note the export: `@RequirePermission('analytics.read', 'data.export')` is
conjunctive at the route level, and the service applies the same two
permissions per project, so a project where `data.export` is revoked is
missing from the CSV but still on the page.

## 3. Reading the past instead of recomputing the present

S8-F2 introduced `project_quality_points`: the history worker computes, for
each project, the gaps, risk, flaky, pass rate and defects (through the S8-F1
projections, with the S8-F3 configuration) and appends a point when they
change. That is exactly the portfolio row. One query gives the latest point
of every project:

```sql
SELECT DISTINCT ON (p."projectId") p."projectId", p.metrics, p.settings, p."recordedAt"
FROM project_quality_points p
WHERE p."organizationId" = $org AND p."projectId" = ANY($ids)
ORDER BY p."projectId", p."recordedAt" DESC, p.id DESC
```

`DISTINCT ON` keeps the first row of each `projectId` group in the `ORDER
BY`; with the `(projectId, recordedAt)` index Postgres walks each project's
newest entry.

The whole request runs a fixed list of statements, independent of the number
of projects:

| #   | Query                                               | Why                          |
| --- | --------------------------------------------------- | ---------------------------- |
| 1   | active projects                                     | candidate list               |
| 2   | grants + overrides (inside `projectsAllowing`)      | visibility                   |
| 3   | latest quality point per project                    | gaps, risk, flaky, pass rate |
| 4   | history worker states                               | "metrics as of"              |
| 5   | open defects `GROUP BY projectId, severity`         | live defect counts           |
| 6   | releases (open, published in range, last published) | current release, list        |
| 7   | latest readiness snapshot per release               | readiness                    |
| 8   | last activity `UNION ALL … GROUP BY`                | activity column              |
| 9   | quality points in range + one before                | trends                       |
| 10  | snapshots in range                                  | readiness trend              |

## 4. "No data" is not zero

```ts
type Measured<T> =
  | { state: 'value'; value: T }
  | { state: 'insufficient_data'; sample: number; required: number }
  | { state: 'unavailable'; reason: 'not_tracked_yet' | 'no_release' | 'not_captured' };
```

A union forces every consumer to handle the three cases; TypeScript will not
let the Web print `row.passRate.value` without checking `state`. The CSV
writes `insufficient data (3/5)` or `not tracked yet` instead of a number.
The pass rate uses the project's own minimum (`qaMetrics.minVerdicts`, S8-F3)
stored in the point's settings.

## 5. Health: rules, not a score

`portfolioHealth()` returns a status and the list of rules that fired:

| Level             | Rules                                                                                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Critical          | open blocker/critical defect; open critical coverage gap; current release snapshot NO-GO                                                                     |
| Needs attention   | open major defect; open high coverage gap; flaky test; snapshot GO WITH RISKS; failed rate (failed / verdicts) above the project's `readiness.maxFailedRate` |
| Insufficient data | not tracked yet; fewer verdicts than `qaMetrics.minVerdicts`; snapshot INSUFFICIENT DATA                                                                     |
| Healthy           | nothing fired                                                                                                                                                |

The status is the most severe level present. Facts beat missing evidence: a
project with a critical defect and no history is Critical, not Insufficient
data. Because every fired rule is returned (with counts and thresholds), the
page can show "2 critical defects open · 3 of 5 verdicts needed" next to
the badge — nobody has to trust an opaque number.

## 6. Trends

Per project, `portfolioTrend()` compares the point in force when the range
opens with the latest one: worsening if Critical/High gaps grew or the pass
rate fell by 5 points or more, improving for the opposite, stable otherwise;
fewer than two points is "insufficient data (1/2)".

For the organization, `portfolioTrendBuckets()` walks day buckets (week
buckets above 62 days) and carries each project's latest point forward, so a
project that did not change still counts. The pass rate is weighted by
verdicts (Σ passed / Σ (passed + failed)), not an average of percentages.
Readiness counts the snapshots captured in each bucket by decision.

## 7. Filters apply to everything

`project`, `from`/`to`, `readiness` (a decision, `not_captured` or
`no_release`), `health` and `releaseStatus`. Readiness and health filter the
rows; totals, releases and trends are then computed over the remaining rows
only, so the summary always matches the table. The CSV calls the same
service with the same query.

## 8. Limits

- Freshness = the history worker interval (60 s by default).
- At most 100 releases listed, 20 000 range points and 5 000 range snapshots
  read per request.
- No environment filter (points are per project).

## Exercises

1. Write the query plan you expect for query 3 with 50 projects and check it
   with `EXPLAIN ANALYZE` on a seeded database.
2. Add a rule "release target date passed and still open" to
   `portfolioHealth()`. Which level should it have, and which tests change?
3. Why does the export call `projectsAllowing` twice instead of once with two
   permissions? What would break if the route decorator were the only check?
