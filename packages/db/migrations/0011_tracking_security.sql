-- Phase 4: trips, geofences, GPS — row-level security, grants, partitions and helper functions.

-- ── Telemetry partitions (one per month) ─────────────────────────────────────
-- Creates the partitions from two months back to p_months_ahead months ahead. Run at migration
-- and daily by the worker. Positions outside the partitions are rejected at ingestion.
CREATE OR REPLACE FUNCTION telemetry_ensure_partitions(p_months_ahead integer DEFAULT 2) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  m date := (date_trunc('month', now()) - interval '2 months')::date;
  part text;
  created integer := 0;
BEGIN
  FOR i IN 0..(p_months_ahead + 2) LOOP
    part := 'telemetry_points_' || to_char(m, 'YYYYMM');
    IF to_regclass(part) IS NULL THEN
      EXECUTE format('CREATE TABLE %I PARTITION OF telemetry_points FOR VALUES FROM (%L) TO (%L)', part, m, (m + interval '1 month')::date);
      -- Access goes through the parent table (its policies apply); direct access to a partition is denied.
      EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', part);
      created := created + 1;
    END IF;
    m := (m + interval '1 month')::date;
  END LOOP;
  RETURN created;
END
$$;
--> statement-breakpoint
-- Drops whole months older than the retention period.
CREATE OR REPLACE FUNCTION telemetry_drop_partitions(p_keep_months integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  r record;
  cutoff text := 'telemetry_points_' || to_char(date_trunc('month', now()) - make_interval(months => p_keep_months), 'YYYYMM');
  dropped integer := 0;
BEGIN
  FOR r IN
    SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
    WHERE i.inhparent = 'telemetry_points'::regclass AND c.relname < cutoff
  LOOP
    EXECUTE format('DROP TABLE %I', r.relname);
    dropped := dropped + 1;
  END LOOP;
  RETURN dropped;
END
$$;
--> statement-breakpoint
SELECT telemetry_ensure_partitions(2);
--> statement-breakpoint

-- ── Per-tenant counters (trip numbers) ───────────────────────────────────────
CREATE OR REPLACE FUNCTION next_tenant_counter(p_key text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v bigint;
BEGIN
  IF app_current_tenant() IS NULL THEN
    RAISE EXCEPTION 'next_tenant_counter requires app.tenant_id';
  END IF;
  INSERT INTO tenant_counters AS c (tenant_id, key, value) VALUES (app_current_tenant(), p_key, 1)
  ON CONFLICT (tenant_id, key) DO UPDATE SET value = c.value + 1
  RETURNING c.value INTO v;
  RETURN v;
END
$$;
--> statement-breakpoint
ALTER TABLE tenant_counters ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint

-- ── GPS provider accounts ───────────────────────────────────────────────────
-- A provider webhook arrives without a tenant: the token identifies the account (and tenant).
CREATE OR REPLACE FUNCTION gps_account_by_token(p_token_hash text)
RETURNS TABLE (id uuid, tenant_id uuid, provider text, status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT a.id, a.tenant_id, a.provider, a.status FROM gps_accounts a
  JOIN tenants t ON t.id = a.tenant_id AND t.status = 'active'
  WHERE a.token_hash = p_token_hash
$$;
--> statement-breakpoint

-- ── Vehicle connectivity (run by the worker every minute) ──────────────────
-- Marks vehicles stale / offline when no position arrived for the tenant's thresholds
-- (settings.tracking.staleAfterMinutes, default 10; offlineAfterMinutes, default 60) and returns
-- the vehicles that changed, so the worker can publish events.
CREATE OR REPLACE FUNCTION gps_update_connectivity()
RETURNS TABLE (tenant_id uuid, vendor_id uuid, vehicle_id uuid, connectivity text, last_at timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH limits AS (
    SELECT t.id,
      make_interval(mins => coalesce((t.settings -> 'tracking' ->> 'staleAfterMinutes')::int, 10)) AS stale_after,
      make_interval(mins => coalesce((t.settings -> 'tracking' ->> 'offlineAfterMinutes')::int, 60)) AS offline_after
    FROM tenants t
  ), wanted AS (
    SELECT s.vehicle_id,
      CASE
        WHEN s.received_at < now() - l.offline_after THEN 'offline'
        WHEN s.received_at < now() - l.stale_after THEN 'stale'
        ELSE 'online'
      END AS next
    FROM vehicle_states s JOIN limits l ON l.id = s.tenant_id
  )
  UPDATE vehicle_states s SET connectivity = w.next, updated_at = now()
  FROM wanted w
  WHERE s.vehicle_id = w.vehicle_id AND s.connectivity <> w.next
  RETURNING s.tenant_id, s.vendor_id, s.vehicle_id, s.connectivity, s.last_at
$$;
--> statement-breakpoint

-- ── Row-level security ──────────────────────────────────────────────────────
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['trips', 'trip_stops', 'trip_segments', 'trip_events', 'geofence_events', 'telemetry_points', 'vehicle_states']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR ALL TO vms_app USING (tenant_id = app_current_tenant() AND app_vendor_visible(vendor_id)) WITH CHECK (tenant_id = app_current_tenant() AND app_vendor_visible(vendor_id))',
      t || '_tenant_vendor', t);
  END LOOP;
END
$$;
--> statement-breakpoint
-- Tenant-wide geofences (no vendor) apply to every vendor; only tenant-scope users can manage them.
ALTER TABLE geofences ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY geofences_read ON geofences FOR SELECT TO vms_app
  USING (tenant_id = app_current_tenant() AND (vendor_id IS NULL OR app_vendor_visible(vendor_id)));
--> statement-breakpoint
CREATE POLICY geofences_insert ON geofences FOR INSERT TO vms_app
  WITH CHECK (tenant_id = app_current_tenant() AND (CASE WHEN vendor_id IS NULL THEN app_scope() = 'tenant' ELSE app_vendor_visible(vendor_id) END));
--> statement-breakpoint
CREATE POLICY geofences_update ON geofences FOR UPDATE TO vms_app
  USING (tenant_id = app_current_tenant() AND (CASE WHEN vendor_id IS NULL THEN app_scope() = 'tenant' ELSE app_vendor_visible(vendor_id) END))
  WITH CHECK (tenant_id = app_current_tenant() AND (CASE WHEN vendor_id IS NULL THEN app_scope() = 'tenant' ELSE app_vendor_visible(vendor_id) END));
--> statement-breakpoint
ALTER TABLE gps_accounts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY gps_accounts_tenant ON gps_accounts FOR ALL TO vms_app
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());
--> statement-breakpoint

-- ── updated_at triggers ─────────────────────────────────────────────────────
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['trips', 'trip_stops', 'trip_segments', 'geofences', 'geofence_events', 'gps_accounts']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t || '_set_updated_at', t);
  END LOOP;
END
$$;
--> statement-breakpoint

-- ── Offline sync: trips ─────────────────────────────────────────────────────
CREATE TRIGGER trips_sync AFTER INSERT OR UPDATE ON trips FOR EACH ROW EXECUTE FUNCTION sync_row_trigger('trip', 'vendor_id', 'false');
--> statement-breakpoint
-- Stops, vehicle segments and timeline entries change how a trip is shown.
CREATE OR REPLACE FUNCTION sync_trip_child_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  n jsonb := to_jsonb(NEW);
BEGIN
  PERFORM sync_log((n->>'tenant_id')::uuid, 'trip', (n->>'trip_id')::uuid, 'upsert', (n->>'vendor_id')::uuid, false);
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER trip_stops_sync AFTER INSERT OR UPDATE ON trip_stops FOR EACH ROW EXECUTE FUNCTION sync_trip_child_trigger();
--> statement-breakpoint
CREATE TRIGGER trip_segments_sync AFTER INSERT OR UPDATE ON trip_segments FOR EACH ROW EXECUTE FUNCTION sync_trip_child_trigger();
--> statement-breakpoint
CREATE TRIGGER trip_events_sync AFTER INSERT ON trip_events FOR EACH ROW EXECUTE FUNCTION sync_trip_child_trigger();
--> statement-breakpoint

-- ── Grants ──────────────────────────────────────────────────────────────────
-- Trip events, geofence events and telemetry are append-only.
GRANT SELECT, INSERT, UPDATE ON trips, trip_segments, geofences, gps_accounts, vehicle_states TO vms_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON trip_stops TO vms_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON trip_events, geofence_events, telemetry_points TO vms_app;
--> statement-breakpoint
REVOKE ALL ON FUNCTION telemetry_ensure_partitions(integer), telemetry_drop_partitions(integer), next_tenant_counter(text),
  gps_account_by_token(text), gps_update_connectivity() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION next_tenant_counter(text), gps_account_by_token(text) TO vms_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION telemetry_ensure_partitions(integer), telemetry_drop_partitions(integer), gps_update_connectivity() TO vms_worker;
