-- Failed sign-ins and lockouts are audited without a tenant (the caller is not signed in yet).
-- This exposes, to the current tenant only, those events that concern its own members.
CREATE OR REPLACE FUNCTION audit_failed_logins_for_tenant(p_tenant uuid, p_since timestamptz)
RETURNS TABLE (action text, occurred_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT a.action, a.occurred_at
  FROM audit_logs a
  WHERE p_tenant = app_current_tenant()
    AND a.tenant_id IS NULL
    AND a.action IN ('auth.login_failed', 'auth.account_locked')
    AND a.entity_type = 'user'
    AND a.occurred_at >= p_since
    AND a.entity_id IN (SELECT m.user_id::text FROM memberships m WHERE m.tenant_id = p_tenant)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION audit_failed_logins_for_tenant(uuid, timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION audit_failed_logins_for_tenant(uuid, timestamptz) TO vms_app;
