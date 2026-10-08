-- Phase 8: maintenance — row-level security, triggers, grants.

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['maintenance_plans', 'work_orders', 'vehicle_components']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR ALL TO vms_app USING (tenant_id = app_current_tenant() AND app_vendor_visible(vendor_id)) WITH CHECK (tenant_id = app_current_tenant() AND app_vendor_visible(vendor_id))',
      t || '_tenant_vendor', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t || '_set_updated_at', t);
  END LOOP;
END
$$;
--> statement-breakpoint
-- Lines follow their work order (whose vendor scope is checked by its own policy).
ALTER TABLE work_order_lines ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY work_order_lines_tenant ON work_order_lines FOR ALL TO vms_app
  USING (tenant_id = app_current_tenant() AND EXISTS (SELECT 1 FROM work_orders w WHERE w.id = work_order_id))
  WITH CHECK (tenant_id = app_current_tenant() AND EXISTS (SELECT 1 FROM work_orders w WHERE w.id = work_order_id));
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON maintenance_plans, work_orders, vehicle_components TO vms_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON work_order_lines TO vms_app;
