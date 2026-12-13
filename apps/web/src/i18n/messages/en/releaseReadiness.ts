export const releaseReadiness = {
  'releaseReadiness.title': 'Release readiness',
  'releaseReadiness.description':
    'Derived on every visit from quality gates, runs, plans, cycles, defects, coverage gaps, risk, flaky tests and exploratory sessions. Publishing the release stores a snapshot.',
  'releaseReadiness.printable': 'Printable readiness report',
  'releaseReadiness.printTitle': 'Readiness report',
  'releaseReadiness.project': 'Project',
  'releaseReadiness.release': 'Release',
  'releaseReadiness.generated': 'Generated',
  'releaseReadiness.computedAt': 'Computed {date}',
  'releaseReadiness.thresholds':
    'Thresholds: at least {minVerdicts} verdicts; failed rate at most {maxFailedRate}%.',
  'releaseReadiness.decisionLabel': 'Decision',
  'releaseReadiness.decision.go': 'GO',
  'releaseReadiness.decision.go_with_risks': 'GO WITH RISKS',
  'releaseReadiness.decision.no_go': 'NO-GO',
  'releaseReadiness.decision.insufficient_data': 'INSUFFICIENT DATA',
  'releaseReadiness.summary.go': 'Ready to release: no blockers and no risks were found.',
  'releaseReadiness.summary.go_with_risks':
    'Can be released with {warnings, plural, one {# accepted risk} other {# accepted risks}} and no blockers.',
  'releaseReadiness.summary.no_go':
    'Not ready: {blockers, plural, one {# blocker} other {# blockers}} must be resolved first.',
  'releaseReadiness.summary.insufficient_data': 'Not enough evidence yet to decide responsibly.',
  'releaseReadiness.reasons': 'Reasons',
  'releaseReadiness.blockers': 'Blockers',
  'releaseReadiness.warnings': 'Warnings',
  'releaseReadiness.none': 'None.',
  'releaseReadiness.andMore': 'and {count} more',
  'releaseReadiness.source.quality_gates': 'quality gates',
  'releaseReadiness.source.execution': 'QA execution',
  'releaseReadiness.source.defects': 'defects',
  'releaseReadiness.source.test_cycles': 'test cycles',
  'releaseReadiness.source.test_plans': 'test plans',
  'releaseReadiness.source.coverage': 'coverage gaps',
  'releaseReadiness.source.flaky': 'flaky detection',
  'releaseReadiness.source.exploratory': 'exploratory testing',
  'releaseReadiness.source.risk': 'risk-based testing',
  'releaseReadiness.source.review': 'test case review',
  'releaseReadiness.reason.required_gate_failed':
    '{count, plural, one {# required quality gate failed} other {# required quality gates failed}}.',
  'releaseReadiness.reason.critical_defects_open':
    '{count, plural, one {# blocker/critical defect remains open} other {# blocker/critical defects remain open}}.',
  'releaseReadiness.reason.failed_rate_above_threshold':
    'The failed rate is above the {max}% threshold ({count, plural, one {# failed case} other {# failed cases}}).',
  'releaseReadiness.reason.required_plan_incomplete':
    '{count, plural, one {# required test plan is} other {# required test plans are}} not completed.',
  'releaseReadiness.reason.optional_cycle_incomplete':
    '{count, plural, one {# optional test cycle is} other {# optional test cycles are}} not completed.',
  'releaseReadiness.reason.gate_environment_unavailable':
    'The environment configured for quality gates is archived or deleted; choose another one in the quality configuration.',
  'releaseReadiness.configurationDefaults': 'Project quality configuration: defaults.',
  'releaseReadiness.configurationVersion': 'Project quality configuration: version {version}.',
  'releaseReadiness.configurationGates': 'Quality gates evaluated for {environment}.',
  'releaseReadiness.configurationLink': 'Quality configuration',
  'releaseReadiness.reason.cycle_incomplete':
    '{count, plural, one {# test cycle of the release is} other {# test cycles of the release are}} not completed.',
  'releaseReadiness.reason.high_defects_open':
    '{count, plural, one {# major defect remains open} other {# major defects remain open}}.',
  'releaseReadiness.reason.defects_reopened':
    '{count, plural, one {# defect was reopened} other {# defects were reopened}}.',
  'releaseReadiness.reason.flaky_tests':
    '{count, plural, one {# test case is} other {# test cases are}} flaky, suspect or failing repeatedly.',
  'releaseReadiness.reason.executions_pending':
    '{count, plural, one {# test case is} other {# test cases are}} not executed yet.',
  'releaseReadiness.reason.tests_failed':
    '{count, plural, one {# test case failed} other {# test cases failed}}.',
  'releaseReadiness.reason.tests_blocked':
    '{count, plural, one {# test case is} other {# test cases are}} blocked.',
  'releaseReadiness.reason.optional_gate_failed':
    '{count, plural, one {# optional quality gate failed} other {# optional quality gates failed}}.',
  'releaseReadiness.reason.required_gate_pending':
    '{count, plural, one {# required quality gate is} other {# required quality gates are}} pending.',
  'releaseReadiness.reason.plan_incomplete':
    '{count, plural, one {# test plan is} other {# test plans are}} not completed.',
  'releaseReadiness.reason.exploratory_incomplete':
    '{count, plural, one {# exploratory session is} other {# exploratory sessions are}} not finished.',
  'releaseReadiness.reason.findings_open':
    '{count, plural, one {# exploratory bug finding has} other {# exploratory bug findings have}} no defect yet.',
  'releaseReadiness.reason.requirement_uncovered':
    '{count, plural, one {# requirement has} other {# requirements have}} no effective test case.',
  'releaseReadiness.reason.work_item_uncovered':
    '{count, plural, one {# work item has} other {# work items have}} no effective test case.',
  'releaseReadiness.reason.covered_not_executed':
    '{count, plural, one {# covered item has} other {# covered items have}} no recent valid execution.',
  'releaseReadiness.reason.coverage_failing':
    '{count, plural, one {# item has} other {# items have}} failing or blocked coverage.',
  'releaseReadiness.reason.coverage_gaps_accepted':
    '{count, plural, one {# coverage gap is} other {# coverage gaps are}} accepted with a justification.',
  'releaseReadiness.gapAccepted': 'Accepted by {user}: “{justification}”',
  'releaseReadiness.gapExpires': 'until {date}',
  'releaseReadiness.gapStillBlocks': 'accepted, still blocking',
  'releaseReadiness.gapPriority': 'priority {priority}',
  'releaseReadiness.reason.critical_risk_uncovered':
    '{count, plural, one {# critical-risk item has} other {# critical-risk items have}} no test case.',
  'releaseReadiness.reason.critical_risk_not_executed':
    '{count, plural, one {# critical-risk item was} other {# critical-risk items were}} not executed.',
  'releaseReadiness.reason.high_risk_uncovered':
    '{count, plural, one {# high-risk item has} other {# high-risk items have}} no test case.',
  'releaseReadiness.reason.high_risk_not_executed':
    '{count, plural, one {# high-risk item was} other {# high-risk items were}} not executed.',
  'releaseReadiness.reason.cases_not_approved':
    '{count, plural, one {# release case is} other {# release cases are}} not approved at their current version.',
  'releaseReadiness.reason.high_risk_not_approved':
    '{count, plural, one {# high/critical-risk case is} other {# high/critical-risk cases are}} not approved.',
  'releaseReadiness.reason.not_enough_verdicts':
    'Only {count, plural, one {# verdict} other {# verdicts}} recorded; at least {min} are needed.',
  'releaseReadiness.reason.all_checks_passed':
    'No blockers or risks: required gates pass and every check is clean.',
  'releaseReadiness.qualityGates': 'Quality gates',
  'releaseReadiness.requiredResult': 'Required gates: {result} ({count})',
  'releaseReadiness.noGates': 'No quality gate applies to this release.',
  'releaseReadiness.gate': 'Gate',
  'releaseReadiness.required': 'Required',
  'releaseReadiness.result': 'Result',
  'releaseReadiness.yes': 'Yes',
  'releaseReadiness.no': 'No',
  'releaseReadiness.gateResult.passed': 'Passed',
  'releaseReadiness.gateResult.failed': 'Failed',
  'releaseReadiness.gateResult.pending': 'Pending',
  'releaseReadiness.gateResult.not_applicable': 'Not applicable',
  'releaseReadiness.execution': 'QA execution',
  'releaseReadiness.runs': 'Runs',
  'releaseReadiness.planned': 'Planned',
  'releaseReadiness.executed': 'Executed',
  'releaseReadiness.pending': 'Pending',
  'releaseReadiness.passed': 'Passed',
  'releaseReadiness.failed': 'Failed',
  'releaseReadiness.blocked': 'Blocked',
  'releaseReadiness.passRate': 'Pass rate',
  'releaseReadiness.failedRate': 'Failed rate',
  'releaseReadiness.blockedRate': 'Blocked rate',
  'releaseReadiness.progress': 'Progress',
  'releaseReadiness.sampleTooSmall': 'Fewer than {min} verdicts: rates are not shown.',
  'releaseReadiness.plansCycles': 'Test plans and cycles',
  'releaseReadiness.noPlansCycles': 'No test plan or cycle targets this release.',
  'releaseReadiness.kind': 'Type',
  'releaseReadiness.plan': 'Plan',
  'releaseReadiness.cycle': 'Cycle',
  'releaseReadiness.name': 'Name',
  'releaseReadiness.status': 'Status',
  'releaseReadiness.completion': 'Completion',
  'releaseReadiness.defects': 'Defects',
  'releaseReadiness.openDefects': 'Open',
  'releaseReadiness.reopened': 'Reopened',
  'releaseReadiness.requirements': 'Requirements coverage',
  'releaseReadiness.totalRequirements': 'Requirements',
  'releaseReadiness.covered': 'Covered',
  'releaseReadiness.uncovered': 'Without tests',
  'releaseReadiness.coveredNotExecuted': 'Covered, not executed',
  'releaseReadiness.failingRequirements': 'With failing tests',
  'releaseReadiness.coverage': 'Coverage',
  'releaseReadiness.flaky': 'Flaky tests',
  'releaseReadiness.flakyCount': 'Flaky',
  'releaseReadiness.suspect': 'Suspect',
  'releaseReadiness.failing': 'Failing',
  'releaseReadiness.confirmed': 'Confirmed',
  'releaseReadiness.dismissed': 'Dismissed',
  'releaseReadiness.exploratory': 'Exploratory testing',
  'releaseReadiness.risk': 'Risk-based testing',
  'releaseReadiness.riskCritical': 'Critical-risk items',
  'releaseReadiness.riskHigh': 'High-risk items',
  'releaseReadiness.riskUncovered': 'High/critical without tests',
  'releaseReadiness.riskNotExecuted': 'High/critical not executed',
  'releaseReadiness.sessions': 'Sessions',
  'releaseReadiness.incompleteSessions': 'Not finished',
  'releaseReadiness.findings': 'Findings',
  'releaseReadiness.openFindings': 'Bugs without defect',
  'releaseReadiness.convertedFindings': 'Linked to a defect',
} as const;
