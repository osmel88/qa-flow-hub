-- S7-F9 debt fix: per-project risk configuration, risk history snapshots and
-- direct work item ↔ test case links.

-- Per-project risk configuration (weights, thresholds, windows). No row = defaults.
CREATE TABLE "risk_settings" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "config" JSONB NOT NULL,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "risk_settings_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "risk_settings_projectId_key" ON "risk_settings"("projectId");
CREATE INDEX "risk_settings_organizationId_idx" ON "risk_settings"("organizationId");
ALTER TABLE "risk_settings" ADD CONSTRAINT "risk_settings_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "risk_settings" ADD CONSTRAINT "risk_settings_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "risk_settings" ADD CONSTRAINT "risk_settings_updatedById_fkey"
  FOREIGN KEY ("updatedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "risk_settings" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "risk_settings"
  USING ("organizationId" = current_setting('app.current_organization', true))
  WITH CHECK ("organizationId" = current_setting('app.current_organization', true));
-- Reset to defaults is an audited update, never a delete.
REVOKE DELETE ON "risk_settings" FROM qaflow_app;

-- Change-point history: one row each time an item's score or level changes.
CREATE TABLE "risk_snapshots" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "score" SMALLINT NOT NULL,
    "computedLevel" TEXT NOT NULL,
    "level" TEXT NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "risk_snapshots_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "risk_snapshots_entity_type" CHECK ("entityType" IN ('requirement', 'work_item', 'test_case')),
    CONSTRAINT "risk_snapshots_score" CHECK ("score" BETWEEN 0 AND 100),
    CONSTRAINT "risk_snapshots_computed_level" CHECK ("computedLevel" IN ('low', 'medium', 'high', 'critical')),
    CONSTRAINT "risk_snapshots_level" CHECK ("level" IN ('low', 'medium', 'high', 'critical'))
);
CREATE INDEX "risk_snapshots_projectId_entityType_entityId_recordedAt_idx"
  ON "risk_snapshots"("projectId", "entityType", "entityId", "recordedAt");
CREATE INDEX "risk_snapshots_organizationId_projectId_recordedAt_idx"
  ON "risk_snapshots"("organizationId", "projectId", "recordedAt");
ALTER TABLE "risk_snapshots" ADD CONSTRAINT "risk_snapshots_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "risk_snapshots" ADD CONSTRAINT "risk_snapshots_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "risk_snapshots" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "risk_snapshots"
  USING ("organizationId" = current_setting('app.current_organization', true))
  WITH CHECK ("organizationId" = current_setting('app.current_organization', true));
-- History is append-only for the app.
REVOKE UPDATE, DELETE ON "risk_snapshots" FROM qaflow_app;

-- Test cases linked directly to a work item (besides those inherited from requirements).
CREATE TABLE "work_item_test_cases" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "workItemId" TEXT NOT NULL,
    "testCaseId" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "work_item_test_cases_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "work_item_test_cases_workItemId_testCaseId_key"
  ON "work_item_test_cases"("workItemId", "testCaseId");
CREATE INDEX "work_item_test_cases_organizationId_projectId_idx"
  ON "work_item_test_cases"("organizationId", "projectId");
CREATE INDEX "work_item_test_cases_testCaseId_idx" ON "work_item_test_cases"("testCaseId");
ALTER TABLE "work_item_test_cases" ADD CONSTRAINT "work_item_test_cases_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "work_item_test_cases" ADD CONSTRAINT "work_item_test_cases_workItemId_projectId_fkey"
  FOREIGN KEY ("workItemId", "projectId") REFERENCES "work_items"("id", "projectId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "work_item_test_cases" ADD CONSTRAINT "work_item_test_cases_testCaseId_projectId_fkey"
  FOREIGN KEY ("testCaseId", "projectId") REFERENCES "test_cases"("id", "projectId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "work_item_test_cases" ADD CONSTRAINT "work_item_test_cases_createdById_fkey"
  FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "work_item_test_cases" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "work_item_test_cases"
  USING ("organizationId" = current_setting('app.current_organization', true))
  WITH CHECK ("organizationId" = current_setting('app.current_organization', true));
