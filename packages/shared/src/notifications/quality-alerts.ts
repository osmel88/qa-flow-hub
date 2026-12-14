import type { ReadinessDecision } from '../releases/release-readiness.contracts.js';
import type { NotificationType } from './notification.contracts.js';

/**
 * Operational quality alerts (S8-F5, ADR 0030): the pure rules behind the four
 * alert types, shared so the API decides and the tests check the same thing.
 */

const DAY_MS = 86_400_000;

/**
 * A critical gap that opens again within this window of a previous opening of
 * the same gap is not announced again (flapping guard).
 */
export const GAP_ALERT_COOLDOWN_MS = 24 * 60 * 60 * 1000;

/**
 * How far back a scan looks for gap events and readiness snapshots it has not
 * announced yet. The ledger's dedupe key makes a second look harmless; the
 * window only bounds the work and keeps a member who joins later from hearing
 * about old news.
 */
export const ALERT_LOOKBACK_MS = 6 * 60 * 60 * 1000;

/** Worse is higher. `insufficient_data` has no rank: it is not a degradation. */
const READINESS_RANK: Partial<Record<ReadinessDecision, number>> = {
  go: 0,
  go_with_risks: 1,
  no_go: 2,
};

/** GO → GO WITH RISKS, GO → NO-GO and GO WITH RISKS → NO-GO; nothing else. */
export function isReadinessDegradation(
  previous: ReadinessDecision | null,
  next: ReadinessDecision,
): boolean {
  if (previous === null) return false;
  const from = READINESS_RANK[previous];
  const to = READINESS_RANK[next];
  return from !== undefined && to !== undefined && to > from;
}

/** An active acceptance whose expiry falls within the next `noticeDays`. */
export function acceptanceNoticeDue(
  expiresAt: Date | null,
  now: Date,
  noticeDays: number,
): boolean {
  if (expiresAt === null) return false;
  const left = expiresAt.getTime() - now.getTime();
  return left > 0 && left <= noticeDays * DAY_MS;
}

/** A review round open for at least `staleDays`. */
export function reviewIsStale(submittedAt: Date, now: Date, staleDays: number): boolean {
  return now.getTime() - submittedAt.getTime() >= staleDays * DAY_MS;
}

/** Whole days a review has been open (for the message). */
export function daysOpen(submittedAt: Date, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - submittedAt.getTime()) / DAY_MS));
}

/** True when a previous opening is recent enough to swallow this one. */
export function withinGapCooldown(
  previousOpening: Date | null,
  opening: Date,
  cooldownMs = GAP_ALERT_COOLDOWN_MS,
): boolean {
  if (previousOpening === null) return false;
  const gap = opening.getTime() - previousOpening.getTime();
  return gap >= 0 && gap < cooldownMs;
}

/**
 * The ledger key of an alert: one row per (type, occurrence, recipient), in
 * the organization's namespace. The occurrence is the stored fact — a gap
 * event, an acceptance, a readiness snapshot, a review round — so a worker
 * that runs again, a retry or a second replica cannot announce it twice.
 */
export function qualityAlertDedupeKey(
  type: QualityAlertType,
  organizationId: string,
  occurrenceId: string,
  userId: string,
): string {
  return `${type}:${organizationId}:${occurrenceId}:${userId}`;
}

export const QUALITY_ALERT_TYPES = [
  'coverage_gap_critical_opened',
  'coverage_gap_acceptance_expiring',
  'release_readiness_degraded',
  'test_case_review_stale',
] as const satisfies readonly NotificationType[];
export type QualityAlertType = (typeof QUALITY_ALERT_TYPES)[number];

/**
 * The Web page a notification points at, from its stored metadata, or null.
 * Paths are inside the notification's project; the caller checks that the
 * reader can still see that project before handing the link out.
 */
export function notificationLink(
  type: NotificationType,
  metadata: Readonly<Record<string, string>>,
): string | null {
  const id = (key: string) => {
    const value = metadata[key];
    return value === undefined || value === '' ? null : encodeURIComponent(value);
  };
  const query = (params: Record<string, string | undefined>) =>
    new URLSearchParams(
      Object.entries(params).filter((entry): entry is [string, string] => entry[1] !== undefined),
    ).toString();
  switch (type) {
    case 'coverage_gap_critical_opened':
      return `/coverage-gaps?${query({ severity: 'critical', type: metadata['gapType'] })}`;
    case 'coverage_gap_acceptance_expiring':
      return `/coverage-gaps?${query({ acceptance: 'accepted', type: metadata['gapType'] })}`;
    case 'release_readiness_degraded': {
      const releaseId = id('releaseId');
      return releaseId === null ? null : `/releases/${releaseId}`;
    }
    case 'test_case_review_stale':
    case 'test_case_review_requested':
    case 'test_case_review_changes_requested':
    case 'test_case_review_approved': {
      const caseId = id('entityId');
      return caseId === null ? null : `/test-cases/${caseId}`;
    }
    case 'test_run_assignment':
    case 'test_run_failed': {
      const runId = id('entityId');
      return runId === null ? null : `/test-runs/${runId}`;
    }
    case 'defect_assignment':
    case 'defect_status_changed':
      return '/defects';
    default:
      return null;
  }
}
