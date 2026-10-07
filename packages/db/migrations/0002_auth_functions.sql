-- Accept pending invitations for the signed-in user (called after an invite link sets the password).
-- SECURITY DEFINER because no tenant context exists yet; it only touches app.user_id's own memberships.
CREATE OR REPLACE FUNCTION auth_accept_invites() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  n integer;
BEGIN
  IF app_current_user() IS NULL THEN
    RAISE EXCEPTION 'auth_accept_invites requires app.user_id';
  END IF;
  UPDATE memberships
     SET status = 'active', version = version + 1
   WHERE user_id = app_current_user() AND status = 'invited';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION auth_accept_invites() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION auth_accept_invites() TO vms_app;
--> statement-breakpoint

-- Housekeeping by the worker: purge expired short-lived auth artefacts and idempotency records.
GRANT SELECT, DELETE ON otp_challenges, password_tokens, refresh_tokens, idempotency_keys TO vms_worker;
--> statement-breakpoint
CREATE POLICY idempotency_keys_worker ON idempotency_keys FOR ALL TO vms_worker USING (true) WITH CHECK (true);
