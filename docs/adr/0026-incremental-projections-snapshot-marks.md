# 0026 — Incremental projections invalidated by transaction marks

Status: accepted
Date: 2027-06-20
Related: [0020](0020-notification-outbox.md)

## Context

Coverage gaps, risk and flaky status were recomputed from every input on
every read (debts 67, 70, 73, 75). Stage 8 needs them stored without ever
returning a different answer than the live computation, with no Redis or
queue, safe with several API replicas, and off by default.

The roadmap proposed one dirty mark per (project, kind, entity) written by
each service and one table per kind. Writing marks from services means every
current and future write path (around forty tables feed the three results)
must remember to mark, inside its own transaction.

## Decision

- **Marks come from triggers.** `projection_mark_dirty()` runs `AFTER` each
  write on every input table and inserts `(projectId, pg_current_xact_id())`
  once per transaction (`ON CONFLICT DO NOTHING`). The mark is part of the
  writing transaction: a rollback leaves none, and no service can forget it.
  Marks are per project, not per kind: every kind depends on almost every
  input (risk on defects and changes, gaps on risk), so per-kind tracking would
  buy little and could be wrong.
- **Freshness is a snapshot test, not a timestamp.** A projection stores
  `pg_current_snapshot()` taken _before_ its inputs were read. It is clean
  while every mark of its project is visible in that snapshot
  (`pg_visible_in_snapshot`). A write that commits during a computation is
  invisible to the stored snapshot, so the row is stale at once; there is no
  race window and no clock skew.
- **Time windows have an explicit expiry.** The builder returns `validUntil`,
  the first instant a "last N days" input (execution window, defect history,
  recent change) leaves its window. Acceptances, which expire too, are never
  stored: they are applied on read. `PROJECTIONS_FRESHNESS_MS` caps the age
  of any served row as a safety net.
- **One generic table.** `projections (projectId, kind, scopeKey)` holds the
  JSON output of the existing service function, the snapshot and the limits.
  The projection is exactly what the live path returns, so the module owns
  no business logic and parity holds by construction.
- **Read-through, worker-refreshed.** A read serves a servable row or
  computes live and stores the result. The in-process worker leases stale
  rows read in the last 7 days (`claim_projection_refreshes`, `FOR UPDATE SKIP
LOCKED`, 120 s lease) and rebuilds each inside its organization. Prune
  (`prune_projections`) drops rows idle for 7 days and the marks every
  remaining row already sees, under a per-project advisory lock; a store
  whose snapshot predates the last prune is skipped, so a deleted mark can
  never hide a stale result.
- **Off by default.** `PROJECTIONS_ENABLED=false` serves every read live as
  before. The triggers still mark, and the worker only prunes.

## Consequences

- Every new table that feeds gaps, risk or flaky needs the trigger in its
  migration; a missing trigger is caught only by the freshness budget.
- Any write to a project invalidates all its projections, including writes
  that cannot change them (an assignment, a description edit).
- Writes pay one indexed insert per transaction and project.
- `xid8` and `pg_snapshot` need PostgreSQL 13+, and raw SQL (no Prisma type).
- The worker's claim and prune functions are `SECURITY DEFINER` and cross
  tenants, returning keys only; rebuilding happens under RLS.
