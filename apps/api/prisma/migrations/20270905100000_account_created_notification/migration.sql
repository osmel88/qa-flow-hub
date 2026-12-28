-- Account-created email (V2). Additive: one more notification type, nothing
-- backfilled. Existing accounts get no retroactive email.
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'account_created';
