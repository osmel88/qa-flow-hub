-- S8-F6: queue depth for GET /metrics. The workers' queues span every
-- tenant and RLS hides each tenant's rows from the others, so this is a
-- SECURITY DEFINER read like the claim functions. It returns aggregate counts
-- and ages per queue only: no row, id or organization leaves the function.
CREATE FUNCTION operational_backlog()
  RETURNS TABLE (queue TEXT, items BIGINT, "oldestSeconds" DOUBLE PRECISION)
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  -- Writes the projections and the history worker have not absorbed yet.
  SELECT 'projection_dirty_marks'::text, count(*),
         COALESCE(extract(epoch FROM now() - min(m."markedAt")), 0)::float8
  FROM "projection_dirty_marks" m
  UNION ALL
  -- Projects never processed or past their window; the age is the staleness
  -- of the project the history worker visited least recently.
  SELECT 'project_history', count(*) FILTER (WHERE h."snapshot" IS NULL OR h."validUntil" <= now()),
         COALESCE(extract(epoch FROM now() - min(h."computedAt")), 0)::float8
  FROM "project_history_states" h
  UNION ALL
  SELECT 'notifications_pending', count(*),
         COALESCE(extract(epoch FROM (now() AT TIME ZONE 'UTC') - min(n."createdAt")), 0)::float8
  FROM "notifications" n
  WHERE n."status" = 'pending' AND n."payload" IS NOT NULL
  UNION ALL
  SELECT 'notifications_retrying', count(*),
         COALESCE(extract(epoch FROM (now() AT TIME ZONE 'UTC') - min(n."createdAt")), 0)::float8
  FROM "notifications" n
  WHERE n."status" = 'failed' AND n."nextAttemptAt" IS NOT NULL AND n."payload" IS NOT NULL
$$;

REVOKE ALL ON FUNCTION operational_backlog() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION operational_backlog() TO qaflow_app;
