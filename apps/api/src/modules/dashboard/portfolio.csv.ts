import type { Measured, OrganizationPortfolioView, PortfolioProjectRow } from '@qa-flow-hub/shared';
import { csvDocument } from '../exports/csv-writer';

const HEADER = [
  'Project key',
  'Project',
  'Health',
  'Health reasons',
  'Release',
  'Release status',
  'Readiness',
  'Readiness captured at',
  'Open defects',
  'Critical defects',
  'High defects',
  'High risk',
  'Critical risk',
  'Coverage gaps',
  'Critical gaps',
  'High gaps',
  'Pass rate (%)',
  'Verdicts',
  'Flaky',
  'Suspect',
  'Trend',
  'Last activity',
  'Metrics as of',
] as const;

/** "insufficient data (3/5)" or "not tracked yet": never a 0 that means "no data". */
function missing(measured: Exclude<Measured<unknown>, { state: 'value' }>): string {
  return measured.state === 'insufficient_data'
    ? `insufficient data (${measured.sample}/${measured.required})`
    : measured.reason.replace(/_/g, ' ');
}

function pick<T>(measured: Measured<T>, value: (v: T) => string | number): string | number {
  return measured.state === 'value' ? value(measured.value) : missing(measured);
}

function line(row: PortfolioProjectRow): Array<string | number | null> {
  return [
    row.key,
    row.name,
    row.health.status,
    row.health.reasons.map((reason) => reason.code).join('; '),
    row.release === null ? null : `${row.release.name} ${row.release.version}`,
    row.release?.status ?? null,
    pick(row.readiness, (r) => r.decision),
    row.readiness.state === 'value' ? row.readiness.value.capturedAt : null,
    row.defects.open,
    row.defects.critical,
    row.defects.high,
    pick(row.risk, (r) => r.high),
    pick(row.risk, (r) => r.critical),
    pick(row.gaps, (g) => g.total),
    pick(row.gaps, (g) => g.critical),
    pick(row.gaps, (g) => g.high),
    pick(row.passRate, (p) => p.rate),
    pick(row.passRate, (p) => p.verdicts),
    pick(row.flaky, (f) => f.flaky),
    pick(row.flaky, (f) => f.suspect),
    pick(row.trend, (t) => t.direction),
    row.lastActivityAt,
    row.trackedAt,
  ];
}

/** The rows of the view exactly as filtered; cells go through formula neutralization. */
export function portfolioCsv(view: OrganizationPortfolioView): string {
  return csvDocument(HEADER, view.projects.map(line));
}
