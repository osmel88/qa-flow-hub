/**
 * The pure rules of S8-F1: when a stored projection may answer a read, and
 * until when a result stays valid while time passes without writes.
 */

/** What the read path knows about a stored projection. */
export interface StoredProjectionState {
  computedAt: Date;
  validUntil: Date | null;
  /** Every dirty mark of the project is visible in the projection's snapshot. */
  clean: boolean;
}

/**
 * A projection answers only when no write it has not seen exists, no time
 * window has been crossed since it was computed and it is younger than the
 * freshness budget (the safety net for inputs no trigger watches).
 */
export function isServable(state: StoredProjectionState, now: Date, freshnessMs: number): boolean {
  if (!state.clean) return false;
  if (state.validUntil !== null && now.getTime() >= state.validUntil.getTime()) return false;
  const age = now.getTime() - state.computedAt.getTime();
  return age <= freshnessMs;
}

/**
 * The first instant, at or after `now`, at which something counted "within
 * the last N days" stops counting: `instant + windowMs` for each instant. A
 * candidate equal to `now` is kept, so a result computed exactly on a
 * boundary is valid for no time at all.
 */
export function windowBoundary(
  instants: Iterable<Date | null | undefined>,
  windowMs: number,
  now: Date,
): Date | null {
  let earliest: number | null = null;
  for (const instant of instants) {
    if (instant === null || instant === undefined) continue;
    const end = instant.getTime() + windowMs;
    if (end < now.getTime()) continue;
    if (earliest === null || end < earliest) earliest = end;
  }
  return earliest === null ? null : new Date(earliest);
}

/** The earliest of several validity limits; `null` means unlimited. */
export function earliestOf(...limits: Array<Date | null | undefined>): Date | null {
  let earliest: Date | null = null;
  for (const limit of limits) {
    if (limit === null || limit === undefined) continue;
    if (earliest === null || limit.getTime() < earliest.getTime()) earliest = limit;
  }
  return earliest;
}

/**
 * Canonical scope key: `project` for no filter, otherwise the defined
 * filters sorted by name (`releaseId=r1&testPlanId=p1`).
 */
export function scopeKeyOf(filters: Record<string, string | undefined>): string {
  const entries = Object.entries(filters)
    .filter((entry): entry is [string, string] => entry[1] !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) return 'project';
  return new URLSearchParams(entries).toString();
}

/** Inverse of {@link scopeKeyOf}. */
export function filtersOf(scopeKey: string): Record<string, string> {
  if (scopeKey === 'project') return {};
  return Object.fromEntries(new URLSearchParams(scopeKey).entries());
}

/**
 * The value as JSON gives it back. Both the live and the stored path return
 * this shape, so a consumer can never depend on a `Date` or `Map` that only
 * one of them produces.
 */
export function jsonRoundTrip<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
