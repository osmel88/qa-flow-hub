-- Brevo increment 2, correction (ADR 0033): the database, not the caller,
-- owns the quota policy. `reserve_email_send` is SECURITY DEFINER and
-- executable by qaflow_app, so it must not trust its arguments: only the
-- authorised provider account and its fixed policy (300 in any rolling
-- 86 400 s) are accepted. Anything else is refused before the lock, the prune
-- or the insert, so it never touches a row. Same signature and grants as
-- 20270822100000; no data is changed. The policy lives only in this body:
-- qaflow_app does not own the function and has no way to redefine it.

CREATE OR REPLACE FUNCTION reserve_email_send(p_provider TEXT, p_limit INTEGER, p_window_seconds INTEGER)
  RETURNS TABLE (granted BOOLEAN, "retryAt" TIMESTAMPTZ)
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  c_provider CONSTANT TEXT := 'brevo';
  c_limit CONSTANT INTEGER := 300;
  c_window_seconds CONSTANT INTEGER := 86400;
  v_now TIMESTAMPTZ;
  v_since TIMESTAMPTZ;
  v_used INTEGER;
  v_oldest TIMESTAMPTZ;
BEGIN
  IF p_provider IS DISTINCT FROM c_provider
     OR p_limit IS DISTINCT FROM c_limit
     OR p_window_seconds IS DISTINCT FROM c_window_seconds THEN
    RAISE EXCEPTION 'reserve_email_send: provider or policy not authorised';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('email-send-quota:' || c_provider, 0));

  v_now := clock_timestamp();
  v_since := v_now - make_interval(secs => c_window_seconds);

  DELETE FROM "email_send_reservations" r
  WHERE r."provider" = c_provider AND r."reservedAt" < v_since - interval '1 day';

  SELECT count(*) INTO v_used
  FROM "email_send_reservations" r
  WHERE r."provider" = c_provider AND r."reservedAt" >= v_since;

  IF v_used < c_limit THEN
    INSERT INTO "email_send_reservations" ("provider", "reservedAt") VALUES (c_provider, v_now);
    RETURN QUERY SELECT TRUE, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  SELECT r."reservedAt" INTO v_oldest
  FROM "email_send_reservations" r
  WHERE r."provider" = c_provider AND r."reservedAt" >= v_since
  ORDER BY r."reservedAt" ASC, r."id" ASC
  OFFSET v_used - c_limit
  LIMIT 1;

  RETURN QUERY SELECT FALSE,
    v_oldest + make_interval(secs => c_window_seconds) + interval '1 millisecond';
END;
$$;

REVOKE ALL ON FUNCTION reserve_email_send(TEXT, INTEGER, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION reserve_email_send(TEXT, INTEGER, INTEGER) TO qaflow_app;
