-- S7-F11 debt: accepted coverage gaps and a stable environment on test runs.

CREATE TABLE "coverage_gap_acceptances" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "gapId" TEXT NOT NULL,
    "gapType" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "justification" TEXT NOT NULL,
    "acceptedById" TEXT,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "revokedById" TEXT,
    CONSTRAINT "coverage_gap_acceptances_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "coverage_gap_acceptances_justification" CHECK (char_length(btrim("justification")) BETWEEN 10 AND 2000),
    CONSTRAINT "coverage_gap_acceptances_expiry" CHECK ("expiresAt" IS NULL OR "expiresAt" > "acceptedAt")
);
CREATE INDEX "coverage_gap_acceptances_organizationId_projectId_idx" ON "coverage_gap_acceptances"("organizationId", "projectId");
CREATE INDEX "coverage_gap_acceptances_projectId_gapId_idx" ON "coverage_gap_acceptances"("projectId", "gapId");
-- At most one non-revoked acceptance per gap.
CREATE UNIQUE INDEX "coverage_gap_acceptances_active_key" ON "coverage_gap_acceptances"("projectId", "gapId") WHERE "revokedAt" IS NULL;
ALTER TABLE "coverage_gap_acceptances" ADD CONSTRAINT "coverage_gap_acceptances_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "coverage_gap_acceptances" ADD CONSTRAINT "coverage_gap_acceptances_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "coverage_gap_acceptances" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "coverage_gap_acceptances"
  USING ("organizationId" = current_setting('app.current_organization', true))
  WITH CHECK ("organizationId" = current_setting('app.current_organization', true));
-- History: rows are revoked, never deleted by the application.
REVOKE DELETE ON "coverage_gap_acceptances" FROM qaflow_app;

ALTER TABLE "test_runs" ADD COLUMN "environmentId" TEXT;
CREATE INDEX "test_runs_environmentId_idx" ON "test_runs"("environmentId");
ALTER TABLE "test_runs" ADD CONSTRAINT "test_runs_environmentId_projectId_fkey"
  FOREIGN KEY ("environmentId", "projectId") REFERENCES "environments"("id", "projectId") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- Backfill: a run whose free-text environment equals (trimmed, case-insensitive)
-- the name of exactly one live environment of its project gets that id. Runs
-- with no or an ambiguous match keep only the text.
UPDATE "test_runs" r
SET "environmentId" = m."environmentId"
FROM (
  SELECT r2.id AS "runId", MIN(e.id) AS "environmentId"
  FROM "test_runs" r2
  JOIN "environments" e
    ON e."projectId" = r2."projectId"
    AND e."deletedAt" IS NULL
    AND lower(btrim(e.name)) = lower(btrim(r2.environment))
  WHERE r2.environment IS NOT NULL AND btrim(r2.environment) <> ''
  GROUP BY r2.id
  HAVING COUNT(*) = 1
) m
WHERE r.id = m."runId";
