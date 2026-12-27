-- Project planning: an optional lead (distinct from the creator) and planned
-- start/delivery calendar days. Additive and nullable, with no backfill:
-- existing projects show "Unassigned" / "No date" until somebody sets them.
ALTER TABLE "projects"
  ADD COLUMN "leadId" TEXT,
  ADD COLUMN "plannedStartDate" DATE,
  ADD COLUMN "plannedDeliveryDate" DATE;

CREATE INDEX "projects_leadId_idx" ON "projects"("leadId");

ALTER TABLE "projects"
  ADD CONSTRAINT "projects_leadId_fkey"
  FOREIGN KEY ("leadId") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

-- The API returns a readable 400 first; this keeps the rule for any writer.
ALTER TABLE "projects"
  ADD CONSTRAINT "projects_planned_dates_order"
  CHECK (
    "plannedStartDate" IS NULL
    OR "plannedDeliveryDate" IS NULL
    OR "plannedStartDate" <= "plannedDeliveryDate"
  );
