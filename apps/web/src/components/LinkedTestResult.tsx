import type { LinkedTestCaseView } from '@qa-flow-hub/shared';
import { Badge } from '@qa-flow-hub/ui';
import { Link } from 'react-router-dom';
import { t } from '../i18n/i18n';
import { formatDateTime } from '../i18n/format';
import { humanize, toneFor } from './status';

/**
 * The newest result of a test case linked to a work item. A member who cannot
 * read test runs sees "Result not available", never "Not executed yet", so a
 * missing permission is not mistaken for a missing execution.
 */
export function LinkedTestResult({
  row,
}: {
  row: Pick<LinkedTestCaseView, 'lastResultAvailable' | 'lastResult'>;
}): React.JSX.Element {
  if (!row.lastResultAvailable) {
    return <span className="muted">{t('workItemDetail.resultUnavailable')}</span>;
  }
  if (row.lastResult === null) {
    return <span className="muted">{t('workItemDetail.notExecutedYet')}</span>;
  }
  return (
    <span>
      <Badge tone={toneFor(row.lastResult.status)}>{humanize(row.lastResult.status)}</Badge>{' '}
      <Link to={`/test-runs/${row.lastResult.testRunId}`}>{row.lastResult.testRunName}</Link>{' '}
      <span className="muted">{formatDateTime(row.lastResult.executedAt)}</span>
    </span>
  );
}
