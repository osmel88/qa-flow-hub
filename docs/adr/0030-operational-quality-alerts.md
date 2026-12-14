# 0030 — Operational quality alerts scanned after each history pass

Status: accepted
Date: 2027-07-18
Related: [0027](0027-historical-snapshots-and-trends.md),
[0028](0028-project-quality-configuration.md)

## Context

S8-F5 tells people when quality degrades or a commitment lapses: a critical
coverage gap opens, a gap acceptance is about to expire, a release's readiness
gets worse, a test case review stays open too long. The platform already has
a notification ledger with a unique `dedupeKey`, an outbox worker with retries,
per-category preferences and a mock email provider. Gap events (S8-F2), the
project quality configuration (S8-F3) and readiness snapshots (S8-F2) already
exist. The risk is building a second notification path, or alerting on every
recalculation.

## Decision

1. **One scan per history pass.** After the history worker refreshes a project
   it publishes `project.history.refreshed`; `QualityAlertsService` scans that
   project. The worker visits a project when it changed, when an acceptance or
   window lapses and at least once a day, so expiries and stale reviews are
   checked daily without another scheduler. A failing scan is logged and never
   fails the history pass.
2. **Facts come from what is already stored.** Critical gaps from
   `coverage_gap_events` (`opened`, `changed` into critical, `expired`
   acceptance) in a 6-hour look-back; `baseline` never alerts. Readiness from
   snapshots: the scan stores an `automatic` snapshot of each open release only
   when the live decision differs from the latest snapshot, then compares the
   two latest snapshots with `isReadinessDegradation()`. No second readiness
   calculation.
3. **The ledger is the outbox.** Each alert is a `Plan` handed to
   `NotificationsService.announce()`, which inserts a pending row and attempts
   delivery like any other notification. Retries, backoff, the mock provider
   and the audit trail are unchanged.
4. **Dedupe key:** `{type}:{organizationId}:{occurrenceId}:{userId}`; the
   occurrence is the gap event, the acceptance, the readiness snapshot or the
   review round. A second scan, a retry or a concurrent worker hits the unique
   index and counts a duplicate.
5. **Cool-down for flapping gaps:** a critical opening is not announced when
   the same gap had a critical event in the previous 24 hours.
6. **Recipients are checked twice.** At creation: active members of the
   organization holding the permission for the project (`risk.manage` +
   `analytics.read` for gaps and acceptances, `releases.manage` +
   `analytics.read` plus the release creator for readiness, project visibility
   for review reminders). At delivery: still active, still sees the project,
   the subject still relevant (acceptance not revoked, review round still
   open → `alert_obsolete`), then preferences.
7. **Preferences:** a new optional category `quality_alerts` (on by default)
   for the three quality types; review reminders use `test_case_reviews`.
8. **Settings:** `alerts.acceptanceExpiryNoticeDays` (default 7) and
   `alerts.reviewStaleDays` (default 5) live in the S8-F3 configuration
   document; stored documents without the section read the defaults.
9. **Read state and links** on the ledger: `readAt`, `PATCH
/notifications/:id/read` (own rows only), and a link computed from ids in
   the metadata, withheld when the reader no longer sees the project.

## Consequences

- An alert reaches people up to one worker interval (60 s by default) after
  the fact; expiries and stale reviews at most a day late.
- No notifications for situations that existed before deployment: the first
  pass records `baseline` events and readiness has no previous snapshot.
- The scan runs with the organization owner's authority and no user
  (`TenantContextService.runAsSystem`), so it can read every project of the
  tenant; each recipient is filtered with their own permissions.
- Automatic snapshots add rows to `release_readiness_snapshots` only on
  decision changes (plus one baseline per open release). The S8-F4 portfolio
  ignores them, so its readiness keeps meaning "manual or publication
  snapshot".
