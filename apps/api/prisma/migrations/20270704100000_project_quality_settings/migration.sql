-- S8-F3: project quality configuration (ADR 0028). One versioned, audited row
-- per project with the readiness, flaky detection and QA metrics settings that
-- were global constants. A project without a row uses the defaults, which
-- equal those constants: no backfill.
CREATE TABLE "project_quality_settings" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    -- Validated by `projectQualityConfigSchema` (readiness, flaky, qaMetrics).
    "config" JSONB NOT NULL,
    -- Optimistic concurrency and history reference: 1 on the first save.
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "project_quality_settings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "project_quality_settings_version" CHECK ("version" >= 1)
);
CREATE UNIQUE INDEX "project_quality_settings_projectId_key" ON "project_quality_settings"("projectId");
CREATE INDEX "project_quality_settings_organizationId_idx" ON "project_quality_settings"("organizationId");
ALTER TABLE "project_quality_settings" ADD CONSTRAINT "project_quality_settings_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "project_quality_settings" ADD CONSTRAINT "project_quality_settings_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "project_quality_settings" ADD CONSTRAINT "project_quality_settings_updatedById_fkey"
  FOREIGN KEY ("updatedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "project_quality_settings" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "project_quality_settings"
  USING ("organizationId" = current_setting('app.current_organization', true))
  WITH CHECK ("organizationId" = current_setting('app.current_organization', true));
-- Reset = saving the defaults; the row (and its version) is never deleted by the app.
REVOKE DELETE ON "project_quality_settings" FROM qaflow_app;

-- A settings change invalidates the S8-F1 projections (flaky uses the rules)
-- and wakes the S8-F2 history worker.
CREATE TRIGGER projection_mark_dirty AFTER INSERT OR UPDATE OR DELETE ON "project_quality_settings"
  FOR EACH ROW EXECUTE FUNCTION projection_mark_dirty('projectId', 'projects');

-- Required plans and cycles for readiness. The defaults reproduce S7-F8:
-- every open cycle of a release blocks, an open plan only warns.
ALTER TABLE "test_plans" ADD COLUMN "readinessRequired" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "test_cycles" ADD COLUMN "readinessRequired" BOOLEAN NOT NULL DEFAULT true;
