-- S8-F2: historical snapshots and trends (ADR 0027). Append-only history
-- starting at deployment; nothing is reconstructed for the past.

-- Rows of these tables are never changed once written, by anybody: the
-- trigger also applies to the owner and to a psql session. Deleting is only
-- revoked from the application role, so deleting a project or organization
-- (owner, ON DELETE CASCADE) still removes its history.
CREATE FUNCTION history_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: UPDATE is not allowed', TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END;
$$;

-- 1. Release readiness snapshots: the decision a release was published with.
CREATE TABLE "release_readiness_snapshots" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "releaseId" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "decision" TEXT NOT NULL,
    "releaseStatus" TEXT NOT NULL,
    "schemaVersion" INTEGER NOT NULL,
    "view" JSONB NOT NULL,
    "settings" JSONB NOT NULL,
    "blockers" INTEGER NOT NULL,
    "warnings" INTEGER NOT NULL,
    -- No foreign key: a deleted user must not rewrite (SET NULL) the evidence.
    "capturedById" TEXT,
    "capturedByName" TEXT,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "release_readiness_snapshots_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "release_readiness_snapshots_trigger" CHECK ("trigger" IN ('released', 'manual')),
    CONSTRAINT "release_readiness_snapshots_decision"
      CHECK ("decision" IN ('go', 'go_with_risks', 'no_go', 'insufficient_data'))
);
CREATE INDEX "release_readiness_snapshots_releaseId_capturedAt_idx"
  ON "release_readiness_snapshots"("releaseId", "capturedAt");
CREATE INDEX "release_readiness_snapshots_organizationId_projectId_capturedAt_idx"
  ON "release_readiness_snapshots"("organizationId", "projectId", "capturedAt");
-- One publication snapshot per release: a release is published once.
CREATE UNIQUE INDEX "release_readiness_snapshots_released_key"
  ON "release_readiness_snapshots"("releaseId") WHERE "trigger" = 'released';
ALTER TABLE "release_readiness_snapshots" ADD CONSTRAINT "release_readiness_snapshots_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "release_readiness_snapshots" ADD CONSTRAINT "release_readiness_snapshots_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "release_readiness_snapshots" ADD CONSTRAINT "release_readiness_snapshots_releaseId_fkey"
  FOREIGN KEY ("releaseId") REFERENCES "releases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 2. Coverage gap events: appearance, relevant change, acceptance, revocation,
-- expiry and resolution of each gap.
CREATE TABLE "coverage_gap_events" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "subjectKey" TEXT NOT NULL,
    "gapId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "entityKey" TEXT NOT NULL,
    "entityTitle" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "riskLevel" TEXT,
    "previousType" TEXT,
    "previousSeverity" TEXT,
    "previousReason" TEXT,
    "acceptanceId" TEXT,
    "actorId" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "coverage_gap_events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "coverage_gap_events_event"
      CHECK ("event" IN ('baseline', 'opened', 'changed', 'accepted', 'revoked', 'expired', 'resolved')),
    CONSTRAINT "coverage_gap_events_severity" CHECK ("severity" IN ('low', 'medium', 'high', 'critical'))
);
CREATE INDEX "coverage_gap_events_projectId_occurredAt_idx" ON "coverage_gap_events"("projectId", "occurredAt");
CREATE INDEX "coverage_gap_events_projectId_entityType_entityId_idx"
  ON "coverage_gap_events"("projectId", "entityType", "entityId");
CREATE INDEX "coverage_gap_events_organizationId_idx" ON "coverage_gap_events"("organizationId");
-- An acceptance expires once.
CREATE UNIQUE INDEX "coverage_gap_events_expired_key"
  ON "coverage_gap_events"("acceptanceId") WHERE "event" = 'expired';
