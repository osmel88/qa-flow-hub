import { describe, expect, it } from 'vitest';
import {
  FLAKY_FAILING_TAIL,
  FLAKY_MIN_EXECUTIONS,
  FLAKY_MIN_FLIPS,
  FLAKY_MIN_FLIP_RATE,
  FLAKY_WINDOW,
} from '../flaky/flaky.contracts.js';
import {
  QA_METRICS_MIN_EXECUTED_FOR_DENSITY,
  QA_METRICS_MIN_VERDICTS,
} from '../qa-metrics/qa-metrics.contracts.js';
import {
  READINESS_CONFIGURABLE_REASONS,
  READINESS_MAX_FAILED_RATE,
  READINESS_MIN_VERDICTS,
} from '../releases/release-readiness.contracts.js';
import {
  DEFAULT_PROJECT_QUALITY_CONFIG,
  projectQualityConfigSchema,
  readQualityConfig,
  updateProjectQualitySettingsSchema,
} from './quality-settings.contracts.js';

const config = () => structuredClone(DEFAULT_PROJECT_QUALITY_CONFIG);

describe('project quality configuration', () => {
  it('defaults to the former global constants, so existing projects behave the same', () => {
    expect(DEFAULT_PROJECT_QUALITY_CONFIG).toEqual({
      readiness: {
        minVerdicts: READINESS_MIN_VERDICTS,
        maxFailedRate: READINESS_MAX_FAILED_RATE,
        gateEnvironmentId: null,
        severities: Object.fromEntries(READINESS_CONFIGURABLE_REASONS.map((c) => [c, 'warning'])),
      },
      flaky: {
        window: FLAKY_WINDOW,
        minExecutions: FLAKY_MIN_EXECUTIONS,
        minFlips: FLAKY_MIN_FLIPS,
        minFlipRate: FLAKY_MIN_FLIP_RATE,
        failingTail: FLAKY_FAILING_TAIL,
      },
      qaMetrics: {
        minVerdicts: QA_METRICS_MIN_VERDICTS,
        minExecutedForDensity: QA_METRICS_MIN_EXECUTED_FOR_DENSITY,
        defaultWindowDays: 30,
      },
      alerts: { acceptanceExpiryNoticeDays: 7, reviewStaleDays: 5 },
    });
    expect(projectQualityConfigSchema.safeParse(config()).success).toBe(true);
  });

  it('rejects values out of range, wrong types and unknown keys', () => {
    const bad = (mutate: (c: ReturnType<typeof config>) => void) => {
      const value = config();
      mutate(value);
      return projectQualityConfigSchema.safeParse(value).success;
    };
    expect(bad((c) => (c.readiness.minVerdicts = 0))).toBe(false);
    expect(bad((c) => (c.readiness.minVerdicts = 2.5))).toBe(false);
    expect(bad((c) => (c.readiness.maxFailedRate = 51))).toBe(false);
    expect(bad((c) => (c.readiness.maxFailedRate = 12.5))).toBe(true);
    expect(bad((c) => (c.flaky.window = 4))).toBe(false);
    expect(bad((c) => (c.flaky.minFlipRate = 0))).toBe(false);
    expect(bad((c) => (c.qaMetrics.defaultWindowDays = 367))).toBe(false);
    expect(
      bad((c) => ((c.readiness.severities as Record<string, string>)['tests_failed'] = 'fatal')),
    ).toBe(false);
    expect(
      bad((c) => ((c.readiness.severities as Record<string, string>)['plan_x'] = 'warning')),
    ).toBe(false);
    expect(bad((c) => ((c.flaky as unknown as Record<string, number>)['extra'] = 1))).toBe(false);
  });

  it('checks the flaky rules against their window', () => {
    const issues = (flaky: Partial<ReturnType<typeof config>['flaky']>) => {
      const result = projectQualityConfigSchema.safeParse({
        ...config(),
        flaky: { ...config().flaky, ...flaky },
      });
      return result.success ? [] : result.error.issues.map((issue) => issue.path.join('.'));
    };
    expect(issues({ window: 10, minExecutions: 11 })).toEqual(['flaky.minExecutions']);
    expect(issues({ window: 10, failingTail: 12 })).toEqual(['flaky.failingTail']);
    expect(issues({ window: 10, minFlips: 10 })).toEqual(['flaky.minFlips']);
    expect(issues({ window: 10, minExecutions: 10, failingTail: 10, minFlips: 9 })).toEqual([]);
  });

  it('requires the version the editor read', () => {
    expect(updateProjectQualitySettingsSchema.safeParse({ config: config() }).success).toBe(false);
    expect(
      updateProjectQualitySettingsSchema.safeParse({ version: 0, config: config() }).success,
    ).toBe(true);
  });

  it('reads stored configuration tolerantly, section by section', () => {
    expect(readQualityConfig(null)).toEqual(DEFAULT_PROJECT_QUALITY_CONFIG);
    const stored = config();
    stored.flaky.window = 30;
    stored.readiness.severities.tests_failed = 'blocker';
    expect(readQualityConfig(stored)).toEqual(stored);
    // A missing severity (e.g. a rule added later) reads as a warning.
    const { tests_blocked: _dropped, ...partial } = stored.readiness.severities;
    const read = readQualityConfig({
      ...stored,
      readiness: { ...stored.readiness, severities: partial },
    });
    expect(read.readiness.severities.tests_blocked).toBe('warning');
    expect(read.readiness.severities.tests_failed).toBe('blocker');
    // An invalid section falls back to its defaults; the others are kept.
    const broken = readQualityConfig({ ...stored, qaMetrics: { minVerdicts: -1 } });
    expect(broken.qaMetrics).toEqual(DEFAULT_PROJECT_QUALITY_CONFIG.qaMetrics);
    expect(broken.flaky.window).toBe(30);
  });
});
