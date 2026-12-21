import {
  FLAKY_STATUSES,
  FlakyRules,
  FlakyStatus,
  QaMetricsFlakyPoint,
  ResolvedPeriod,
  analyzeFlakiness,
  bucketStarts,
  nextBucket,
} from '@qa-flow-hub/shared';
import { EvolutionSample } from './qa-metrics.repository';

/** End of the bucket starting at `start`, clipped to the period. */
export function bucketEnd(start: Date, period: ResolvedPeriod): Date {
  return new Date(Math.min(nextBucket(start, period.bucket).getTime(), period.to.getTime()));
}

/**
 * Live flaky evolution: detected status of every case at the end of each
 * bucket (no manual marks). `samples` hold every result of the period plus the
 * newest `rules.window` of each case before it, in executedAt order. This is
 * the reference the projected evolution must match.
 */
export function evolution(
  period: ResolvedPeriod,
  samples: readonly EvolutionSample[],
  rules: FlakyRules,
): QaMetricsFlakyPoint[] {
  // Samples arrive in executedAt order, so each case's list is sorted and the
  // samples before a bucket end are a prefix of it (S8-F6: no per-bucket filter).
  const cases = [...byCase(samples).values()];
  // A case without new samples in a bucket keeps the status it had.
  const prefix = cases.map(() => 0);
  const status: Array<FlakyStatus | null> = cases.map(() => null);
  return bucketStarts(period).map((start) => {
    const end = bucketEnd(start, period);
    const endMs = end.getTime();
    const counts = Object.fromEntries(FLAKY_STATUSES.map((key) => [key, 0])) as Record<
      FlakyStatus,
      number
    >;
    cases.forEach((caseSamples, index) => {
      const previous = prefix[index]!;
      let length = previous;
      while (length < caseSamples.length && caseSamples[length]!.executedAt.getTime() < endMs) {
        length += 1;
      }
      prefix[index] = length;
      if (length > previous) {
        // analyzeFlakiness only reads the newest `window` samples.
        const from = Math.max(0, length - rules.window);
        status[index] = analyzeFlakiness(caseSamples.slice(from, length), rules).status;
      }
      const current = status[index];
      if (current !== null && current !== undefined) counts[current] += 1;
    });
    return {
      bucketStart: start.toISOString(),
      bucketEnd: end.toISOString(),
      flaky: counts.flaky,
      suspect: counts.suspect,
      failing: counts.failing,
    };
  });
}

/**
 * Every change of a case between the statuses the evolution counts, in time
 * order: at `at[i]` (epoch ms) one case went from `from[i]` to `to[i]`, where
 * 0 is any other status (or none yet) and 1/2/3 are flaky/suspect/failing.
 */
export interface FlakyTransitions {
  at: number[];
  from: number[];
  to: number[];
}

const COUNTED: readonly FlakyStatus[] = ['flaky', 'suspect', 'failing'];
const codeOf = (status: FlakyStatus): number => COUNTED.indexOf(status) + 1;

/**
 * The transitions of every case over its whole history: the status after each
 * distinct executedAt, from the same `analyzeFlakiness` over the same newest
 * `rules.window` samples the live evolution reads. Results of the same instant
 * enter together, as they do at a bucket end. `samples` in executedAt order.
 */
export function flakyTransitions(
  samples: readonly EvolutionSample[],
  rules: FlakyRules,
): FlakyTransitions {
  const events: Array<[number, number, number]> = [];
  for (const caseSamples of byCase(samples).values()) {
    let current = 0;
    for (let index = 0; index < caseSamples.length; index += 1) {
      const at = caseSamples[index]!.executedAt.getTime();
      if (index + 1 < caseSamples.length && caseSamples[index + 1]!.executedAt.getTime() === at) {
        continue;
      }
      const from = Math.max(0, index + 1 - rules.window);
      const next = codeOf(analyzeFlakiness(caseSamples.slice(from, index + 1), rules).status);
      if (next !== current) {
        events.push([at, current, next]);
        current = next;
      }
    }
  }
  events.sort((a, b) => a[0] - b[0]);
  return {
    at: events.map((event) => event[0]),
    from: events.map((event) => event[1]),
    to: events.map((event) => event[2]),
  };
}

/**
 * The evolution of any period from stored transitions: the count of each
 * status at a bucket end is every transition before it, applied in order.
 * Linear in transitions plus buckets; no result is read.
 */
export function replayEvolution(
  period: ResolvedPeriod,
  transitions: FlakyTransitions,
): QaMetricsFlakyPoint[] {
  const { at, from, to } = transitions;
  const counts = [0, 0, 0, 0];
  let next = 0;
  return bucketStarts(period).map((start) => {
    const end = bucketEnd(start, period);
    const endMs = end.getTime();
    while (next < at.length && at[next]! < endMs) {
      counts[from[next]!]! -= 1;
      counts[to[next]!]! += 1;
      next += 1;
    }
    return {
      bucketStart: start.toISOString(),
      bucketEnd: end.toISOString(),
      flaky: counts[1]!,
      suspect: counts[2]!,
      failing: counts[3]!,
    };
  });
}

/** Whether a projection built with `stored` rules answers for `current` ones. */
export function sameFlakyRules(stored: FlakyRules, current: FlakyRules): boolean {
  return (
    stored.window === current.window &&
    stored.minExecutions === current.minExecutions &&
    stored.minFlips === current.minFlips &&
    stored.minFlipRate === current.minFlipRate &&
    stored.failingTail === current.failingTail
  );
}

function byCase(samples: readonly EvolutionSample[]): Map<string, EvolutionSample[]> {
  const cases = new Map<string, EvolutionSample[]>();
  for (const sample of samples) {
    const list = cases.get(sample.testCaseId);
    if (list === undefined) cases.set(sample.testCaseId, [sample]);
    else list.push(sample);
  }
  return cases;
}
