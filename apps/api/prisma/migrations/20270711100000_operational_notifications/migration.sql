-- S8-F5 — Operational Notifications (ADR 0030).
--
-- The ledger, the outbox and `notifications."dedupeKey"` (globally unique)
-- exist since S2-F6; alerts namespace their keys by organization, so no new
-- index is needed. This migration only adds:
--   * the four alert types;
--   * the `qualityAlerts` preference (on by default: no backfill, every
--     existing user receives alerts until they turn them off);
--   * `readAt`, the recipient's read/unread mark;
--   * the `automatic` readiness snapshot trigger, written by the alert scan
--     when the decision of an open release changes.
-- No notification is created for situations that existed before deployment.

ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'coverage_gap_critical_opened';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'coverage_gap_acceptance_expiring';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'release_readiness_degraded';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'test_case_review_stale';

ALTER TABLE "notification_preferences" ADD COLUMN "qualityAlerts" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "notifications" ADD COLUMN "readAt" TIMESTAMP(3);

ALTER TABLE "release_readiness_snapshots" DROP CONSTRAINT "release_readiness_snapshots_trigger";
ALTER TABLE "release_readiness_snapshots"
  ADD CONSTRAINT "release_readiness_snapshots_trigger"
  CHECK ("trigger" IN ('released', 'manual', 'automatic'));
