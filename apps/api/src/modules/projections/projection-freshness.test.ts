import { describe, expect, it } from 'vitest';
import {
  earliestOf,
  filtersOf,
  isServable,
  jsonRoundTrip,
  scopeKeyOf,
  windowBoundary,
} from './projection-freshness';

const at = (iso: string) => new Date(iso);
const NOW = at('2027-06-20T12:00:00.000Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe('isServable', () => {
  const fresh = { computedAt: at('2027-06-20T11:30:00.000Z'), validUntil: null, clean: true };

  it('serves a clean projection younger than the freshness budget', () => {
    expect(isServable(fresh, NOW, HOUR)).toBe(true);
  });

  it('never serves a projection a write has made dirty', () => {
    expect(isServable({ ...fresh, clean: false }, NOW, HOUR)).toBe(false);
  });

  it('stops serving at the first crossed time window, boundary included', () => {
    expect(isServable({ ...fresh, validUntil: at('2027-06-20T12:00:00.001Z') }, NOW, HOUR)).toBe(
      true,
    );
    expect(isServable({ ...fresh, validUntil: NOW }, NOW, HOUR)).toBe(false);
  });

  it('never serves past the freshness budget, the safety net', () => {
    expect(isServable({ ...fresh, computedAt: new Date(NOW.getTime() - HOUR) }, NOW, HOUR)).toBe(
      true,
    );
    expect(
      isServable({ ...fresh, computedAt: new Date(NOW.getTime() - HOUR - 1) }, NOW, HOUR),
    ).toBe(false);
  });
});

describe('windowBoundary', () => {
  it('returns the earliest instant something leaves the window', () => {
    const boundary = windowBoundary(
      [at('2027-06-01T00:00:00.000Z'), at('2027-05-25T00:00:00.000Z'), null, undefined],
      30 * DAY,
      NOW,
    );
    expect(boundary).toEqual(at('2027-06-24T00:00:00.000Z'));
  });

  it('ignores instants already outside and keeps one ending exactly now', () => {
    expect(windowBoundary([at('2027-05-01T00:00:00.000Z')], 30 * DAY, NOW)).toBeNull();
    expect(windowBoundary([new Date(NOW.getTime() - 30 * DAY)], 30 * DAY, NOW)).toEqual(NOW);
    expect(windowBoundary([], 30 * DAY, NOW)).toBeNull();
  });
});

describe('earliestOf', () => {
  it('treats null as unlimited', () => {
    expect(earliestOf(null, undefined)).toBeNull();
    expect(
      earliestOf(null, at('2027-07-01T00:00:00.000Z'), at('2027-06-21T00:00:00.000Z')),
    ).toEqual(at('2027-06-21T00:00:00.000Z'));
  });
});

describe('scope keys', () => {
  it('is canonical whatever the order and drops undefined filters', () => {
    expect(scopeKeyOf({})).toBe('project');
    expect(scopeKeyOf({ releaseId: undefined })).toBe('project');
    const key = scopeKeyOf({ testPlanId: 'p1', releaseId: 'r1', environmentId: undefined });
    expect(key).toBe('releaseId=r1&testPlanId=p1');
    expect(scopeKeyOf({ releaseId: 'r1', testPlanId: 'p1' })).toBe(key);
  });

  it('round-trips through filtersOf', () => {
    expect(filtersOf('project')).toEqual({});
    expect(filtersOf(scopeKeyOf({ source: 'all', releaseId: 'a&b=c' }))).toEqual({
      source: 'all',
      releaseId: 'a&b=c',
    });
  });
});

describe('jsonRoundTrip', () => {
  it('gives the shape a stored projection gives back', () => {
    expect(jsonRoundTrip({ at: NOW, missing: undefined, list: [1] })).toEqual({
      at: NOW.toISOString(),
      list: [1],
    });
  });
});
