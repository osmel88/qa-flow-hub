export const qualitySettings = {
  'qualitySettings.title': 'Quality configuration',
  'qualitySettings.description':
    'The rules this project uses for release readiness, flaky detection and QA metrics, plus the risk, coverage gap and review settings. Changes apply from now on: published readiness snapshots keep the configuration they were computed with.',
  'qualitySettings.status.defaults': 'Using the defaults: nothing has been changed yet.',
  'qualitySettings.status.custom': 'Version {version}, saved {date} by {user}.',
  'qualitySettings.readOnly':
    'You can see this configuration; changing it needs the risk management permission.',
  'qualitySettings.default': 'Default: {value}',
  'qualitySettings.range': 'Allowed: {min} to {max}.',
  'qualitySettings.integer': 'Use a whole number.',
  'qualitySettings.save': 'Save configuration',
  'qualitySettings.saving': 'Saving…',
  'qualitySettings.saved': 'Configuration saved (version {version}).',
  'qualitySettings.restoreDefaults': 'Fill in the defaults',
  'qualitySettings.conflict':
    'Someone else changed the configuration meanwhile. Reload the page and apply your change again.',
  'qualitySettings.failed': 'The configuration could not be saved.',
  'qualitySettings.invalid': 'Fix the highlighted values before saving.',
  'qualitySettings.section.readiness': 'Release readiness',
  'qualitySettings.section.readinessHelp':
    'When a release is GO, GO WITH RISKS, NO-GO or has insufficient data. Plans and cycles are marked as required on their own pages: an unfinished required one blocks, an optional one only warns.',
  'qualitySettings.readiness.minVerdicts': 'Minimum verdicts',
  'qualitySettings.readiness.minVerdictsHelp':
    'Passed, failed and blocked results needed before readiness can say GO; below it the decision is INSUFFICIENT DATA.',
  'qualitySettings.readiness.maxFailedRate': 'Maximum failed rate (%)',
  'qualitySettings.readiness.maxFailedRateHelp':
    'A failed rate above this percentage is a blocker (NO-GO).',
  'qualitySettings.readiness.gateEnvironment': 'Environment for quality gates',
  'qualitySettings.readiness.gateEnvironmentHelp':
    'Readiness evaluates the quality gates of this environment. Without one, only the gates that apply to every environment count.',
  'qualitySettings.readiness.gateEnvironmentNone': 'None (project-wide gates)',
  'qualitySettings.readiness.gateEnvironmentUnavailable':
    'The configured environment was archived or deleted: readiness reports a blocker until another one is chosen.',
  'qualitySettings.readiness.severities': 'Warnings that should block',
  'qualitySettings.readiness.severitiesHelp':
    'Each of these is a warning (GO WITH RISKS) by default; set it to blocker to make it a NO-GO. Failed required gates, blocker/critical defects, the failed rate, required plans and cycles and critical coverage gaps always block.',
  'qualitySettings.severity.warning': 'Warning',
  'qualitySettings.severity.blocker': 'Blocker',
  'qualitySettings.reason.required_gate_pending': 'A required quality gate is pending',
  'qualitySettings.reason.optional_gate_failed': 'An optional quality gate failed',
  'qualitySettings.reason.high_defects_open': 'Major defects are open',
  'qualitySettings.reason.defects_reopened': 'Defects were reopened',
  'qualitySettings.reason.tests_failed': 'Test cases failed',
  'qualitySettings.reason.tests_blocked': 'Test cases are blocked',
  'qualitySettings.reason.executions_pending': 'Test cases are not executed yet',
  'qualitySettings.reason.flaky_tests': 'Flaky, suspect or repeatedly failing cases',
  'qualitySettings.reason.exploratory_incomplete': 'Exploratory sessions are not finished',
  'qualitySettings.reason.findings_open': 'Exploratory bug findings have no defect',
  'qualitySettings.section.flaky': 'Flaky detection',
  'qualitySettings.section.flakyHelp':
    'How the classifier reads the latest results of each test case. The algorithm does not change, only its numbers.',
  'qualitySettings.flaky.window': 'Results considered per case',
  'qualitySettings.flaky.windowHelp': 'Only the latest passed/failed results are read.',
  'qualitySettings.flaky.minExecutions': 'Minimum results',
  'qualitySettings.flaky.minExecutionsHelp':
    'Fewer results than this is "insufficient data", never flaky. At most the results considered.',
  'qualitySettings.flaky.minFlips': 'Minimum flips',
  'qualitySettings.flaky.minFlipsHelp':
    'Changes between pass and fail needed to call a case flaky. Lower than the results considered.',
  'qualitySettings.flaky.minFlipRate': 'Minimum flip rate (0–1)',
  'qualitySettings.flaky.minFlipRateHelp':
    'Flips divided by comparisons, e.g. 0.25 = one result in four changes.',
  'qualitySettings.flaky.failingTail': 'Consecutive failures for "failing"',
  'qualitySettings.flaky.failingTailHelp':
    'A case that is not flaky and fails this many times in a row is a stable failure. At most the results considered.',
  'qualitySettings.flaky.notAboveWindow': 'Cannot be more than the results considered ({window}).',
  'qualitySettings.flaky.belowWindow': 'Must be lower than the results considered ({window}).',
  'qualitySettings.section.qaMetrics': 'QA metrics',
  'qualitySettings.section.qaMetricsHelp':
    'When the dashboard shows a percentage instead of "not enough data", and which period it opens with.',
  'qualitySettings.qaMetrics.minVerdicts': 'Minimum verdicts for rates',
  'qualitySettings.qaMetrics.minVerdictsHelp':
    'Pass, failed and blocked rates are hidden below this many verdicts.',
  'qualitySettings.qaMetrics.minExecutedForDensity': 'Minimum executed cases for defect density',
  'qualitySettings.qaMetrics.minExecutedForDensityHelp':
    'Defect density is hidden below this many executed run cases.',
  'qualitySettings.qaMetrics.defaultWindowDays': 'Default period (days)',
  'qualitySettings.qaMetrics.defaultWindowDaysHelp':
    'Used when no dates are chosen; also the execution window of the quality trend.',
  'qualitySettings.section.alerts': 'Quality alerts',
  'qualitySettings.section.alertsHelp':
    'When the project sends operational notifications. Each person can turn them off in their profile.',
  'qualitySettings.alerts.acceptanceExpiryNoticeDays': 'Acceptance expiry notice (days)',
  'qualitySettings.alerts.acceptanceExpiryNoticeDaysHelp':
    'How many days before a temporary gap acceptance expires its author (or the risk managers) is told.',
  'qualitySettings.alerts.reviewStaleDays': 'Overdue review after (days)',
  'qualitySettings.alerts.reviewStaleDaysHelp':
    'An open test case review is reminded to its pending reviewers and its submitter after this many days.',
  'qualitySettings.section.other': 'Risk, coverage gaps and review',
  'qualitySettings.section.otherHelp':
    'These settings keep their own forms and permissions; they are shown here so every quality rule of the project is in one place.',
} as const;
