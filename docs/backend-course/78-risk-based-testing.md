# 78 — Risk-based testing (S7-F9)

This chapter explains how qa-flow-hub turns existing QA evidence into a risk
score you can defend in a meeting. The exact rules are in
`docs/stage-7-roadmap.md` § S7-F9; keep it open alongside.

## 1. Store inputs, derive the answer

Only what a human decides is stored: impact, probability, a manual level and
the rationale (`risk_assessments`). Everything else — defects, results, flaky
status, coverage — already has an owner table, so the score is recomputed on
every read, like release readiness (chapter 77). Storing it would mean a
second source of truth that goes stale when a defect closes.

The table has one row per `(projectId, entityType, entityId)`. `entityType`
is a `TEXT` with a `CHECK`, not a foreign key, because the row can point at
three different tables. The service therefore always loads the entity first
through `RiskRepository.entities()`, which is tenant-scoped, before reading or
writing an assessment: the polymorphic id is never trusted on its own.

## 2. A pure function does the scoring

`computeRisk(input, now)` in `packages/shared/src/risk/risk.contracts.ts`
takes plain facts and returns:

```ts
{ score, computedLevel, manualLevel, level, priority, factors: RiskFactor[] }
```

No database and an injected clock make it deterministic: the shared tests
pin every factor, threshold and the override with literal objects. Each
factor carries `points`, `max`, its raw `values` and an English `reason`, so
the API answer is self-explaining and the Web can localize from
`code` + `values` instead of parsing English.

Design choices worth noting:

- **Impact × probability is 40 of the 100 points.** It is the classic risk
  matrix and the only part a person controls directly. Priority supplies a
  default impact so a brand-new project already gets a useful ranking.
- **Evidence factors are capped** (defect history counts at most 5 defects)
  so one noisy area cannot drown the rest.
- **A manual level overrides the classification, not the score.** Both are
  returned, so a reviewer sees "computed medium, set to critical" and the
  rationale.

## 3. Gathering facts in one pass

`RiskService.evaluate(projectId)` loads, in parallel, the live entities,
traceability links, requirement ↔ work item links, defects, executed results,
flaky views (`FlakyService.views()`, reused from S7-F6) and assessments. It
groups evidence per test case once, then:

- a test case uses its own facts;
- a requirement aggregates the facts of its linked cases;
- a work item aggregates the cases of the requirements it implements.

That is a handful of queries per project, independent of the number of items
— the list, summary, plan, cycle and readiness views all reuse it.

## 4. Permissions and audit

Reading reuses `analytics.read`, because risk is an analytical view of data
the user can already see. Changing inputs is a new permission,
`risk.manage`, granted to QA lead and above and overridable per project like
any other (chapter on project permissions). The `PUT` route upserts and
records an `AuditService` entry with the before/after inputs; the app role
has no `DELETE` grant, so clearing an assessment means setting the fields to
`null`, which is itself audited.

## 5. Plugging into readiness

`ReleaseReadinessService` calls `RiskService.releaseFacts()`, which returns
four lists of `ReadinessLink`s. `decideReadiness()` stays pure: critical
items without tests or execution become blockers, high ones warnings. Adding
a source to readiness is therefore "produce facts, add a rule, add a test"
— the decision order did not change.

## 6. Configuration, change evidence and history

**Configuration as data.** `computeRisk(input, now, config)` takes a
`RiskConfig`; `DEFAULT_RISK_CONFIG` is built from the original constants, so
a project without a `risk_settings` row scores exactly as before. The JSON is
validated with `riskConfigSchema` (weights sum to 100, ordered thresholds)
before it is stored, and the `PUT` is audited with the old and new config.

**What counts as a change.** `updatedAt` moves for any edit, including a
status change, so it is a poor signal. `RiskService.contentChanges()`
instead asks the history the product already keeps: requirement versions
(diffed against the previous version on the content fields), test case
versions, audit entries of work item updates whose changed fields intersect
`WORK_ITEM_CONTENT_FIELDS`, and linked development artifacts. The newest
evidence wins and its source travels in the factor values, so the UI can say
_why_ the item counts as changed.

**History without recalculation.** Every evaluation compares the result with
the latest `risk_snapshots` row of each item and inserts a row only when the
score or a level changed. The table is append-only (the app role has no
`UPDATE`/`DELETE`). A trend is a replay: walk the snapshots in time order,
keep the latest level per item and count levels at the end of each day. That
costs one indexed query instead of re-scoring the project for each day.

**Scope by relationship.** A plan has no requirement list, so its scope is
derived: requirements linked to the plan's cases, plus requirements
implemented by work items of the plan's release.

## 7. Try it

1. `GET /api/v1/risk?projectId=…&minLevel=high` — the riskiest items.
2. Open one with `GET /api/v1/risk/requirement/:id` and read the factors.
3. `PUT` `{ "manualLevel": "critical", "rationale": "Payments" }` and see
   `level` change while `score` stays.
4. Check `GET /api/v1/releases/:id/readiness` for `critical_risk_*` reasons.
5. `PUT /api/v1/risk/settings?projectId=…` with other thresholds and watch
   `GET /api/v1/risk/requirement/:id/history` gain a point.

Exercise: add a factor (for example "linked to an open incident"). You will
touch `RISK_FACTOR_CODES`, `RISK_FACTOR_MAX`, `computeRisk()`, the facts in
`evaluate()`, the Web `factorDetail()` and the tests — and you will have to
rebalance the maxima so the total stays 100.
