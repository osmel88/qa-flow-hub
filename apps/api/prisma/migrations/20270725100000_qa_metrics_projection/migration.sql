-- S8-F6 follow-up: the QA metrics projection (flaky evolution and plan/cycle
-- progress of a project). It reuses the S8-F1 table, dirty marks and worker:
-- every input (test runs, run cases, results, test cases, plans, cycles and
-- their scopes, quality settings) already marks the project dirty, so the
-- only change is the new kind.
ALTER TABLE "projections" DROP CONSTRAINT "projections_kind";
ALTER TABLE "projections" ADD CONSTRAINT "projections_kind"
  CHECK ("kind" IN ('coverage_gaps', 'risk', 'flaky', 'qa_metrics'));
