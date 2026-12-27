-- Who created each project, for the project list filter.
ALTER TABLE "projects" ADD COLUMN "createdById" TEXT;

CREATE INDEX "projects_organizationId_createdById_idx" ON "projects"("organizationId", "createdById");

ALTER TABLE "projects" ADD CONSTRAINT "projects_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill only from what was recorded: the first "create" audit entry of each
-- project, in the same organization, by a user who still exists. A project
-- without such an entry keeps a NULL creator; no author is guessed.
UPDATE "projects" AS p
SET "createdById" = a."userId"
FROM (
  SELECT DISTINCT ON ("entityId") "entityId", "organizationId", "userId"
  FROM "audit_logs"
  WHERE "entityType" = 'Project' AND "action" = 'create' AND "entityId" IS NOT NULL
  ORDER BY "entityId", "createdAt" ASC, "id" ASC
) AS a
WHERE a."entityId" = p."id"
  AND a."organizationId" = p."organizationId"
  AND a."userId" IS NOT NULL
  AND EXISTS (SELECT 1 FROM "users" AS u WHERE u."id" = a."userId");
