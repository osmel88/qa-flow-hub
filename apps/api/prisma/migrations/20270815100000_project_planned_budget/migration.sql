-- Planned project budget: an exact decimal amount and its ISO 4217 currency.
-- Additive and nullable, with no backfill: existing projects have no budget.
-- NUMERIC(15,3) holds 12 whole digits and 3 decimals, the most any currency
-- has (BHD, KWD); the API refuses more decimals than the chosen one has.
ALTER TABLE "projects"
  ADD COLUMN "plannedBudgetAmount" DECIMAL(15,3),
  ADD COLUMN "plannedBudgetCurrency" CHAR(3);

-- The API returns a readable 400 first; these keep the rules for any writer.
ALTER TABLE "projects"
  ADD CONSTRAINT "projects_planned_budget_pair"
  CHECK (("plannedBudgetAmount" IS NULL) = ("plannedBudgetCurrency" IS NULL));

ALTER TABLE "projects"
  ADD CONSTRAINT "projects_planned_budget_amount"
  CHECK ("plannedBudgetAmount" IS NULL OR "plannedBudgetAmount" >= 0);

ALTER TABLE "projects"
  ADD CONSTRAINT "projects_planned_budget_currency"
  CHECK ("plannedBudgetCurrency" IS NULL OR "plannedBudgetCurrency" ~ '^[A-Z]{3}$');
