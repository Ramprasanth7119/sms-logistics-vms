-- Phase 7: alerts and notifications — row-level security, triggers, worker functions, grants.

-- Alerts follow the vendor scope; organization-level alerts (no vendor, e.g. overdue invoices) are
-- visible to tenant-scope users only.
ALTER TABLE alerts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY alerts_tenant_vendor ON alerts FOR ALL TO vms_app
  USING (tenant_id = app_current_tenant() AND app_vendor_visible(vendor_id))
  WITH CHECK (tenant_id = app_current_tenant() AND app_vendor_visible(vendor_id));
--> statement-breakpoint

-- Rules and targets: organization-wide rows apply to every vendor but only tenant-scope users
-- change them; vendor users manage the overrides and targets of their own vendors.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['alert_rules', 'notification_targets']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT TO vms_app USING (tenant_id = app_current_tenant() AND (vendor_id IS NULL OR app_vendor_visible(vendor_id)))', t || '_read', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT TO vms_app WITH CHECK (tenant_id = app_current_tenant() AND (CASE WHEN vendor_id IS NULL THEN app_scope() = ''tenant'' ELSE app_vendor_visible(vendor_id) END))', t || '_insert', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR UPDATE TO vms_app USING (tenant_id = app_current_tenant() AND (CASE WHEN vendor_id IS NULL THEN app_scope() = ''tenant'' ELSE app_vendor_visible(vendor_id) END)) WITH CHECK (tenant_id = app_current_tenant() AND (CASE WHEN vendor_id IS NULL THEN app_scope() = ''tenant'' ELSE app_vendor_visible(vendor_id) END))', t || '_update', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR DELETE TO vms_app USING (tenant_id = app_current_tenant() AND (CASE WHEN vendor_id IS NULL THEN app_scope() = ''tenant'' ELSE app_vendor_visible(vendor_id) END))', t || '_delete', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['notification_channels', 'notification_deliveries']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR ALL TO vms_app USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant())', t || '_tenant', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['alert_rules', 'alerts', 'notification_channels', 'notification_targets', 'notification_deliveries']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t || '_set_updated_at', t);
  END LOOP;
END
$$;
--> statement-breakpoint

-- Active organizations, for the worker's periodic alert scans.
CREATE OR REPLACE FUNCTION alert_tenants()
RETURNS TABLE (tenant_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT id FROM tenants WHERE status = 'active'
$$;
--> statement-breakpoint

-- Claims due deliveries across organizations for sending (several workers may run). A delivery
-- stuck in 'sending' (worker crashed) is claimed again after five minutes.
CREATE OR REPLACE FUNCTION notification_claim(p_limit integer)
RETURNS TABLE (id uuid, tenant_id uuid, channel text, attempts integer)
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE notification_deliveries d
  SET status = 'sending', attempts = d.attempts + 1, updated_at = now()
  WHERE d.id IN (
    SELECT x.id FROM notification_deliveries x
    WHERE (x.status IN ('queued', 'retrying') AND x.next_attempt_at <= now())
       OR (x.status = 'sending' AND x.updated_at < now() - interval '5 minutes')
    ORDER BY x.next_attempt_at
    LIMIT p_limit
    FOR UPDATE SKIP LOCKED
  )
  RETURNING d.id, d.tenant_id, d.channel, d.attempts
$$;
--> statement-breakpoint

-- Delivery receipts from providers (e.g. WhatsApp status webhooks), matched by message id.
-- Statuses only move forward: sent → delivered → read, or → failed.
CREATE OR REPLACE FUNCTION notification_provider_status(p_provider text, p_message_id text, p_status text, p_error text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  n integer;
BEGIN
  IF p_status NOT IN ('delivered', 'read', 'failed') THEN
    RETURN false;
  END IF;
  UPDATE notification_deliveries d
  SET status = p_status,
      delivered_at = CASE WHEN p_status IN ('delivered', 'read') THEN coalesce(d.delivered_at, now()) ELSE d.delivered_at END,
      read_at = CASE WHEN p_status = 'read' THEN coalesce(d.read_at, now()) ELSE d.read_at END,
      error = CASE WHEN p_status = 'failed' THEN left(p_error, 500) ELSE d.error END,
      updated_at = now()
  WHERE d.provider = p_provider AND d.provider_message_id = p_message_id
    AND (CASE d.status WHEN 'sent' THEN 1 WHEN 'delivered' THEN 2 WHEN 'read' THEN 3 ELSE 0 END)
        < (CASE p_status WHEN 'delivered' THEN 2 WHEN 'read' THEN 3 ELSE 4 END)
    AND d.status <> 'failed';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n > 0;
END
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION alert_tenants(), notification_claim(integer), notification_provider_status(text, text, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION alert_tenants(), notification_claim(integer) TO vms_worker;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION notification_provider_status(text, text, text, text) TO vms_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON alert_rules, notification_targets TO vms_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON alerts, notification_channels, notification_deliveries TO vms_app;
