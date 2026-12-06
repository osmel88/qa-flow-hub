-- S7-F11: coverage gap detection settings per project. Gaps themselves are
-- derived on read; only the settings a person chooses are stored.

CREATE TABLE "coverage_gap_settings" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "recentExecutionDays" INTEGER NOT NULL DEFAULT 30,
    "blockedCountsAsEvidence" BOOLEAN NOT NULL DEFAULT false,
    "unapprovedCountsAsCoverage" BOOLEAN NOT NULL DEFAULT false,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "coverage_gap_settings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "coverage_gap_settings_window" CHECK ("recentExecutionDays" BETWEEN 1 AND 365)
);
CREATE UNIQUE INDEX "coverage_gap_settings_projectId_key" ON "coverage_gap_settings"("projectId");
ALTER TABLE "coverage_gap_settings" ADD CONSTRAINT "coverage_gap_settings_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "coverage_gap_settings" ADD CONSTRAINT "coverage_gap_settings_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "coverage_gap_settings" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "coverage_gap_settings"
  USING ("organizationId" = current_setting('app.current_organization', true))
  WITH CHECK ("organizationId" = current_setting('app.current_organization', true));
REVOKE DELETE ON "coverage_gap_settings" FROM qaflow_app;
