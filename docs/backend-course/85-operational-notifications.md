# 85 — Operational notifications: alerting once, not on every recalculation

> Stage 8, phase 5. Code: `packages/shared/src/notifications/quality-alerts.ts`,
> `apps/api/src/modules/quality-alerts/*`,
> `apps/api/src/modules/notifications/notifications.service.ts`,
> `apps/web/src/pages/NotificationsPage.tsx`. ADR 0030.

## 1. The problem

An alert system has two ways to fail: it stays silent, or it shouts on every
recalculation until people mute it. Coverage gaps, risk and readiness are
recomputed all the time; an alert must belong to a _fact_ (this gap opened at
this moment), not to a computation.

## 2. Where the facts already live

S8-F2 made the history worker the only writer of history. It compares the
gaps of a project with its previous pass and appends events (`opened`,
`changed`, `resolved`, `accepted`, `revoked`, `expired`). Each event has an id
and a time: that is the occurrence we announce. For readiness, snapshots are
the facts. The scan adds one rule: when the live decision of an open release
differs from its latest snapshot, store an `automatic` snapshot
(`ReleaseReadinessSnapshotsService.observe()`, under a per-release advisory
lock so two workers cannot both write it).

## 3. When the scan runs

```ts
// history.service.ts — after a successful refresh, outside its transaction
await this.events.publish('project.history.refreshed', { organizationId, projectId });

// quality-alerts.service.ts
@OnEvent('project.history.refreshed', { promisify: true })
async onHistoryRefreshed(event) {
  await this.tenant.runAsSystem(event.organizationId, () => this.scanProject(event.projectId));
}
```

`safely()` wraps each of the four detectors: an error is logged with the
project and the type, and the history pass is never affected.

## 4. Pure rules in `@qa-flow-hub/shared`

```ts
isReadinessDegradation('go', 'go_with_risks'); // true
isReadinessDegradation('no_go', 'go'); // false — improvement
isReadinessDegradation('insufficient_data', 'no_go'); // false — not ranked
acceptanceNoticeDue(expiresAt, now, 7); // 0 < left ≤ 7 days
reviewIsStale(submittedAt, now, 5); // open ≥ 5 days
withinGapCooldown(previousCriticalAt, now); // < 24 h
qualityAlertDedupeKey(type, orgId, occurrenceId, userId); // ledger key
```

They have unit tests of their own, without a database.

## 5. Dedupe: let the unique index decide

The ledger's `dedupeKey` is unique. The key is
`{type}:{organizationId}:{occurrenceId}:{userId}`:

| Type                               | Occurrence id         |
| ---------------------------------- | --------------------- |
| `coverage_gap_critical_opened`     | gap event id          |
| `coverage_gap_acceptance_expiring` | acceptance id         |
| `release_readiness_degraded`       | readiness snapshot id |
| `test_case_review_stale`           | review round id       |

`createPending()` inserts or reports a conflict; `announce()` returns `false`
for a duplicate. No "have I already sent this?" query exists, so there is no
race between two workers: the database is the arbiter.

## 6. Recipients, twice

At creation the scan filters the organization's active members with
`ProjectAccessService.memberHasPermission()` / `memberSees()`. At delivery
`decideSkip()` checks again: the user is still active and sees the project
(`recipient_no_access`), the subject is still relevant (`alert_obsolete` for a
revoked acceptance or a closed review round), then the email switch and the
category (`category_disabled`). A retry days later re-runs all of it.

## 7. Preferences and settings

`quality_alerts` is an optional category, on by default
(`notification_preferences.qualityAlerts`). Review reminders reuse
`test_case_reviews`. The notice window and the stale threshold live in the
project quality configuration (`alerts` section, defaults 7 and 5 days), so a
project can tune them without a deploy.

## 8. Read state and links

`notifications.readAt` and `PATCH /notifications/:id/read` (`{ read: true |
false }`, only the recipient). The link is built from ids in the metadata by
`notificationLink()` — the same function in the API and the Web — and is
`null` when the reader no longer sees the project.

## 9. Exercises

1. Add a fifth alert, "flaky test detected", using the flaky projection: what
   is its occurrence id?
2. Why is the cool-down applied at detection and not with a time bucket in
   the dedupe key?
3. What happens if the worker is down for two days? Which alerts are lost?
