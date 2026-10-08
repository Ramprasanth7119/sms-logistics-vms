-- Phase 6: finance — row-level security, immutability of posted entries, grants.

-- Vendor-owned: entries and bills are visible within the user's vendor scope.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['finance_entries', 'bills']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR ALL TO vms_app USING (tenant_id = app_current_tenant() AND app_vendor_visible(vendor_id)) WITH CHECK (tenant_id = app_current_tenant() AND app_vendor_visible(vendor_id))',
      t || '_tenant_vendor', t);
  END LOOP;
  -- Tenant-level: categories, customer invoices and payments.
  FOREACH t IN ARRAY ARRAY['finance_categories', 'invoices', 'invoice_lines', 'payments', 'payment_allocations']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR ALL TO vms_app USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant())', t || '_tenant', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['finance_categories', 'finance_entries', 'invoices', 'bills', 'payments', 'payment_allocations']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t || '_set_updated_at', t);
  END LOOP;
END
$$;
--> statement-breakpoint

-- Posted entries are history: only the link to their reversal may be set afterwards.
CREATE OR REPLACE FUNCTION finance_entries_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'posted' THEN
    IF NEW.reversed_by_id IS DISTINCT FROM OLD.reversed_by_id AND OLD.reversed_by_id IS NULL
       AND (to_jsonb(NEW) - 'reversed_by_id' - 'updated_at' - 'version') = (to_jsonb(OLD) - 'reversed_by_id' - 'updated_at' - 'version') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'posted finance entries cannot be changed; reverse them instead' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER finance_entries_immutable BEFORE UPDATE ON finance_entries FOR EACH ROW EXECUTE FUNCTION finance_entries_immutable();
--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE ON finance_categories, finance_entries, invoices, bills, payments, payment_allocations TO vms_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON invoice_lines TO vms_app;
