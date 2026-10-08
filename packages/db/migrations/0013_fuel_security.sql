-- Phase 5: fuel — row-level security, triggers, grants, offline sync.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['fuel_transactions', 'fuel_events']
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
CREATE TRIGGER fuel_transactions_sync AFTER INSERT OR UPDATE ON fuel_transactions FOR EACH ROW EXECUTE FUNCTION sync_row_trigger('fuel', 'vendor_id', 'false');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON fuel_transactions, fuel_events TO vms_app;
--> statement-breakpoint
-- Run by the worker: a sensor refill still without a bill after 6 hours becomes an anomaly.
CREATE OR REPLACE FUNCTION fuel_flag_unbilled_refills() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  n integer;
BEGIN
  UPDATE fuel_events SET type = 'refill_without_bill', updated_at = now()
  WHERE type = 'refill' AND status = 'open' AND detected_at < now() - interval '6 hours';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION fuel_flag_unbilled_refills() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION fuel_flag_unbilled_refills() TO vms_worker;
