-- Offline sync: change capture by triggers, row-level security, backfill of existing data.

-- Append one change for a tenant. The counter row is locked until commit, so sequence numbers are
-- assigned in commit order within a tenant: a client that has seen seq N never misses a change < N.
CREATE OR REPLACE FUNCTION sync_log(p_tenant uuid, p_entity text, p_id uuid, p_op text, p_vendor uuid, p_wide boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  s bigint;
BEGIN
  INSERT INTO sync_counters AS c (tenant_id, seq) VALUES (p_tenant, 1)
  ON CONFLICT (tenant_id) DO UPDATE SET seq = c.seq + 1
  RETURNING c.seq INTO s;
  INSERT INTO sync_change_log (tenant_id, seq, entity, entity_id, op, vendor_id, tenant_wide)
  VALUES (p_tenant, s, p_entity, p_id, p_op, p_vendor, p_wide);
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION sync_log(uuid, text, uuid, text, uuid, boolean) FROM PUBLIC;
--> statement-breakpoint

-- Generic row trigger. Arguments: entity name, vendor mode ('vendor_id' | 'self' | 'none'), tenant-wide flag.
-- Columns are read through to_jsonb() so the same function works for tables with different columns.
CREATE OR REPLACE FUNCTION sync_row_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  ent text := TG_ARGV[0];
  mode text := TG_ARGV[1];
  wide boolean := TG_ARGV[2]::boolean;
  n jsonb := to_jsonb(NEW);
  o jsonb;
  new_vendor uuid;
  old_vendor uuid;
  op text;
BEGIN
  new_vendor := CASE mode WHEN 'vendor_id' THEN (n->>'vendor_id')::uuid WHEN 'self' THEN (n->>'id')::uuid ELSE NULL END;
  IF TG_OP = 'UPDATE' THEN
    o := to_jsonb(OLD);
    old_vendor := CASE mode WHEN 'vendor_id' THEN (o->>'vendor_id')::uuid WHEN 'self' THEN (o->>'id')::uuid ELSE NULL END;
    -- Moved to another vendor: users of the old vendor must drop their copy.
    IF old_vendor IS DISTINCT FROM new_vendor THEN
      PERFORM sync_log((o->>'tenant_id')::uuid, ent, (o->>'id')::uuid, 'delete', old_vendor, wide);
    END IF;
  END IF;
  op := CASE
    WHEN n->>'deleted_at' IS NOT NULL THEN 'delete'
    WHEN n ? 'is_current' AND (n->>'is_current') = '0' THEN 'delete'
    ELSE 'upsert'
  END;
  PERFORM sync_log((n->>'tenant_id')::uuid, ent, (n->>'id')::uuid, op, new_vendor, wide);
  RETURN NULL;
END
$$;
--> statement-breakpoint

-- Changes to related rows that alter how a parent is displayed offline.
CREATE OR REPLACE FUNCTION sync_dependent_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  n jsonb := to_jsonb(NEW);
  t uuid := (n->>'tenant_id')::uuid;
  v uuid := (n->>'vendor_id')::uuid;
BEGIN
  IF TG_TABLE_NAME = 'vehicle_driver_assignments' THEN
    PERFORM sync_log(t, 'vehicle', (n->>'vehicle_id')::uuid, 'upsert', v, false);
    PERFORM sync_log(t, 'driver', (n->>'driver_id')::uuid, 'upsert', v, false);
  ELSIF TG_TABLE_NAME = 'device_assignments' THEN
    PERFORM sync_log(t, 'vehicle', (n->>'vehicle_id')::uuid, 'upsert', v, false);
  ELSIF TG_TABLE_NAME = 'customer_sites' THEN
    PERFORM sync_log(t, 'customer', (n->>'customer_id')::uuid, 'upsert', NULL, true);
  ELSIF TG_TABLE_NAME = 'documents' THEN
    -- Document alerts are shown on the owning vehicle / driver.
    IF n->>'owner_type' IN ('vehicle', 'driver') THEN
      PERFORM sync_log(t, n->>'owner_type', (n->>'owner_id')::uuid, 'upsert', v, false);
    END IF;
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint

CREATE TRIGGER vendors_sync AFTER INSERT OR UPDATE ON vendors FOR EACH ROW EXECUTE FUNCTION sync_row_trigger('vendor', 'self', 'false');
--> statement-breakpoint
CREATE TRIGGER branches_sync AFTER INSERT OR UPDATE ON branches FOR EACH ROW EXECUTE FUNCTION sync_row_trigger('branch', 'none', 'true');
--> statement-breakpoint
CREATE TRIGGER customers_sync AFTER INSERT OR UPDATE ON customers FOR EACH ROW EXECUTE FUNCTION sync_row_trigger('customer', 'none', 'true');
--> statement-breakpoint
CREATE TRIGGER suppliers_sync AFTER INSERT OR UPDATE ON suppliers FOR EACH ROW EXECUTE FUNCTION sync_row_trigger('supplier', 'none', 'true');
--> statement-breakpoint
CREATE TRIGGER vehicles_sync AFTER INSERT OR UPDATE ON vehicles FOR EACH ROW EXECUTE FUNCTION sync_row_trigger('vehicle', 'vendor_id', 'false');
--> statement-breakpoint
CREATE TRIGGER drivers_sync AFTER INSERT OR UPDATE ON drivers FOR EACH ROW EXECUTE FUNCTION sync_row_trigger('driver', 'vendor_id', 'false');
--> statement-breakpoint
CREATE TRIGGER devices_sync AFTER INSERT OR UPDATE ON devices FOR EACH ROW EXECUTE FUNCTION sync_row_trigger('device', 'vendor_id', 'false');
--> statement-breakpoint
CREATE TRIGGER documents_sync AFTER INSERT OR UPDATE ON documents FOR EACH ROW EXECUTE FUNCTION sync_row_trigger('document', 'vendor_id', 'false');
--> statement-breakpoint
CREATE TRIGGER documents_sync_owner AFTER INSERT OR UPDATE ON documents FOR EACH ROW EXECUTE FUNCTION sync_dependent_trigger();
--> statement-breakpoint
CREATE TRIGGER vda_sync AFTER INSERT OR UPDATE ON vehicle_driver_assignments FOR EACH ROW EXECUTE FUNCTION sync_dependent_trigger();
--> statement-breakpoint
CREATE TRIGGER da_sync AFTER INSERT OR UPDATE ON device_assignments FOR EACH ROW EXECUTE FUNCTION sync_dependent_trigger();
--> statement-breakpoint
CREATE TRIGGER customer_sites_sync AFTER INSERT OR UPDATE ON customer_sites FOR EACH ROW EXECUTE FUNCTION sync_dependent_trigger();
--> statement-breakpoint

-- Backfill: every existing record becomes one change, so new devices receive the full current state.
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT tenant_id, id FROM vendors ORDER BY tenant_id, id LOOP
    PERFORM sync_log(r.tenant_id, 'vendor', r.id, 'upsert', r.id, false);
  END LOOP;
  FOR r IN SELECT tenant_id, id FROM branches WHERE deleted_at IS NULL LOOP
    PERFORM sync_log(r.tenant_id, 'branch', r.id, 'upsert', NULL, true);
  END LOOP;
  FOR r IN SELECT tenant_id, id FROM customers WHERE deleted_at IS NULL LOOP
    PERFORM sync_log(r.tenant_id, 'customer', r.id, 'upsert', NULL, true);
  END LOOP;
  FOR r IN SELECT tenant_id, id FROM suppliers WHERE deleted_at IS NULL LOOP
    PERFORM sync_log(r.tenant_id, 'supplier', r.id, 'upsert', NULL, true);
  END LOOP;
  FOR r IN SELECT tenant_id, id, vendor_id FROM vehicles WHERE deleted_at IS NULL LOOP
    PERFORM sync_log(r.tenant_id, 'vehicle', r.id, 'upsert', r.vendor_id, false);
  END LOOP;
  FOR r IN SELECT tenant_id, id, vendor_id FROM drivers WHERE deleted_at IS NULL LOOP
    PERFORM sync_log(r.tenant_id, 'driver', r.id, 'upsert', r.vendor_id, false);
  END LOOP;
  FOR r IN SELECT tenant_id, id, vendor_id FROM devices WHERE deleted_at IS NULL LOOP
    PERFORM sync_log(r.tenant_id, 'device', r.id, 'upsert', r.vendor_id, false);
  END LOOP;
  FOR r IN SELECT tenant_id, id, vendor_id FROM documents WHERE deleted_at IS NULL AND is_current = 1 LOOP
    PERFORM sync_log(r.tenant_id, 'document', r.id, 'upsert', r.vendor_id, false);
  END LOOP;
END
$$;
--> statement-breakpoint

-- ── Row-level security ──────────────────────────────────────────────────────
ALTER TABLE sync_change_log ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY sync_change_log_scope ON sync_change_log FOR SELECT TO vms_app USING (
  tenant_id = app_current_tenant()
  AND (
    (vendor_id IS NULL AND (tenant_wide OR app_scope() = 'tenant'))
    OR app_vendor_visible(vendor_id)
  )
);
--> statement-breakpoint
ALTER TABLE sync_mutations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY sync_mutations_owner ON sync_mutations FOR ALL TO vms_app
  USING (tenant_id = app_current_tenant() AND user_id = app_current_user())
  WITH CHECK (tenant_id = app_current_tenant() AND user_id = app_current_user());
--> statement-breakpoint
ALTER TABLE sync_counters ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT ON sync_change_log TO vms_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON sync_mutations TO vms_app;
--> statement-breakpoint

-- ── Retention ───────────────────────────────────────────────────────────────
-- The current tenant's counter and retention watermark (the counter table itself is not readable).
CREATE OR REPLACE FUNCTION sync_state() RETURNS TABLE (seq bigint, pruned_before bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT c.seq, c.pruned_before FROM sync_counters c WHERE c.tenant_id = app_current_tenant()
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION sync_state() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION sync_state() TO vms_app;
--> statement-breakpoint

-- Compaction, run by the worker:
-- 1. A row is removed when a later row exists for the same record and audience (vendor). A device
--    whose cursor is below the removed row also sees the later one, so nothing is lost, and the log
--    keeps one row per record: a new device pulling from 0 still receives the full current state.
-- 2. Deletions older than the given age are removed. pruned_before records the highest removed
--    sequence; a device with an older cursor may have missed a deletion and must resync.
-- 3. Records of applied mutations older than the given age are removed (a device that retries a
--    push later than that is treated as sending a new change).
CREATE OR REPLACE FUNCTION sync_compact(p_tombstone_age interval) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  superseded integer;
  tombstones integer;
BEGIN
  DELETE FROM sync_change_log l
  USING sync_change_log later
  WHERE later.tenant_id = l.tenant_id
    AND later.entity = l.entity
    AND later.entity_id = l.entity_id
    AND later.vendor_id IS NOT DISTINCT FROM l.vendor_id
    AND later.seq > l.seq;
  GET DIAGNOSTICS superseded = ROW_COUNT;

  WITH gone AS (
    DELETE FROM sync_change_log WHERE op = 'delete' AND changed_at < now() - p_tombstone_age
    RETURNING tenant_id, seq
  )
  UPDATE sync_counters c SET pruned_before = GREATEST(c.pruned_before, g.max_seq)
  FROM (SELECT tenant_id, max(seq) AS max_seq FROM gone GROUP BY tenant_id) g
  WHERE c.tenant_id = g.tenant_id;
  GET DIAGNOSTICS tombstones = ROW_COUNT;

  DELETE FROM sync_mutations WHERE received_at < now() - p_tombstone_age;
  RETURN superseded;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION sync_compact(interval) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION sync_compact(interval) TO vms_worker;
