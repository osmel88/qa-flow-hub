import {
  AnalyticsBucket,
  DEFAULT_FLAKY_RULES,
  FlakyRules,
  ResolvedPeriod,
} from '@qa-flow-hub/shared';
import { describe, expect, it } from 'vitest';
import {
  evolution,
  flakyTransitions,
  replayEvolution,
  sameFlakyRules,
} from './qa-metrics-evolution';
import { EvolutionSample } from './qa-metrics.repository';

const DAY = 24 * 60 * 60 * 1000;
const START = Date.UTC(2026, 0, 1);

/** Deterministic PRNG, so a failure reproduces. */
function mulberry32(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Results of `cases` cases over 200 days: flaky, failing, fixed and stable profiles, ties included. */
function history(seed: number, cases: number): EvolutionSample[] {
  const random = mulberry32(seed);
  const samples: EvolutionSample[] = [];
  let id = 0;
  for (let index = 0; index < cases; index += 1) {
    const profile = index % 4;
    const count = Math.floor(random() * 40);
    const rows = random() < 0.25 ? ['row-1', 'row-2'] : ['default'];
    let at = START + Math.floor(random() * 30 * DAY);
    for (let n = 0; n < count; n += 1) {
      // Some results share the instant of the previous one (parameterized rows, imports).
      if (random() > 0.15) at += Math.floor(random() * 6 * DAY);
      const failed =
        profile === 0
          ? random() < 0.5
          : profile === 1
            ? n > count / 2
            : profile === 2
              ? n < count / 3
              : random() < 0.05;
      samples.push({
        id: `r${String(id++).padStart(6, '0')}`,
        testCaseId: `case-${index}`,
        status: failed ? 'failed' : 'passed',
        executedAt: new Date(at),
        caseVersion: random() < 0.1 ? 2 : 1,
        iterationKey: rows[n % rows.length]!,
      });
    }
  }
  return samples.sort(
    (a, b) =>
      a.executedAt.getTime() - b.executedAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

/** What QaMetricsRepository.evolutionSamples reads for `period`: the live input. */
function liveInput(
  samples: readonly EvolutionSample[],
  period: ResolvedPeriod,
  window: number,
): EvolutionSample[] {
  const from = period.from.getTime();
  const before = new Map<string, EvolutionSample[]>();
  for (const sample of samples) {
    if (sample.executedAt.getTime() >= from) continue;
    before.set(sample.testCaseId, [...(before.get(sample.testCaseId) ?? []), sample]);
  }
  const kept = new Set<EvolutionSample>();
  for (const list of before.values()) for (const sample of list.slice(-window)) kept.add(sample);
  return samples.filter(
    (sample) =>
      sample.executedAt.getTime() < period.to.getTime() &&
      (sample.executedAt.getTime() >= from || kept.has(sample)),
  );
}

const period = (fromDay: number, toDay: number, bucket: AnalyticsBucket): ResolvedPeriod => ({
  from: new Date(START + fromDay * DAY + 3_600_000),
  to: new Date(START + toDay * DAY + 7_200_000),
  bucket,
});

const PERIODS: ResolvedPeriod[] = [
  period(0, 30, 'day'),
  period(40, 70, 'day'),
  period(60, 180, 'week'),
  period(-30, 200, 'month'),
  period(150, 250, 'week'),
  period(-60, -10, 'day'),
  period(199, 260, 'day'),
];

const RULES: FlakyRules[] = [
  DEFAULT_FLAKY_RULES,
  { window: 5, minExecutions: 3, minFlips: 1, minFlipRate: 0.1, failingTail: 2 },
  { window: 10, minExecutions: 10, minFlips: 3, minFlipRate: 0.5, failingTail: 4 },
];

describe('QA metrics flaky evolution projection (S8-F6)', () => {
  it('replays exactly the live evolution for every period, bucket and rule set', () => {
    for (const seed of [1, 2, 3]) {
      const samples = history(seed, 120);
      for (const rules of RULES) {
        const transitions = flakyTransitions(samples, rules);
        for (const window of PERIODS) {
          expect(replayEvolution(window, transitions)).toEqual(
            evolution(window, liveInput(samples, window, rules.window), rules),
          );
        }
      }
    }
  });

  it('matches the live evolution after new and modified results', () => {
    const samples = history(7, 60);
    const added: EvolutionSample[] = [
      ...samples,
      ...Array.from({ length: 12 }, (_, n) => ({
        id: `z${n}`,
        testCaseId: 'case-3',
        status: n % 2 === 0 ? ('failed' as const) : ('passed' as const),
        executedAt: new Date(START + (100 + n) * DAY),
        caseVersion: 1,
        iterationKey: 'default',
      })),
    ].sort((a, b) => a.executedAt.getTime() - b.executedAt.getTime());
    const modified = added.map((sample, index) =>
      index % 7 === 0
        ? {
            ...sample,
            status: sample.status === 'passed' ? ('failed' as const) : ('passed' as const),
          }
        : sample,
    );
    for (const variant of [added, modified]) {
      const transitions = flakyTransitions(variant, DEFAULT_FLAKY_RULES);
      for (const window of PERIODS) {
        expect(replayEvolution(window, transitions)).toEqual(
          evolution(
            window,
            liveInput(variant, window, DEFAULT_FLAKY_RULES.window),
            DEFAULT_FLAKY_RULES,
          ),
        );
      }
    }
  });

  it('counts nothing without results and stores only changes between counted statuses', () => {
    expect(flakyTransitions([], DEFAULT_FLAKY_RULES)).toEqual({ at: [], from: [], to: [] });
    expect(
      replayEvolution(PERIODS[0]!, { at: [], from: [], to: [] }).every((p) => p.flaky === 0),
    ).toBe(true);
    const transitions = flakyTransitions(history(4, 80), DEFAULT_FLAKY_RULES);
    transitions.from.forEach((from, index) => expect(from).not.toBe(transitions.to[index]));
    expect([...transitions.at].sort((a, b) => a - b)).toEqual(transitions.at);
  });

  it('serves a projection only for the rules it was built with', () => {
    expect(sameFlakyRules(DEFAULT_FLAKY_RULES, { ...DEFAULT_FLAKY_RULES })).toBe(true);
    expect(sameFlakyRules(DEFAULT_FLAKY_RULES, { ...DEFAULT_FLAKY_RULES, window: 10 })).toBe(false);
    expect(sameFlakyRules(DEFAULT_FLAKY_RULES, { ...DEFAULT_FLAKY_RULES, minFlipRate: 0.3 })).toBe(
      false,
    );
  });
});
