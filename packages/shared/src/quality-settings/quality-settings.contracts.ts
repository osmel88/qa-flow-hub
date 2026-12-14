import { z } from 'zod';
import { DEFAULT_FLAKY_RULES, FlakyRules } from '../flaky/flaky.contracts.js';
import {
  DEFAULT_QA_METRICS_SETTINGS,
  QaMetricsSettings,
} from '../qa-metrics/qa-metrics.contracts.js';
import {
  DEFAULT_READINESS_SETTINGS,
  READINESS_CONFIGURABLE_REASONS,
  READINESS_RULE_SEVERITIES,
  ReadinessConfigurableReason,
  ReadinessRuleSeverity,
  ReadinessSettings,
} from '../releases/release-readiness.contracts.js';

/**
 * Project quality configuration (S8-F3): the readiness, flaky detection and
 * QA metrics numbers that used to be global constants, in one versioned,
 * audited row per project. Coverage gap, risk and review settings keep their
 * own tables (S7-F9..F11) and are shown on the same screen. A project without
 * a row uses {@link DEFAULT_PROJECT_QUALITY_CONFIG}, which equals the old
 * constants, so existing projects need no backfill.
 */
export interface ProjectQualityConfig {
  readiness: ReadinessSettings;
  flaky: FlakyRules;
  qaMetrics: QaMetricsSettings;
  /** Operational notifications (S8-F5). */
  alerts: QualityAlertSettings;
}

/**
 * When the quality alerts of S8-F5 fire: how many days before its expiry an
 * acceptance is announced, and after how many days an open review is stale.
 */
export interface QualityAlertSettings {
  acceptanceExpiryNoticeDays: number;
  reviewStaleDays: number;
}

export const DEFAULT_QUALITY_ALERT_SETTINGS: QualityAlertSettings = {
  acceptanceExpiryNoticeDays: 7,
  reviewStaleDays: 5,
};

export const DEFAULT_PROJECT_QUALITY_CONFIG: ProjectQualityConfig = {
  readiness: {
    ...DEFAULT_READINESS_SETTINGS,
    severities: { ...DEFAULT_READINESS_SETTINGS.severities },
  },
  flaky: { ...DEFAULT_FLAKY_RULES },
  qaMetrics: { ...DEFAULT_QA_METRICS_SETTINGS },
  alerts: { ...DEFAULT_QUALITY_ALERT_SETTINGS },
};

/** Accepted ranges, shared by the API validation and the Web form. */
export const QUALITY_LIMITS = {
  readiness: {
    minVerdicts: { min: 1, max: 1000 },
    /** Capped at 50 %: a configuration that lets half the cases fail is not a quality gate. */
    maxFailedRate: { min: 0, max: 50 },
  },
  flaky: {
    window: { min: 5, max: 100 },
    minExecutions: { min: 2, max: 100 },
    minFlips: { min: 1, max: 99 },
    minFlipRate: { min: 0.05, max: 1 },
    failingTail: { min: 2, max: 100 },
  },
  qaMetrics: {
    minVerdicts: { min: 1, max: 1000 },
    minExecutedForDensity: { min: 1, max: 10_000 },
    defaultWindowDays: { min: 1, max: 366 },
  },
  alerts: {
    acceptanceExpiryNoticeDays: { min: 1, max: 90 },
    reviewStaleDays: { min: 1, max: 90 },
  },
} as const;

const int = (range: { min: number; max: number }) => z.number().int().min(range.min).max(range.max);
const decimal = (range: { min: number; max: number }) => z.number().min(range.min).max(range.max);

const severitiesSchema = z
  .object(
    Object.fromEntries(
      READINESS_CONFIGURABLE_REASONS.map((code) => [code, z.enum(READINESS_RULE_SEVERITIES)]),
    ) as Record<ReadinessConfigurableReason, z.ZodEnum<['warning', 'blocker']>>,
  )
  .strict();

export const readinessSettingsSchema = z
  .object({
    minVerdicts: int(QUALITY_LIMITS.readiness.minVerdicts),
    maxFailedRate: decimal(QUALITY_LIMITS.readiness.maxFailedRate),
    gateEnvironmentId: z.string().min(1).max(64).nullable(),
    severities: severitiesSchema,
  })
  .strict();

