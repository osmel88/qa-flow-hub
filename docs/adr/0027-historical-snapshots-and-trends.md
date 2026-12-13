# 0027 — Historical snapshots and trends written by a worker

Status: accepted
Date: 2027-06-27
Related: [0026](0026-incremental-projections-snapshot-marks.md)

## Context

Stage 7 answered every QA question with the present only: readiness, coverage
gaps and quality were recomputed on read (debts 72, 75) and risk history was
written as a side effect of reading risk (debt 73). Stage 8 needs "what did we
know then?" — the readiness decision when a release shipped, how gaps and
quality moved — without rewriting the past, without a retroactive backfill and
without a queue.

## Decision

- **Readiness snapshots are part of publication.** `POST /releases/:id/release`
  computes the live readiness view and the settings in force, then runs the
  status change, its audit row, the snapshot row and the snapshot audit row in
  one transaction (`ReleasesService.transition(..., beforeCommit)`). If the
  evidence cannot be computed or stored the transaction rolls back and the API
  answers `503 READINESS_SNAPSHOT_FAILED`: no release is published without its
  evidence. Open releases can also be captured on demand (`manual`).
- **Snapshots are documents with a schema version.** The full
  `ReleaseReadinessView` and the settings (thresholds, coverage gap settings,
  risk configuration, review policy) are stored as JSON with
  `schemaVersion = 1`; a tolerant reader fills missing fields and flags
  `compatible: false` instead of failing on a future version.
- **History is written by a worker, never by reads.** A history pass of a
  project computes gaps, risk and quality metrics through the existing
  services, then, under a per-project advisory lock, appends only what changed:
  - coverage gap events, by diffing the stored working set
    (`coverage_gap_states`) with the current gaps;
  - risk rows whose score, effective level or computed level changed;
  - a quality point when the fingerprint of metrics + settings changed.
- **When a pass runs.** `claim_history_refreshes()` claims a project when it
  has never been processed, an S8-F1 dirty mark is not visible in the snapshot
  of its last pass, its `validUntil` passed (a time window or an acceptance
  expiry), or the last pass is older than `HISTORY_MAX_AGE_MS` (one day).
  Claims use leases and `SKIP LOCKED`, so replicas never process the same
  project at once.
- **Gaps are followed by family.** A gap's subject is
  `family:entityType:entityId`, with families `uncovered`, `not_executed` and
  `failing`. A type change inside a family (escalation by risk) is a `changed`
  event; a move to another family is `resolved` + `opened`.
- **Starting point, not a backfill.** The first pass of a project writes one
  `baseline` event per gap open at that moment. Trends start there; days before
  it have no points instead of invented zeros.
- **Append-only.** The app role cannot update or delete snapshots, gap events,
  quality points or risk rows (`REVOKE` plus a `BEFORE UPDATE` trigger), and
  everything has RLS by `organizationId`.

## Consequences

- Publication now depends on readiness being computable; a bug in readiness
  blocks publishing (by design, with a clear error).
- History times are when the worker observed a change (at most one interval,
  60 s by default, after the write), except acceptance, revocation and expiry,
  which carry their own time.
- Gap trends are replayed from events, so any past day is reproducible, but a
  long range replays every event since tracking started.
- Risk rows before S8-F2 have no factors or configuration; they stay valid
  points and the API returns `factors: null`.
