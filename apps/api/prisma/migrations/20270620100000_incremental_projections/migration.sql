-- S8-F1: incremental projections. Coverage gaps, risk and flaky views are
-- stored per (project, kind, scope) together with the PostgreSQL snapshot they
-- were computed from. A trigger on every input table records, in the writing
-- transaction itself, "transaction X changed project P". A projection is
-- servable only while every such mark of its project is visible in its
-- snapshot, so invalidation is exact and atomic with the write. No backfill:
-- the first read of each scope computes it.

CREATE TABLE "projection_dirty_marks" (
    "id" BIGSERIAL NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "xid" xid8 NOT NULL,
    "markedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    CONSTRAINT "projection_dirty_marks_pkey" PRIMARY KEY ("id")
);
-- One mark per (project, transaction): a bulk write coalesces into one row.
CREATE UNIQUE INDEX "projection_dirty_marks_projectId_xid_key" ON "projection_dirty_marks"("projectId", "xid");
CREATE INDEX "projection_dirty_marks_organizationId_idx" ON "projection_dirty_marks"("organizationId");

CREATE TABLE "projections" (
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    -- pg_current_snapshot() as text, taken before the inputs were read.
    "snapshot" TEXT NOT NULL,
    "computedAt" TIMESTAMPTZ(6) NOT NULL,
    -- First instant a time window (execution, defect history, recent change)
    -- can change the result without a write; null = none.
    "validUntil" TIMESTAMPTZ(6),
    "durationMs" INTEGER NOT NULL,
    "readAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "leaseUntil" TIMESTAMPTZ(6),
    "lastError" TEXT,
    "lastErrorAt" TIMESTAMPTZ(6),
    CONSTRAINT "projections_pkey" PRIMARY KEY ("projectId", "kind", "scopeKey"),
    CONSTRAINT "projections_kind" CHECK ("kind" IN ('coverage_gaps', 'risk', 'flaky'))
);
CREATE INDEX "projections_organizationId_idx" ON "projections"("organizationId");
CREATE INDEX "projections_computedAt_idx" ON "projections"("computedAt");
ALTER TABLE "projections" ADD CONSTRAINT "projections_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "projections" ADD CONSTRAINT "projections_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Per project: when marks were last pruned. A computation whose snapshot is
-- older than the last prune may have lost the marks that made it stale, so it
-- is returned to its reader but never stored.
CREATE TABLE "projection_states" (
    "projectId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "prunedAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "projection_states_pkey" PRIMARY KEY ("projectId")
);
CREATE INDEX "projection_states_organizationId_idx" ON "projection_states"("organizationId");
ALTER TABLE "projection_states" ADD CONSTRAINT "projection_states_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "projection_dirty_marks" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "projection_dirty_marks"
  USING ("organizationId" = current_setting('app.current_organization', true))
  WITH CHECK ("organizationId" = current_setting('app.current_organization', true));
ALTER TABLE "projections" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "projections"
  USING ("organizationId" = current_setting('app.current_organization', true))
  WITH CHECK ("organizationId" = current_setting('app.current_organization', true));
ALTER TABLE "projection_states" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "projection_states"
  USING ("organizationId" = current_setting('app.current_organization', true))
  WITH CHECK ("organizationId" = current_setting('app.current_organization', true));

-- Marks and prune state are written only by the SECURITY DEFINER functions
-- below; the application reads them. It stores projections but never deletes
-- one: idle rows are removed by prune_projections().
REVOKE INSERT, UPDATE, DELETE ON "projection_dirty_marks" FROM qaflow_app;
REVOKE INSERT, UPDATE, DELETE ON "projection_states" FROM qaflow_app;
REVOKE DELETE ON "projections" FROM qaflow_app;