export const flakyRulesSchema = z
  .object({
    window: int(QUALITY_LIMITS.flaky.window),
    minExecutions: int(QUALITY_LIMITS.flaky.minExecutions),
    minFlips: int(QUALITY_LIMITS.flaky.minFlips),
    minFlipRate: decimal(QUALITY_LIMITS.flaky.minFlipRate),
    failingTail: int(QUALITY_LIMITS.flaky.failingTail),
  })
  .strict()
  .superRefine((rules, context) => {
    const within = (key: 'minExecutions' | 'failingTail') => {
      if (rules[key] > rules.window) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: `${key} cannot exceed the window (${rules.window})`,
        });
      }
    };
    within('minExecutions');
    within('failingTail');
    if (rules.minFlips >= rules.window) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['minFlips'],
        message: `minFlips must be lower than the window (${rules.window})`,
      });
    }
  });

export const qaMetricsSettingsSchema = z
  .object({
    minVerdicts: int(QUALITY_LIMITS.qaMetrics.minVerdicts),
    minExecutedForDensity: int(QUALITY_LIMITS.qaMetrics.minExecutedForDensity),
    defaultWindowDays: int(QUALITY_LIMITS.qaMetrics.defaultWindowDays),
  })
  .strict();

export const qualityAlertSettingsSchema = z
  .object({
    acceptanceExpiryNoticeDays: int(QUALITY_LIMITS.alerts.acceptanceExpiryNoticeDays),
    reviewStaleDays: int(QUALITY_LIMITS.alerts.reviewStaleDays),
  })
  .strict();

/** `alerts` may be omitted by clients written before S8-F5; it then takes the defaults. */
export const projectQualityConfigSchema = z
  .object({
    readiness: readinessSettingsSchema,
    flaky: flakyRulesSchema,
    qaMetrics: qaMetricsSettingsSchema,
    alerts: qualityAlertSettingsSchema.default(DEFAULT_QUALITY_ALERT_SETTINGS),
  })
  .strict();

/** `version`: the version the editor read (0 while on defaults); a mismatch is a 409. */
export const updateProjectQualitySettingsSchema = z
  .object({
    version: z.number().int().min(0),
    config: projectQualityConfigSchema,
  })
  .strict();
export type UpdateProjectQualitySettingsInput = z.infer<typeof updateProjectQualitySettingsSchema>;

/**
 * Tolerant reader of a stored configuration: each section that does not
 * validate (e.g. written by a newer schema) falls back to its defaults, and a
 * missing severity reads as `warning`.
 */
export function readQualityConfig(raw: unknown): ProjectQualityConfig {
  const value = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const section = <T>(schema: z.ZodType<T>, input: unknown, fallback: T): T => {
    const parsed = schema.safeParse(input);
    return parsed.success ? parsed.data : fallback;
  };
  const readiness =
    typeof value['readiness'] === 'object' && value['readiness'] !== null
      ? (value['readiness'] as Record<string, unknown>)
      : {};
  const severities = {
    ...DEFAULT_READINESS_SETTINGS.severities,
    ...(typeof readiness['severities'] === 'object' && readiness['severities'] !== null
      ? (readiness['severities'] as Record<string, ReadinessRuleSeverity>)
      : {}),
  };
  return {
    readiness: section(
      readinessSettingsSchema,
      { ...readiness, severities: pick(severities) },
      DEFAULT_PROJECT_QUALITY_CONFIG.readiness,
    ),
    flaky: section(flakyRulesSchema, value['flaky'], DEFAULT_PROJECT_QUALITY_CONFIG.flaky),
    qaMetrics: section(
      qaMetricsSettingsSchema,
      value['qaMetrics'],
      DEFAULT_PROJECT_QUALITY_CONFIG.qaMetrics,
    ),
    alerts: section(
      qualityAlertSettingsSchema,
      value['alerts'],
      DEFAULT_PROJECT_QUALITY_CONFIG.alerts,
    ),
  };
}

function pick(
  severities: Record<string, ReadinessRuleSeverity>,
): Record<ReadinessConfigurableReason, ReadinessRuleSeverity> {
  return Object.fromEntries(
    READINESS_CONFIGURABLE_REASONS.map((code) => [code, severities[code] ?? 'warning']),
  ) as Record<ReadinessConfigurableReason, ReadinessRuleSeverity>;
}

/** Settings of one project with the version that identifies them in history. */
export interface QualityConfigInForce {
  /** 0 = defaults (no row yet). */
  version: number;
  config: ProjectQualityConfig;
}

export interface ProjectQualitySettingsView extends QualityConfigInForce {
  projectId: string;
  /** False while the project still uses the defaults. */
  customized: boolean;
  defaults: ProjectQualityConfig;
  /** The configured gate environment, or null (none, or archived/deleted). */
  gateEnvironment: { id: string; name: string } | null;
  gateEnvironmentUnavailable: boolean;
  updatedAt: string | null;
  updatedBy: { id: string; fullName: string } | null;
}
