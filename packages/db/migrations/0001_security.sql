-- Security foundation: database roles, row-level security, audit-log integrity, grants.
--
-- Roles
--   vms_app     group role the API connects as (via a login role). Subject to RLS on every tenant table.
--   vms_worker  group role for background workers. Narrow grants; explicit policies.
-- The migration/owner role owns all tables and is not subject to RLS (used for migrations and seeding only).

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vms_app') THEN
    CREATE ROLE vms_app NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vms_worker') THEN
    CREATE ROLE vms_worker NOLOGIN;
  END IF;
END
$$;
--> statement-breakpoint

-- ── Request context helpers ────────────────────────────────────────────────
-- The API sets these with set_config(..., is_local => true) at the start of every transaction.
CREATE OR REPLACE FUNCTION app_current_tenant() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.tenant_id', true), '')::uuid
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_current_user() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.user_id', true), '')::uuid
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_scope() RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT coalesce(current_setting('app.scope', true), '')
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_is_platform() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT coalesce(current_setting('app.platform', true), '') = 'on'
$$;
--> statement-breakpoint
-- True when a row owned by vendor `v` is inside the caller's vendor scope.
CREATE OR REPLACE FUNCTION app_vendor_visible(v uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT app_scope() = 'tenant'
      OR (v IS NOT NULL
          AND app_scope() IN ('vendor', 'self')
          AND v = ANY (coalesce(nullif(current_setting('app.vendor_ids', true), ''), '{}')::uuid[]))
$$;
--> statement-breakpoint

-- Vendor ids of one of the caller's own memberships. Used while signing in, before a tenant
-- context exists. SECURITY DEFINER, but only answers for memberships of app.user_id.
CREATE OR REPLACE FUNCTION auth_membership_vendor_ids(p_membership_id uuid) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce(array_agg(mv.vendor_id ORDER BY mv.vendor_id), '{}')
  FROM membership_vendors mv
  JOIN memberships m ON m.id = mv.membership_id
  WHERE mv.membership_id = p_membership_id
    AND m.user_id = app_current_user()
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION auth_membership_vendor_ids(uuid) FROM PUBLIC;
--> statement-breakpoint

-- ── Row-level security ─────────────────────────────────────────────────────
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenants_select ON tenants FOR SELECT TO vms_app USING (
  id = app_current_tenant()
  OR app_is_platform()
  OR id IN (SELECT m.tenant_id FROM memberships m WHERE m.user_id = app_current_user())
);
--> statement-breakpoint
CREATE POLICY tenants_insert ON tenants FOR INSERT TO vms_app WITH CHECK (app_is_platform());
--> statement-breakpoint
CREATE POLICY tenants_update ON tenants FOR UPDATE TO vms_app
  USING (id = app_current_tenant() OR app_is_platform())
  WITH CHECK (id = app_current_tenant() OR app_is_platform());
--> statement-breakpoint

ALTER TABLE vendors ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY vendors_tenant ON vendors FOR ALL TO vms_app
  USING (tenant_id = app_current_tenant() AND app_vendor_visible(id))
  WITH CHECK (tenant_id = app_current_tenant() AND app_vendor_visible(id));
--> statement-breakpoint

ALTER TABLE roles ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY roles_select ON roles FOR SELECT TO vms_app
  USING (tenant_id IS NULL OR tenant_id = app_current_tenant());
--> statement-breakpoint

ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Visible: your own memberships (any tenant, needed to sign in and switch tenants), or memberships
-- in the current tenant that fall inside your vendor scope.
CREATE POLICY memberships_select ON memberships FOR SELECT TO vms_app USING (
  user_id = app_current_user()
  OR (
    tenant_id = app_current_tenant()
    AND (
      app_scope() = 'tenant'
      OR EXISTS (
        SELECT 1 FROM membership_vendors mv
        WHERE mv.membership_id = memberships.id AND app_vendor_visible(mv.vendor_id)
      )
    )
  )
);
--> statement-breakpoint
CREATE POLICY memberships_insert ON memberships FOR INSERT TO vms_app
  WITH CHECK (tenant_id = app_current_tenant());
--> statement-breakpoint
CREATE POLICY memberships_update ON memberships FOR UPDATE TO vms_app
  USING (
    tenant_id = app_current_tenant()
    AND (
      app_scope() = 'tenant'
      OR EXISTS (
        SELECT 1 FROM membership_vendors mv
        WHERE mv.membership_id = memberships.id AND app_vendor_visible(mv.vendor_id)
      )
    )
  )
  WITH CHECK (tenant_id = app_current_tenant());
--> statement-breakpoint

ALTER TABLE membership_vendors ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY membership_vendors_tenant ON membership_vendors FOR ALL TO vms_app
  USING (tenant_id = app_current_tenant() AND app_vendor_visible(vendor_id))
  WITH CHECK (tenant_id = app_current_tenant() AND app_vendor_visible(vendor_id));
--> statement-breakpoint

ALTER TABLE files ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Files without a vendor belong to the tenant as a whole and are visible to tenant-wide scope only.
CREATE POLICY files_tenant ON files FOR ALL TO vms_app
  USING (
    tenant_id = app_current_tenant()
    AND ((vendor_id IS NULL AND app_scope() = 'tenant') OR app_vendor_visible(vendor_id))
  )
  WITH CHECK (
    tenant_id = app_current_tenant()
    AND ((vendor_id IS NULL AND app_scope() = 'tenant') OR app_vendor_visible(vendor_id))
  );
--> statement-breakpoint

ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY audit_logs_select ON audit_logs FOR SELECT TO vms_app
  USING (tenant_id = app_current_tenant());
--> statement-breakpoint
CREATE POLICY audit_logs_insert ON audit_logs FOR INSERT TO vms_app
  WITH CHECK (tenant_id IS NULL OR tenant_id = app_current_tenant());
--> statement-breakpoint

ALTER TABLE event_outbox ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY event_outbox_insert ON event_outbox FOR INSERT TO vms_app
  WITH CHECK (tenant_id IS NULL OR tenant_id = app_current_tenant());
--> statement-breakpoint
CREATE POLICY event_outbox_worker ON event_outbox FOR ALL TO vms_worker USING (true) WITH CHECK (true);
--> statement-breakpoint

ALTER TABLE processed_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY processed_events_worker ON processed_events FOR ALL TO vms_worker USING (true) WITH CHECK (true);
--> statement-breakpoint

ALTER TABLE idempotency_keys ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY idempotency_keys_owner ON idempotency_keys FOR ALL TO vms_app
  USING (user_id = app_current_user())
  WITH CHECK (user_id = app_current_user());
--> statement-breakpoint

-- ── Audit log integrity ────────────────────────────────────────────────────
-- Each row's hash covers the previous row's hash for the same tenant (NULL tenant = platform chain).
CREATE OR REPLACE FUNCTION audit_row_digest(prev text, r audit_logs) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT encode(sha256(convert_to(concat_ws('|',
    coalesce(prev, ''),
    r.id::text,
    coalesce(r.tenant_id::text, ''),
    to_char(r.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'),
    r.actor_type,
    coalesce(r.actor_id::text, ''),
    r.action,
    r.entity_type,
    coalesce(r.entity_id, ''),
    coalesce(r.before::text, ''),
    coalesce(r.after::text, '')
  ), 'UTF8')), 'hex')
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION audit_logs_chain() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  prev text;
BEGIN
  -- Serialize appends per chain so two concurrent inserts cannot share a predecessor.
  PERFORM pg_advisory_xact_lock(hashtextextended('audit:' || coalesce(NEW.tenant_id::text, 'platform'), 0));
  SELECT a.hash INTO prev
  FROM audit_logs a
  WHERE a.tenant_id IS NOT DISTINCT FROM NEW.tenant_id
  ORDER BY a.seq DESC
  LIMIT 1;
  NEW.prev_hash := prev;
  NEW.hash := audit_row_digest(prev, NEW);
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER audit_logs_chain_trg BEFORE INSERT ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION audit_logs_chain();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION audit_logs_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only' USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE TRIGGER audit_logs_immutable_trg BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION audit_logs_immutable();
--> statement-breakpoint
CREATE TRIGGER audit_logs_no_truncate_trg BEFORE TRUNCATE ON audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION audit_logs_immutable();
--> statement-breakpoint
-- Returns the seq of the first row whose hash does not verify, or NULL when the chain is intact.
CREATE OR REPLACE FUNCTION audit_verify_chain(p_tenant uuid) RETURNS bigint
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  r audit_logs;
  prev text := NULL;
BEGIN
  FOR r IN SELECT * FROM audit_logs WHERE tenant_id IS NOT DISTINCT FROM p_tenant ORDER BY seq LOOP
    IF r.prev_hash IS DISTINCT FROM prev OR r.hash <> audit_row_digest(prev, r) THEN
      RETURN r.seq;
    END IF;
    prev := r.hash;
  END LOOP;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION audit_verify_chain(uuid) FROM PUBLIC;
--> statement-breakpoint

-- ── updated_at maintenance ─────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
--> statement-breakpoint
DO $$
DECLARE
  t text;
BEGIN
  FOR t IN
    SELECT c.table_name FROM information_schema.columns c
    WHERE c.table_schema = 'public' AND c.column_name = 'updated_at'
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()',
                   t || '_set_updated_at', t);
  END LOOP;
END
$$;
--> statement-breakpoint

-- ── Grants ─────────────────────────────────────────────────────────────────
GRANT USAGE ON SCHEMA public TO vms_app, vms_worker;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON
  tenants, vendors, users, memberships, sessions, refresh_tokens, mfa_totp, otp_challenges,
  password_tokens, files, idempotency_keys, mfa_recovery_codes
TO vms_app;
--> statement-breakpoint
GRANT DELETE ON membership_vendors, mfa_totp, mfa_recovery_codes, idempotency_keys TO vms_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON membership_vendors, audit_logs, event_outbox TO vms_app;
--> statement-breakpoint
GRANT SELECT ON roles, permissions, role_permissions TO vms_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION auth_membership_vendor_ids(uuid) TO vms_app;
--> statement-breakpoint
GRANT SELECT, UPDATE ON event_outbox TO vms_worker;
--> statement-breakpoint
GRANT SELECT, INSERT ON processed_events TO vms_worker;
--> statement-breakpoint
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO vms_app, vms_worker;
