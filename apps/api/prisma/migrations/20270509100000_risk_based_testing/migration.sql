-- S7-F9 Risk-based testing.
--
-- Additive only. The risk score, its factors and the computed level are
-- derived on read from existing data (priority, defects, traceability,
-- results, flaky status, versions). This table stores only the manual inputs
-- of one requirement, work item or test case: impact, probability, an optional
-- manual level and its rationale. Every change is recorded in the audit log.

CREATE TABLE "risk_assessments" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "impact" SMALLINT,
    "probability" SMALLINT,
    "manualLevel" TEXT,
    "rationale" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "risk_assessments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "risk_assessments_entity_type" CHECK ("entityType" IN ('requirement', 'work_item', 'test_case')),
    CONSTRAINT "risk_assessments_impact" CHECK ("impact" IS NULL OR "impact" BETWEEN 1 AND 4),
    CONSTRAINT "risk_assessments_probability" CHECK ("probability" IS NULL OR "probability" BETWEEN 1 AND 4),
    CONSTRAINT "risk_assessments_manual_level" CHECK ("manualLevel" IS NULL OR "manualLevel" IN ('low', 'medium', 'high', 'critical'))
);

-- One assessment per item of a project.
CREATE UNIQUE INDEX "risk_assessments_projectId_entityType_entityId_key"
  ON "risk_assessments"("projectId", "entityType", "entityId");
CREATE INDEX "risk_assessments_organizationId_projectId_idx"
  ON "risk_assessments"("organizationId", "projectId");

ALTER TABLE "risk_assessments" ADD CONSTRAINT "risk_assessments_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "risk_assessments" ADD CONSTRAINT "risk_assessments_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "risk_assessments" ADD CONSTRAINT "risk_assessments_updatedById_fkey"
  FOREIGN KEY ("updatedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "risk_assessments" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "risk_assessments"
  USING ("organizationId" = current_setting('app.current_organization', true))
  WITH CHECK ("organizationId" = current_setting('app.current_organization', true));

-- Assessments are edited in place (the audit log keeps the history); never deleted by the app.
REVOKE DELETE ON "risk_assessments" FROM qaflow_app;
