/** Historical snapshots and trends (S8-F2). */
export const history = {
  'history.snapshots.title': 'Readiness snapshots',
  'history.snapshots.description':
    'Frozen readiness evidence: captured automatically when the release is published, and on demand while it is open. A snapshot never changes.',
  'history.snapshots.none': 'No snapshot captured yet.',
  'history.snapshots.publishedWithout':
    'This release was published before readiness snapshots existed: there is no stored evidence of its publication.',
  'history.snapshots.capture': 'Capture snapshot',
  'history.snapshots.captured': 'Snapshot captured.',
  'history.snapshots.trigger': 'Trigger',
  'history.snapshots.trigger.released': 'Publication',
  'history.snapshots.trigger.manual': 'Manual',
  'history.snapshots.capturedAt': 'Captured',
  'history.snapshots.capturedBy': 'By',
  'history.snapshots.decision': 'Decision',
  'history.snapshots.counts': 'Blockers / warnings',
  'history.snapshots.open': 'Open report',
  'history.snapshots.printTitle': 'Readiness snapshot',
  'history.snapshots.frozen':
    '{trigger} snapshot captured {date} by {user}. It does not change with later data.',
  'history.snapshots.incompatible':
    'This snapshot was written by a newer version; some sections may be missing.',
  'history.snapshots.settings': 'Configuration in force',
  'history.snapshots.quality':
    'Quality configuration version {version}: at least {minVerdicts} verdicts, failed rate at most {maxFailedRate}%.',
  'history.snapshots.qualityDefaults':
    'Quality configuration: defaults (at least {minVerdicts} verdicts, failed rate at most {maxFailedRate}%).',
  'history.snapshots.qualityUnknown':
    'Quality configuration: not recorded (captured before project quality settings existed).',
  'history.snapshots.settingsLine':
    'Recent execution window: {days} days · blocked counts as evidence: {blocked} · test case review required: {review}',
  'history.yes': 'yes',
  'history.no': 'no',
  'history.gapTrend.title': 'Coverage gap trend',
  'history.gapTrend.description':
    'Open gaps at the end of each day, replayed from the gap history. History starts when this feature was deployed; earlier days are not reconstructed.',
  'history.gapTrend.none':
    'No history recorded yet. The first history pass records the current gaps as a baseline.',
  'history.trackedSince': 'Tracked since {date}.',
  'history.gapTrend.date': 'Day',
  'history.gapTrend.total': 'Open',
  'history.gapTrend.critical': 'Critical',
  'history.gapTrend.high': 'High',
  'history.gapTrend.accepted': 'Accepted',
  'history.gapTrend.opened': 'Opened',
  'history.gapTrend.resolved': 'Resolved',
  'history.gapHistory.show': 'History',
  'history.gapHistory.hide': 'Hide history',
  'history.gapHistory.none': 'No events recorded since tracking started.',
  'history.gapHistory.from': '(was {type})',
  'history.gapHistory.event.baseline': 'Present when tracking started',
  'history.gapHistory.event.opened': 'Opened',
  'history.gapHistory.event.changed': 'Changed',
  'history.gapHistory.event.accepted': 'Accepted',
  'history.gapHistory.event.revoked': 'Acceptance revoked',
  'history.gapHistory.event.expired': 'Acceptance expired',
  'history.gapHistory.event.resolved': 'Resolved',
  'history.quality.title': 'Quality trend',
  'history.quality.description':
    "A point is stored only when the project's quality metrics or configuration change. There is no data from before this feature was deployed.",
  'history.quality.none': 'No quality history recorded yet.',
  'history.quality.chart': 'Pass rate and requirement coverage per day',
  'history.quality.passRate': 'Pass rate',
  'history.quality.coverage': 'Requirement coverage',
  'history.quality.recordedAt': 'Recorded',
  'history.quality.gaps': 'Open gaps',
  'history.quality.criticalUncovered': 'Critical uncovered',
  'history.quality.openDefects': 'Open defects',
  'history.quality.flaky': 'Flaky',
  'history.quality.riskCritical': 'Critical risk items',
  'history.quality.readiness': 'Readiness snapshots in the period',
  'history.quality.release': 'Release',
};