-- Trigger arguments come in pairs (column, table): the value of `column` in
-- the changed row is the id of a row of `table` that has "projectId"; the
-- table `projects` means the value is the project id itself. Pairs are tried
-- in order until one resolves. Both the old and the new row are marked, so
-- moving a row between projects dirties both.
CREATE FUNCTION projection_mark_dirty() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  rec JSONB;
  pass INTEGER;
  i INTEGER;
  value TEXT;
  project_id TEXT;
  organization_id TEXT;
BEGIN
  FOR pass IN 1..2 LOOP
    IF pass = 1 THEN
      IF TG_OP = 'DELETE' THEN CONTINUE; END IF;
      rec := to_jsonb(NEW);
    ELSE
      IF TG_OP = 'INSERT' THEN CONTINUE; END IF;
      rec := to_jsonb(OLD);
    END IF;
    project_id := NULL;
    i := 0;
    WHILE project_id IS NULL AND i + 1 < TG_NARGS LOOP
      value := rec ->> TG_ARGV[i];
      IF value IS NOT NULL THEN
        IF TG_ARGV[i + 1] = 'projects' THEN
          project_id := value;
        ELSE
          EXECUTE format('SELECT "projectId" FROM %I WHERE "id" = $1', TG_ARGV[i + 1])
            INTO project_id USING value;
        END IF;
      END IF;
      i := i + 2;
    END LOOP;
    IF project_id IS NOT NULL THEN
      SELECT p."organizationId" INTO organization_id FROM "projects" p WHERE p."id" = project_id;
      IF organization_id IS NOT NULL THEN
        INSERT INTO "projection_dirty_marks" ("organizationId", "projectId", "xid")
        VALUES (organization_id, project_id, pg_current_xact_id())
        ON CONFLICT ("projectId", "xid") DO NOTHING;
      END IF;
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;

-- Inputs read by CoverageGapsService, RiskService and FlakyService.
CREATE TRIGGER projection_mark_dirty AFTER UPDATE ON "projects"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('id', 'projects');
CREATE TRIGGER projection_mark_dirty AFTER INSERT OR UPDATE OR DELETE ON "requirements"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('projectId', 'projects');
CREATE TRIGGER projection_mark_dirty AFTER INSERT OR UPDATE OR DELETE ON "requirement_versions"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('requirementId', 'requirements');
CREATE TRIGGER projection_mark_dirty AFTER INSERT OR UPDATE OR DELETE ON "requirement_work_items"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('projectId', 'projects');
CREATE TRIGGER projection_mark_dirty AFTER INSERT OR UPDATE OR DELETE ON "traceability_links"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('sourceId', 'requirements', 'targetId', 'test_cases', 'sourceId', 'test_cases');
CREATE TRIGGER projection_mark_dirty AFTER INSERT OR UPDATE OR DELETE ON "work_items"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('projectId', 'projects');
CREATE TRIGGER projection_mark_dirty AFTER INSERT OR UPDATE OR DELETE ON "work_item_test_cases"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('projectId', 'projects');
CREATE TRIGGER projection_mark_dirty AFTER INSERT OR UPDATE OR DELETE ON "work_item_development_links"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('projectId', 'projects');
CREATE TRIGGER projection_mark_dirty AFTER INSERT OR UPDATE OR DELETE ON "development_artifacts"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('projectId', 'projects');
CREATE TRIGGER projection_mark_dirty AFTER INSERT ON "audit_logs"
  FOR EACH ROW WHEN (NEW."entityType" = 'WorkItem')
  EXECUTE FUNCTION projection_mark_dirty('entityId', 'work_items');