ALTER TABLE "coverage_gap_events" ADD CONSTRAINT "coverage_gap_events_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "coverage_gap_events" ADD CONSTRAINT "coverage_gap_events_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The open gaps the history worker last saw, to diff the next pass against.
-- Working state, not history: rows are replaced and deleted.
CREATE TABLE "coverage_gap_states" (
    "projectId" TEXT NOT NULL,
    "subjectKey" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "gapId" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "entityKey" TEXT NOT NULL,
    "entityTitle" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "riskLevel" TEXT,
    "openedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "coverage_gap_states_pkey" PRIMARY KEY ("projectId", "subjectKey")
);
CREATE INDEX "coverage_gap_states_organizationId_idx" ON "coverage_gap_states"("organizationId");
ALTER TABLE "coverage_gap_states" ADD CONSTRAINT "coverage_gap_states_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "coverage_gap_states" ADD CONSTRAINT "coverage_gap_states_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 3. Project quality points: one row each time the project's quality metrics
-- or the configuration in force change (never two identical rows in a row).
CREATE TABLE "project_quality_points" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "metrics" JSONB NOT NULL,
    "settings" JSONB NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "project_quality_points_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "project_quality_points_projectId_recordedAt_idx"
  ON "project_quality_points"("projectId", "recordedAt");
CREATE INDEX "project_quality_points_organizationId_idx" ON "project_quality_points"("organizationId");
ALTER TABLE "project_quality_points" ADD CONSTRAINT "project_quality_points_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "project_quality_points" ADD CONSTRAINT "project_quality_points_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 4. Risk history keeps the factors and the configuration in force. Rows
-- written before S8-F2 keep NULL: they only had score and level.
ALTER TABLE "risk_snapshots" ADD COLUMN "factors" JSONB;
ALTER TABLE "risk_snapshots" ADD COLUMN "config" JSONB;

-- 5. When the history worker last saw each project: the snapshot its inputs
-- were read at (S8-F1 marks tell whether anything changed since), and the
-- first instant a time window can change the result.
CREATE TABLE "project_history_states" (
    "projectId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "snapshot" TEXT,
    "computedAt" TIMESTAMPTZ(6),
    "validUntil" TIMESTAMPTZ(6),
    "leaseUntil" TIMESTAMPTZ(6),
    "lastError" TEXT,
    "lastErrorAt" TIMESTAMPTZ(6),
    "trackedSince" TIMESTAMPTZ(6),
    CONSTRAINT "project_history_states_pkey" PRIMARY KEY ("projectId")
);
CREATE INDEX "project_history_states_organizationId_idx" ON "project_history_states"("organizationId");
ALTER TABLE "project_history_states" ADD CONSTRAINT "project_history_states_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "project_history_states" ADD CONSTRAINT "project_history_states_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Row Level Security: every table by organization.
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'release_readiness_snapshots', 'coverage_gap_events', 'coverage_gap_states',
    'project_quality_points', 'project_history_states'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING ("organizationId" = current_setting(''app.current_organization'', true)) WITH CHECK ("organizationId" = current_setting(''app.current_organization'', true))',
      t);
  END LOOP;
END;
$$;

-- Append-only for the application, immutable for everybody.
REVOKE UPDATE, DELETE ON "release_readiness_snapshots" FROM qaflow_app;
REVOKE UPDATE, DELETE ON "coverage_gap_events" FROM qaflow_app;
REVOKE UPDATE, DELETE ON "project_quality_points" FROM qaflow_app;
REVOKE UPDATE, DELETE ON "risk_snapshots" FROM qaflow_app;
-- Bookkeeping rows are created (claim or first pass) and updated, never deleted.
REVOKE DELETE ON "project_history_states" FROM qaflow_app;

CREATE TRIGGER release_readiness_snapshots_no_update BEFORE UPDATE ON "release_readiness_snapshots"
  FOR EACH ROW EXECUTE FUNCTION history_append_only();
CREATE TRIGGER coverage_gap_events_no_update BEFORE UPDATE ON "coverage_gap_events"
  FOR EACH ROW EXECUTE FUNCTION history_append_only();
