-- Phase 2 security and integrity: no overlapping assignments, row-level security, triggers, grants.

CREATE EXTENSION IF NOT EXISTS btree_gist;
--> statement-breakpoint

-- ── Assignment integrity (enforced by the database, not just the application) ──
-- A vehicle has at most one driver at any moment, and a driver at most one vehicle.
ALTER TABLE vehicle_driver_assignments ADD CONSTRAINT vda_vehicle_no_overlap
  EXCLUDE USING gist (tenant_id WITH =, vehicle_id WITH =, tstzrange(starts_at, ends_at, '[)') WITH &&);
--> statement-breakpoint
ALTER TABLE vehicle_driver_assignments ADD CONSTRAINT vda_driver_no_overlap
  EXCLUDE USING gist (tenant_id WITH =, driver_id WITH =, tstzrange(starts_at, ends_at, '[)') WITH &&);
--> statement-breakpoint
-- A device is in one vehicle at a time; a vehicle has one GPS device and one fuel sensor at a time.
ALTER TABLE device_assignments ADD CONSTRAINT da_device_no_overlap
  EXCLUDE USING gist (tenant_id WITH =, device_id WITH =, tstzrange(starts_at, ends_at, '[)') WITH &&);
--> statement-breakpoint
ALTER TABLE device_assignments ADD CONSTRAINT da_vehicle_kind_no_overlap
  EXCLUDE USING gist (tenant_id WITH =, vehicle_id WITH =, device_kind WITH =, tstzrange(starts_at, ends_at, '[)') WITH &&);
--> statement-breakpoint

-- ── Row-level security ──────────────────────────────────────────────────────
-- Tenant-wide master data: every user of the tenant may read it; writes are gated by permissions.
ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY customers_tenant ON customers FOR ALL TO vms_app
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());
--> statement-breakpoint
ALTER TABLE customer_sites ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY customer_sites_tenant ON customer_sites FOR ALL TO vms_app
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());
--> statement-breakpoint
ALTER TABLE suppliers ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY suppliers_tenant ON suppliers FOR ALL TO vms_app
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());
--> statement-breakpoint

-- Vendor-owned operational data.
ALTER TABLE vehicles ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY vehicles_tenant_vendor ON vehicles FOR ALL TO vms_app
  USING (tenant_id = app_current_tenant() AND app_vendor_visible(vendor_id))
  WITH CHECK (tenant_id = app_current_tenant() AND app_vendor_visible(vendor_id));
--> statement-breakpoint
ALTER TABLE drivers ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY drivers_tenant_vendor ON drivers FOR ALL TO vms_app
  USING (tenant_id = app_current_tenant() AND app_vendor_visible(vendor_id))
  WITH CHECK (tenant_id = app_current_tenant() AND app_vendor_visible(vendor_id));
--> statement-breakpoint
ALTER TABLE vehicle_driver_assignments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY vda_tenant_vendor ON vehicle_driver_assignments FOR ALL TO vms_app
  USING (tenant_id = app_current_tenant() AND app_vendor_visible(vendor_id))
  WITH CHECK (tenant_id = app_current_tenant() AND app_vendor_visible(vendor_id));
--> statement-breakpoint
ALTER TABLE device_assignments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY da_tenant_vendor ON device_assignments FOR ALL TO vms_app
  USING (tenant_id = app_current_tenant() AND app_vendor_visible(vendor_id))
  WITH CHECK (tenant_id = app_current_tenant() AND app_vendor_visible(vendor_id));
--> statement-breakpoint

-- Devices and documents may be tenant-level (vendor_id null): those are visible to tenant-wide scope only.
ALTER TABLE devices ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY devices_tenant_vendor ON devices FOR ALL TO vms_app
  USING (tenant_id = app_current_tenant() AND ((vendor_id IS NULL AND app_scope() = 'tenant') OR app_vendor_visible(vendor_id)))
  WITH CHECK (tenant_id = app_current_tenant() AND ((vendor_id IS NULL AND app_scope() = 'tenant') OR app_vendor_visible(vendor_id)));
--> statement-breakpoint
ALTER TABLE documents ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY documents_tenant_vendor ON documents FOR ALL TO vms_app
  USING (tenant_id = app_current_tenant() AND ((vendor_id IS NULL AND app_scope() = 'tenant') OR app_vendor_visible(vendor_id)))
  WITH CHECK (tenant_id = app_current_tenant() AND ((vendor_id IS NULL AND app_scope() = 'tenant') OR app_vendor_visible(vendor_id)));
--> statement-breakpoint

-- ── updated_at triggers for the new tables ─────────────────────────────────
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['customers', 'customer_sites', 'suppliers', 'vehicles', 'drivers',
                           'vehicle_driver_assignments', 'devices', 'device_assignments', 'documents']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()',
                   t || '_set_updated_at', t);
  END LOOP;
END
$$;
--> statement-breakpoint

-- ── Grants (soft delete only: no DELETE) ───────────────────────────────────
GRANT SELECT, INSERT, UPDATE ON
  customers, customer_sites, suppliers, vehicles, drivers, vehicle_driver_assignments,
  devices, device_assignments, documents
TO vms_app;
