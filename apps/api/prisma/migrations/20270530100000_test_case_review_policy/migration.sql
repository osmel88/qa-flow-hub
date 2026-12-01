-- S7-F10 debt: per-project review policy, N-of-M rounds and review
-- notifications. Defaults keep every existing project as it was: review not
-- required, unanimous rounds, self-approval forbidden.

CREATE TABLE "test_case_review_settings" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "reviewRequired" BOOLEAN NOT NULL DEFAULT false,
    "approvalMode" TEXT NOT NULL DEFAULT 'unanimous',
    "requiredApprovals" INTEGER NOT NULL DEFAULT 1,
    "selfApproval" TEXT NOT NULL DEFAULT 'forbidden',
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "test_case_review_settings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "test_case_review_settings_mode" CHECK ("approvalMode" IN ('unanimous', 'minimum')),
    CONSTRAINT "test_case_review_settings_required" CHECK ("requiredApprovals" BETWEEN 1 AND 10),
    CONSTRAINT "test_case_review_settings_self" CHECK ("selfApproval" = 'forbidden')
);
CREATE UNIQUE INDEX "test_case_review_settings_projectId_key" ON "test_case_review_settings"("projectId");
ALTER TABLE "test_case_review_settings" ADD CONSTRAINT "test_case_review_settings_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "test_case_review_settings" ADD CONSTRAINT "test_case_review_settings_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "test_case_review_settings" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "test_case_review_settings"
  USING ("organizationId" = current_setting('app.current_organization', true))
  WITH CHECK ("organizationId" = current_setting('app.current_organization', true));
REVOKE DELETE ON "test_case_review_settings" FROM qaflow_app;

-- Each round keeps the policy it was submitted under; existing rounds were unanimous.
ALTER TABLE "test_case_reviews"
  ADD COLUMN "approvalMode" TEXT NOT NULL DEFAULT 'unanimous',
  ADD COLUMN "requiredApprovals" INTEGER NOT NULL DEFAULT 1,
  ADD CONSTRAINT "test_case_reviews_mode" CHECK ("approvalMode" IN ('unanimous', 'minimum')),
  ADD CONSTRAINT "test_case_reviews_required" CHECK ("requiredApprovals" BETWEEN 1 AND 10);

-- Review notifications use the existing ledger and a new opt-out category.
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'test_case_review_requested';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'test_case_review_changes_requested';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'test_case_review_approved';
ALTER TABLE "notification_preferences" ADD COLUMN "testCaseReviews" BOOLEAN NOT NULL DEFAULT true;
