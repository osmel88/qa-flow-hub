/**
 * Incremental projections (S8-F1). A projection is a stored coverage gap,
 * risk, flaky or QA metrics (flaky evolution and plan/cycle progress, S8-F6)
 * result of one project scope. It never changes a result: it is
 * the output of the same live computation, served only while no write and no
 * time window could have changed it.
 */
export const PROJECTION_KINDS = ['coverage_gaps', 'risk', 'flaky', 'qa_metrics'] as const;
export type ProjectionKind = (typeof PROJECTION_KINDS)[number];

/** `projection` = served from the stored row; `live` = computed by this request. */
export const PROJECTION_SOURCES = ['projection', 'live'] as const;
export type ProjectionSource = (typeof PROJECTION_SOURCES)[number];

export interface ProjectionStatusEntry {
  kind: ProjectionKind;
  /** `project` for the whole project, otherwise the scope filters (`releaseId=…`). */
  scopeKey: string;
  computedAt: string;
  validUntil: string | null;
  readAt: string;
  durationMs: number;
  /** No pending write, no crossed time window, younger than the freshness budget. */
  fresh: boolean;
  lastError: string | null;
  lastErrorAt: string | null;
}

export interface ProjectionStatusView {
  projectId: string;
  enabled: boolean;
  freshnessMs: number;
  /** Writes (one per transaction) of this project not yet pruned. */
  pendingMarks: number;
  projections: ProjectionStatusEntry[];
}