CREATE TRIGGER project_quality_points_no_update BEFORE UPDATE ON "project_quality_points"
  FOR EACH ROW EXECUTE FUNCTION history_append_only();
CREATE TRIGGER risk_snapshots_no_update BEFORE UPDATE ON "risk_snapshots"
  FOR EACH ROW EXECUTE FUNCTION history_append_only();

-- The history worker's claim, on the pattern of claim_projection_refreshes():
-- tracks every live project, then leases those whose inputs changed since the
-- last pass (an S8-F1 mark its snapshot does not see), whose time window
-- passed, or whose last pass is older than p_max_age_seconds. Returns keys
-- only; the pass itself runs under the organization's RLS.
CREATE FUNCTION claim_history_refreshes(p_batch INTEGER, p_lease_seconds INTEGER, p_max_age_seconds INTEGER)
  RETURNS TABLE ("organizationId" TEXT, "projectId" TEXT)
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  INSERT INTO "project_history_states" ("projectId", "organizationId")
  SELECT p."id", p."organizationId"
  FROM "projects" p
  JOIN "organizations" o ON o."id" = p."organizationId"
  WHERE o."deletedAt" IS NULL AND p."deletedAt" IS NULL AND p."archivedAt" IS NULL
  ON CONFLICT ("projectId") DO NOTHING;

  RETURN QUERY
  UPDATE "project_history_states" h
  SET "leaseUntil" = now() + make_interval(secs => p_lease_seconds)
  FROM (
    SELECT c."projectId"
    FROM "project_history_states" c
    JOIN "projects" p ON p."id" = c."projectId"
    JOIN "organizations" o ON o."id" = c."organizationId"
    WHERE o."deletedAt" IS NULL AND p."deletedAt" IS NULL AND p."archivedAt" IS NULL
      AND (c."leaseUntil" IS NULL OR c."leaseUntil" < now())
      AND (
        c."snapshot" IS NULL
        OR c."validUntil" <= now()
        OR c."computedAt" < now() - make_interval(secs => p_max_age_seconds)
        OR EXISTS (
          SELECT 1 FROM "projection_dirty_marks" m
          WHERE m."projectId" = c."projectId"
            AND NOT pg_visible_in_snapshot(m."xid", c."snapshot"::pg_snapshot))
      )
    -- Projects whose inputs changed or whose window passed first, then never
    -- processed ones (oldest first), then the daily max-age refreshes: a large
    -- backlog never delays the history of a project somebody just changed.
    ORDER BY (c."snapshot" IS NOT NULL AND c."computedAt" >= now() - make_interval(secs => p_max_age_seconds)) DESC,
      c."computedAt" ASC NULLS FIRST
    LIMIT greatest(p_batch, 0)
    FOR UPDATE OF c SKIP LOCKED
  ) due
  WHERE h."projectId" = due."projectId"
  RETURNING h."organizationId", h."projectId";
END;
$$;
REVOKE ALL ON FUNCTION claim_history_refreshes(INTEGER, INTEGER, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION claim_history_refreshes(INTEGER, INTEGER, INTEGER) TO qaflow_app;

-- S8-F1 prune, extended: a mark is also kept until the history worker's last
-- snapshot of its project sees it. History snapshots only move forward, so a
-- mark that snapshot sees is seen by every later one.
CREATE OR REPLACE FUNCTION prune_projections(p_idle_seconds INTEGER, p_projects INTEGER)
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
          AND NOT pg_visible_in_snapshot(m."xid", p."snapshot"::pg_snapshot))
      AND NOT EXISTS (
        SELECT 1 FROM "project_history_states" h
        WHERE h."projectId" = m."projectId"
          AND (h."snapshot" IS NULL
               OR NOT pg_visible_in_snapshot(m."xid", h."snapshot"::pg_snapshot)));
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
