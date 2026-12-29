-- Simulated invoice paid email (V2). Additive: one more notification type,
-- nothing backfilled and nothing publishes it yet.
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'simulated_invoice_paid';