CREATE TRIGGER projection_mark_dirty AFTER INSERT OR UPDATE OR DELETE ON "test_cases"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('projectId', 'projects');
CREATE TRIGGER projection_mark_dirty AFTER INSERT OR UPDATE OR DELETE ON "test_case_versions"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('projectId', 'projects');
CREATE TRIGGER projection_mark_dirty AFTER INSERT OR UPDATE OR DELETE ON "test_case_reviews"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('projectId', 'projects');
CREATE TRIGGER projection_mark_dirty AFTER INSERT OR UPDATE OR DELETE ON "test_case_review_reviewers"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('reviewId', 'test_case_reviews');
CREATE TRIGGER projection_mark_dirty AFTER INSERT OR UPDATE OR DELETE ON "test_case_review_settings"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('projectId', 'projects');
CREATE TRIGGER projection_mark_dirty AFTER INSERT OR UPDATE OR DELETE ON "test_case_flaky_marks"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('projectId', 'projects');
CREATE TRIGGER projection_mark_dirty AFTER INSERT OR UPDATE OR DELETE ON "test_runs"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('projectId', 'projects');
CREATE TRIGGER projection_mark_dirty AFTER INSERT OR UPDATE OR DELETE ON "test_run_cases"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('testRunId', 'test_runs');
CREATE TRIGGER projection_mark_dirty AFTER INSERT OR UPDATE OR DELETE ON "test_results"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('testRunId', 'test_runs');
CREATE TRIGGER projection_mark_dirty AFTER INSERT OR UPDATE OR DELETE ON "ingestion_reports"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('projectId', 'projects');
CREATE TRIGGER projection_mark_dirty AFTER INSERT OR UPDATE OR DELETE ON "defects"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('projectId', 'projects');
CREATE TRIGGER projection_mark_dirty AFTER INSERT OR UPDATE OR DELETE ON "risk_assessments"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('projectId', 'projects');
CREATE TRIGGER projection_mark_dirty AFTER INSERT OR UPDATE OR DELETE ON "risk_settings"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('projectId', 'projects');
CREATE TRIGGER projection_mark_dirty AFTER INSERT OR UPDATE OR DELETE ON "coverage_gap_settings"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('projectId', 'projects');
CREATE TRIGGER projection_mark_dirty AFTER INSERT OR UPDATE OR DELETE ON "releases"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('projectId', 'projects');
CREATE TRIGGER projection_mark_dirty AFTER INSERT OR UPDATE OR DELETE ON "environments"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('projectId', 'projects');
CREATE TRIGGER projection_mark_dirty AFTER INSERT OR UPDATE OR DELETE ON "test_plans"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('projectId', 'projects');
CREATE TRIGGER projection_mark_dirty AFTER INSERT OR UPDATE OR DELETE ON "test_plan_cases"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('projectId', 'projects');
CREATE TRIGGER projection_mark_dirty AFTER INSERT OR UPDATE OR DELETE ON "test_plan_suites"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('projectId', 'projects');
CREATE TRIGGER projection_mark_dirty AFTER INSERT OR UPDATE OR DELETE ON "test_plan_runs"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('projectId', 'projects');
CREATE TRIGGER projection_mark_dirty AFTER INSERT OR UPDATE OR DELETE ON "test_plan_scope_items"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('projectId', 'projects');
CREATE TRIGGER projection_mark_dirty AFTER INSERT OR UPDATE OR DELETE ON "test_plan_environments"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('projectId', 'projects');
CREATE TRIGGER projection_mark_dirty AFTER INSERT OR UPDATE OR DELETE ON "test_cycles"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('projectId', 'projects');
CREATE TRIGGER projection_mark_dirty AFTER INSERT OR UPDATE OR DELETE ON "test_cycle_runs"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('projectId', 'projects');
CREATE TRIGGER projection_mark_dirty AFTER INSERT OR UPDATE OR DELETE ON "test_cycle_scope_items"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('projectId', 'projects');

