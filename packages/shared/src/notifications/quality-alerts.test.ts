import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PROJECT_QUALITY_CONFIG,
  NOTIFICATION_CATEGORY_BY_TYPE,
  projectQualityConfigSchema,
  readQualityConfig,
  updateNotificationPreferencesSchema,
} from '../index.js';
import {
  GAP_ALERT_COOLDOWN_MS,
  QUALITY_ALERT_TYPES,
  acceptanceNoticeDue,
  daysOpen,
  isReadinessDegradation,
  notificationLink,
  qualityAlertDedupeKey,
  reviewIsStale,
  withinGapCooldown,
} from './quality-alerts.js';

const DAY = 86_400_000;
const now = new Date('2027-07-11T12:00:00.000Z');

describe('quality alert rules (S8-F5)', () => {
  it('only GO → GO WITH RISKS, GO → NO-GO and GO WITH RISKS → NO-GO degrade', () => {
    expect(isReadinessDegradation('go', 'go_with_risks')).toBe(true);
    expect(isReadinessDegradation('go', 'no_go')).toBe(true);
    expect(isReadinessDegradation('go_with_risks', 'no_go')).toBe(true);
    for (const [from, to] of [
      ['go', 'go'],
      ['no_go', 'go'],
      ['go_with_risks', 'go'],
      ['no_go', 'go_with_risks'],
      ['insufficient_data', 'no_go'],
      ['go', 'insufficient_data'],
    ] as const) {
      expect(isReadinessDegradation(from, to), `${from} → ${to}`).toBe(false);
    }
    expect(isReadinessDegradation(null, 'no_go')).toBe(false);
  });

  it('announces an acceptance only inside the notice window and before it expires', () => {
    expect(acceptanceNoticeDue(new Date(now.getTime() + 3 * DAY), now, 7)).toBe(true);
    expect(acceptanceNoticeDue(new Date(now.getTime() + 7 * DAY), now, 7)).toBe(true);
    expect(acceptanceNoticeDue(new Date(now.getTime() + 8 * DAY), now, 7)).toBe(false);
    expect(acceptanceNoticeDue(new Date(now.getTime() - 1), now, 7)).toBe(false);
    expect(acceptanceNoticeDue(null, now, 7)).toBe(false);
  });

  it('calls a review stale from the configured number of days', () => {
    const submitted = new Date(now.getTime() - 5 * DAY);
    expect(reviewIsStale(submitted, now, 5)).toBe(true);
    expect(reviewIsStale(submitted, now, 6)).toBe(false);
    expect(daysOpen(submitted, now)).toBe(5);
  });

  it('swallows a reopening within the cool-down only', () => {
    expect(withinGapCooldown(null, now)).toBe(false);
    expect(withinGapCooldown(new Date(now.getTime() - 60_000), now)).toBe(true);
    expect(withinGapCooldown(new Date(now.getTime() - GAP_ALERT_COOLDOWN_MS), now)).toBe(false);
  });

  it('keys one ledger row per type, organization, occurrence and recipient', () => {
    expect(qualityAlertDedupeKey('test_case_review_stale', 'org_1', 'rev_1', 'u_1')).toBe(
      'test_case_review_stale:org_1:rev_1:u_1',
    );
  });

  it('files review reminders under test case reviews and the rest under quality alerts', () => {
    expect(QUALITY_ALERT_TYPES.map((type) => NOTIFICATION_CATEGORY_BY_TYPE[type])).toEqual([
      'quality_alerts',
      'quality_alerts',
      'quality_alerts',
      'test_case_reviews',
    ]);
    expect(updateNotificationPreferencesSchema.parse({ qualityAlerts: false })).toEqual({
      qualityAlerts: false,
    });
  });

  it('builds links from metadata ids only', () => {
    expect(
      notificationLink('coverage_gap_critical_opened', { gapType: 'critical_risk_uncovered' }),
    ).toBe('/coverage-gaps?severity=critical&type=critical_risk_uncovered');
    expect(
      notificationLink('coverage_gap_acceptance_expiring', { gapType: 'requirement_uncovered' }),
    ).toBe('/coverage-gaps?acceptance=accepted&type=requirement_uncovered');
    expect(notificationLink('release_readiness_degraded', { releaseId: 'rel 1' })).toBe(
      '/releases/rel%201',
    );
    expect(notificationLink('test_case_review_stale', { entityId: 'tc_1' })).toBe(
      '/test-cases/tc_1',
    );
    expect(notificationLink('release_readiness_degraded', {})).toBeNull();
    expect(notificationLink('password_reset', {})).toBeNull();
  });
});

describe('quality alert settings', () => {
  it('defaults to 7 days of notice and 5 days for a stale review', () => {
    expect(DEFAULT_PROJECT_QUALITY_CONFIG.alerts).toEqual({
      acceptanceExpiryNoticeDays: 7,
      reviewStaleDays: 5,
    });
  });

  it('fills the section for settings stored before S8-F5', () => {
    const { alerts: _omit, ...legacy } = DEFAULT_PROJECT_QUALITY_CONFIG;
    expect(readQualityConfig(legacy).alerts).toEqual(DEFAULT_PROJECT_QUALITY_CONFIG.alerts);
    expect(projectQualityConfigSchema.parse(legacy).alerts).toEqual(
      DEFAULT_PROJECT_QUALITY_CONFIG.alerts,
    );
  });

  it('validates the range', () => {
    const bad = {
      ...DEFAULT_PROJECT_QUALITY_CONFIG,
      alerts: { acceptanceExpiryNoticeDays: 0, reviewStaleDays: 91 },
    };
    expect(projectQualityConfigSchema.safeParse(bad).success).toBe(false);
  });
});
