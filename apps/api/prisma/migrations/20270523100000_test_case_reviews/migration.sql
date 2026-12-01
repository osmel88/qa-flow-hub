-- S7-F10: test case review & approval. The review state lives on the case;
-- every submission is a round with reviewers, decisions and comments that are
-- never deleted, so the approval history survives new versions.

CREATE TYPE "TestCaseReviewStatus" AS ENUM ('draft', 'in_review', 'approved', 'changes_requested');
CREATE TYPE "TestCaseReviewRoundStatus" AS ENUM ('open', 'approved', 'changes_requested', 'withdrawn', 'superseded');
CREATE TYPE "TestCaseReviewDecision" AS ENUM ('pending', 'approved', 'changes_requested');

-- Existing cases start as draft: nothing is approved retroactively.
ALTER TABLE "test_cases"
  ADD COLUMN "reviewStatus" "TestCaseReviewStatus" NOT NULL DEFAULT 'draft',
  ADD COLUMN "approvedVersion" INTEGER,
  ADD COLUMN "approvedAt" TIMESTAMP(3);
CREATE INDEX "test_cases_projectId_reviewStatus_idx" ON "test_cases"("projectId", "reviewStatus");

CREATE TABLE "test_case_reviews" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "testCaseId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" "TestCaseReviewRoundStatus" NOT NULL DEFAULT 'open',
    "note" TEXT,
    "submittedById" TEXT,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),
    CONSTRAINT "test_case_reviews_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "test_case_reviews_version" CHECK ("version" >= 1)
);
CREATE INDEX "test_case_reviews_testCaseId_submittedAt_idx" ON "test_case_reviews"("testCaseId", "submittedAt");
CREATE INDEX "test_case_reviews_organizationId_projectId_idx" ON "test_case_reviews"("organizationId", "projectId");
-- At most one open round per case.
CREATE UNIQUE INDEX "test_case_reviews_one_open" ON "test_case_reviews"("testCaseId") WHERE "status" = 'open';
ALTER TABLE "test_case_reviews" ADD CONSTRAINT "test_case_reviews_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "test_case_reviews" ADD CONSTRAINT "test_case_reviews_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "test_case_reviews" ADD CONSTRAINT "test_case_reviews_testCaseId_projectId_fkey"
  FOREIGN KEY ("testCaseId", "projectId") REFERENCES "test_cases"("id", "projectId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "test_case_reviews" ADD CONSTRAINT "test_case_reviews_submittedById_fkey"
  FOREIGN KEY ("submittedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "test_case_reviews" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "test_case_reviews"
  USING ("organizationId" = current_setting('app.current_organization', true))
  WITH CHECK ("organizationId" = current_setting('app.current_organization', true));
REVOKE DELETE ON "test_case_reviews" FROM qaflow_app;

CREATE TABLE "test_case_review_reviewers" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "reviewId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "decision" "TestCaseReviewDecision" NOT NULL DEFAULT 'pending',
    "comment" TEXT,
    "decidedAt" TIMESTAMP(3),
    "removedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "test_case_review_reviewers_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "test_case_review_reviewers_reviewId_userId_key" ON "test_case_review_reviewers"("reviewId", "userId");
CREATE INDEX "test_case_review_reviewers_organizationId_idx" ON "test_case_review_reviewers"("organizationId");
CREATE INDEX "test_case_review_reviewers_userId_idx" ON "test_case_review_reviewers"("userId");
ALTER TABLE "test_case_review_reviewers" ADD CONSTRAINT "test_case_review_reviewers_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "test_case_review_reviewers" ADD CONSTRAINT "test_case_review_reviewers_reviewId_fkey"
  FOREIGN KEY ("reviewId") REFERENCES "test_case_reviews"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "test_case_review_reviewers" ADD CONSTRAINT "test_case_review_reviewers_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "test_case_review_reviewers" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "test_case_review_reviewers"
  USING ("organizationId" = current_setting('app.current_organization', true))
  WITH CHECK ("organizationId" = current_setting('app.current_organization', true));
-- A removed reviewer keeps its row (removedAt), so the history stays complete.
REVOKE DELETE ON "test_case_review_reviewers" FROM qaflow_app;

CREATE TABLE "test_case_review_comments" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "reviewId" TEXT NOT NULL,
    "authorId" TEXT,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "test_case_review_comments_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "test_case_review_comments_reviewId_createdAt_idx" ON "test_case_review_comments"("reviewId", "createdAt");
CREATE INDEX "test_case_review_comments_organizationId_idx" ON "test_case_review_comments"("organizationId");
ALTER TABLE "test_case_review_comments" ADD CONSTRAINT "test_case_review_comments_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "test_case_review_comments" ADD CONSTRAINT "test_case_review_comments_reviewId_fkey"
  FOREIGN KEY ("reviewId") REFERENCES "test_case_reviews"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "test_case_review_comments" ADD CONSTRAINT "test_case_review_comments_authorId_fkey"
  FOREIGN KEY ("authorId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "test_case_review_comments" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "test_case_review_comments"
  USING ("organizationId" = current_setting('app.current_organization', true))
  WITH CHECK ("organizationId" = current_setting('app.current_organization', true));
-- Comments are append-only.
REVOKE UPDATE, DELETE ON "test_case_review_comments" FROM qaflow_app;