-- The worker serves every organization; this is the only path that crosses
-- tenants. It leases the projections that are stale (a mark their snapshot
-- does not see, a crossed time window or older than the maximum age) and were
-- read recently, and returns only their key. Rebuilding happens afterwards,
-- under RLS, inside the row's own organization.
CREATE FUNCTION claim_projection_refreshes(
  p_batch INTEGER, p_lease_seconds INTEGER, p_max_age_seconds INTEGER, p_idle_seconds INTEGER
)
  RETURNS TABLE ("organizationId" TEXT, "projectId" TEXT, "kind" TEXT, "scopeKey" TEXT)
  LANGUAGE sql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  UPDATE "projections" p
  SET "leaseUntil" = now() + make_interval(secs => p_lease_seconds)
  FROM (
    SELECT c."projectId", c."kind", c."scopeKey"
    FROM "projections" c
    JOIN "organizations" o ON o."id" = c."organizationId"
    WHERE o."deletedAt" IS NULL
      AND (c."leaseUntil" IS NULL OR c."leaseUntil" < now())
      AND c."readAt" >= now() - make_interval(secs => p_idle_seconds)
      AND (
        c."validUntil" <= now()
        OR c."computedAt" < now() - make_interval(secs => p_max_age_seconds)
        OR EXISTS (
          SELECT 1 FROM "projection_dirty_marks" m
          WHERE m."projectId" = c."projectId"
            AND NOT pg_visible_in_snapshot(m."xid", c."snapshot"::pg_snapshot))
      )
    ORDER BY c."computedAt" ASC
    LIMIT greatest(p_batch, 0)
    FOR UPDATE OF c SKIP LOCKED
  ) due
  WHERE p."projectId" = due."projectId" AND p."kind" = due."kind" AND p."scopeKey" = due."scopeKey"
  RETURNING p."organizationId", p."projectId", p."kind", p."scopeKey"
$$;

-- Housekeeping: drops projections nobody read for p_idle_seconds and the
-- marks every remaining projection of their project already sees. Holds the
-- per-project advisory lock the writers take, and records "prunedAt" after
-- deleting, so a computation that started before the prune is never stored.
CREATE FUNCTION prune_projections(p_idle_seconds INTEGER, p_projects INTEGER)
  RETURNS INTEGER
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  target RECORD;
  deleted INTEGER;
  total INTEGER := 0;
BEGIN
  DELETE FROM "projections" WHERE "readAt" < now() - make_interval(secs => p_idle_seconds);
  FOR target IN
    SELECT m."projectId", min(m."organizationId") AS "organizationId"
    FROM "projection_dirty_marks" m
    GROUP BY m."projectId"
    ORDER BY min(m."id")
    LIMIT greatest(p_projects, 0)
  LOOP
    IF NOT pg_try_advisory_xact_lock(hashtextextended('projections:' || target."projectId", 0)) THEN
      CONTINUE;
    END IF;
    DELETE FROM "projection_dirty_marks" m
    WHERE m."projectId" = target."projectId"
      AND NOT EXISTS (
        SELECT 1 FROM "projections" p
        WHERE p."projectId" = m."projectId"
          AND NOT pg_visible_in_snapshot(m."xid", p."snapshot"::pg_snapshot));
    GET DIAGNOSTICS deleted = ROW_COUNT;
    IF deleted > 0 THEN
      INSERT INTO "projection_states" ("projectId", "organizationId", "prunedAt")
      SELECT target."projectId", target."organizationId", clock_timestamp()
      WHERE EXISTS (SELECT 1 FROM "projects" WHERE "id" = target."projectId")
      ON CONFLICT ("projectId") DO UPDATE SET "prunedAt" = EXCLUDED."prunedAt";
      total := total + deleted;
    END IF;
  END LOOP;
  RETURN total;
END;
$$;

REVOKE ALL ON FUNCTION projection_mark_dirty() FROM PUBLIC;
REVOKE ALL ON FUNCTION claim_projection_refreshes(INTEGER, INTEGER, INTEGER, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION claim_projection_refreshes(INTEGER, INTEGER, INTEGER, INTEGER) TO qaflow_app;
REVOKE ALL ON FUNCTION prune_projections(INTEGER, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION prune_projections(INTEGER, INTEGER) TO qaflow_app;
