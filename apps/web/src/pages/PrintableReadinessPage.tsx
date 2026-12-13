import { DataState } from '@qa-flow-hub/ui';
import { useQuery } from '@tanstack/react-query';
import { useParams, useSearchParams } from 'react-router-dom';
import { releasesApi } from '../api/endpoints';
import { SnapshotSettings, triggerLabel } from '../components/History';
import { ReadinessReport } from '../components/ReleaseReadiness';
import { t } from '../i18n/i18n';
import { formatDateTime } from '../i18n/format';
import { PrintToolbar } from './PrintableMatrixPage';

/**
 * Print-friendly release readiness report (S7-F8), from the same API view as
 * Release Detail; `?snapshot=` prints a stored snapshot (S8-F2) instead.
 */
export function PrintableReadinessPage(): React.JSX.Element {
  const { releaseId = '' } = useParams();
  const [params] = useSearchParams();
  const snapshotId = params.get('snapshot');
  const readiness = useQuery({
    queryKey: ['releases', 'readiness', releaseId],
    queryFn: () => releasesApi.readiness(releaseId),
    enabled: snapshotId === null,
  });
  const snapshot = useQuery({
    queryKey: ['releases', 'readiness', releaseId, 'snapshots', snapshotId],
    queryFn: () => releasesApi.snapshot(releaseId, snapshotId ?? ''),
    enabled: snapshotId !== null,
  });
  const active = snapshotId === null ? readiness : snapshot;
  const view = snapshotId === null ? readiness.data : snapshot.data?.view;
  const stored = snapshot.data;

  return (
    <main className="print-page">
      <PrintToolbar />
      <DataState isPending={active.isPending} error={active.error}>
        {view !== undefined && (
          <>
            <h1>
              {snapshotId === null
                ? t('releaseReadiness.printTitle')
                : t('history.snapshots.printTitle')}
              : {view.release.name} · {view.release.version}
            </h1>
            <p className="muted">
              {t('releaseReadiness.project')}: {view.project.key} · {view.project.name} ·{' '}
              {t('releaseReadiness.generated')} {formatDateTime(view.computedAt)}
            </p>
            {stored !== undefined && snapshotId !== null && (
              <>
                <p data-testid="snapshot-frozen">
                  {t('history.snapshots.frozen', {
                    trigger: triggerLabel(stored.trigger),
                    date: formatDateTime(stored.capturedAt),
                    user: stored.capturedBy?.name ?? '—',
                  })}
                </p>
                {!stored.compatible && <p role="note">{t('history.snapshots.incompatible')}</p>}
                <SnapshotSettings settings={stored.settings} />
              </>
            )}
            <ReadinessReport view={view} />
          </>
        )}
      </DataState>
    </main>
  );
}
