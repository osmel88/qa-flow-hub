-- Brevo increment 2: a durable, global send quota for email providers whose
-- account caps how many messages it accepts (Brevo free plan: 300 a day).
--
-- One row per attempt handed to such a provider, reserved *before* the HTTP
-- call and never released: a timeout, a 5xx or a crash after the reservation
-- still counts, because the provider may have accepted the message. The
-- account is shared by every organization, so the table has no tenant.

CREATE TABLE "email_send_reservations" (
  "id" BIGSERIAL NOT NULL,
  "provider" TEXT NOT NULL,
  "reservedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp(),

  CONSTRAINT "email_send_reservations_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "email_send_reservations_provider_reservedAt_idx"
  ON "email_send_reservations"("provider", "reservedAt");

-- The runtime role never touches the rows: the default privileges granted it
-- on every new table are taken back, and RLS without a policy hides the table
-- even if a grant came back by mistake. Its only path is the function below.
ALTER TABLE "email_send_reservations" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "email_send_reservations" FROM qaflow_app;
REVOKE ALL ON SEQUENCE "email_send_reservations_id_seq" FROM qaflow_app;

-- Reserves one send for `p_provider` when fewer than `p_limit` reservations
-- fall in the closed window [now - p_window_seconds, now]; otherwise returns
-- when the oldest of them leaves it. The advisory lock serialises every
-- replica on the same provider for the length of the caller's transaction,
-- so two reservations can never both take the last slot. The clock is the
-- database's, read after the lock: replicas with skewed clocks agree, and a
-- restart forgets nothing.
CREATE FUNCTION reserve_email_send(p_provider TEXT, p_limit INTEGER, p_window_seconds INTEGER)
  RETURNS TABLE (granted BOOLEAN, "retryAt" TIMESTAMPTZ)
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ;
  v_since TIMESTAMPTZ;
  v_used INTEGER;
  v_oldest TIMESTAMPTZ;
BEGIN
  IF p_provider IS NULL OR length(p_provider) = 0 OR length(p_provider) > 64
     OR p_limit IS NULL OR p_limit < 1
     OR p_window_seconds IS NULL OR p_window_seconds < 1 THEN
    RAISE EXCEPTION 'reserve_email_send: invalid quota arguments';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('email-send-quota:' || p_provider, 0));

  v_now := clock_timestamp();
  v_since := v_now - make_interval(secs => p_window_seconds);

  -- Housekeeping, well outside any window a caller can ask about.
  DELETE FROM "email_send_reservations" r
  WHERE r."provider" = p_provider AND r."reservedAt" < v_since - interval '1 day';

  SELECT count(*) INTO v_used
  FROM "email_send_reservations" r
  WHERE r."provider" = p_provider AND r."reservedAt" >= v_since;

  IF v_used < p_limit THEN
    INSERT INTO "email_send_reservations" ("provider", "reservedAt") VALUES (p_provider, v_now);
    RETURN QUERY SELECT TRUE, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  -- The slot that frees first: with `v_used` rows in the window, the
  -- (v_used - p_limit + 1)-th oldest must leave before one more fits.
  SELECT r."reservedAt" INTO v_oldest
  FROM "email_send_reservations" r
  WHERE r."provider" = p_provider AND r."reservedAt" >= v_since
  ORDER BY r."reservedAt" ASC, r."id" ASC
  OFFSET v_used - p_limit
  LIMIT 1;

  RETURN QUERY SELECT FALSE,
    v_oldest + make_interval(secs => p_window_seconds) + interval '1 millisecond';
END;
$$;

REVOKE ALL ON FUNCTION reserve_email_send(TEXT, INTEGER, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION reserve_email_send(TEXT, INTEGER, INTEGER) TO qaflow_app;
