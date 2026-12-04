-- Security fixes that must not edit the already-applied init migration.
--
-- 1. Owners can still see a staff member after turning them off.
--    The person must belong to the current shop and must not be deleted.
-- 2. Each sale stores a fingerprint of the cart next to its idempotency key.
-- 3. app_migrator no longer has BYPASSRLS. Login still works because the
--    security-definer functions are allowed by policies on the login tables only.
--    Shop tables (products, sales, stock, dues) stay closed unless a shop id is set.

DROP POLICY users_select_coworker ON users;

CREATE POLICY users_select_coworker ON users
  FOR SELECT
  USING (
    deleted_at IS NULL
    AND EXISTS (
      SELECT 1
      FROM memberships m
      WHERE m.user_id = users.id
        AND m.business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid
        AND m.deleted_at IS NULL
    )
  );

-- Nullable because old sale rows are append-only and cannot be backfilled.
ALTER TABLE sales ADD COLUMN idempotency_fingerprint text;

-- A new login deletes that person's older sessions.
CREATE FUNCTION app_private.delete_user_sessions(p_user_id uuid)
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
  WITH removed AS (
    DELETE FROM sessions WHERE user_id = p_user_id RETURNING 1
  )
  SELECT COUNT(*)::int FROM removed
$fn$;

REVOKE ALL ON FUNCTION app_private.delete_user_sessions(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.delete_user_sessions(uuid) TO app_user;

-- These policies are only for the migration role. They do not apply to app_user.
-- Tenant tables are intentionally left out, so a migrator connection with no
-- shop setting still sees zero products, sales, and dues.

CREATE POLICY users_migrator ON users
  TO app_migrator
  USING (true)
  WITH CHECK (true);

CREATE POLICY user_credentials_migrator ON user_credentials
  TO app_migrator
  USING (true)
  WITH CHECK (true);

CREATE POLICY recovery_codes_migrator ON recovery_codes
  TO app_migrator
  USING (true)
  WITH CHECK (true);

CREATE POLICY sessions_migrator ON sessions
  TO app_migrator
  USING (true)
  WITH CHECK (true);

CREATE POLICY businesses_migrator ON businesses
  TO app_migrator
  USING (true)
  WITH CHECK (true);

CREATE POLICY memberships_migrator ON memberships
  TO app_migrator
  USING (true)
  WITH CHECK (true);

CREATE POLICY audit_logs_migrator ON audit_logs
  TO app_migrator
  USING (true)
  WITH CHECK (true);

CREATE POLICY password_reset_tokens_migrator ON password_reset_tokens
  TO app_migrator
  USING (true)
  WITH CHECK (true);

CREATE POLICY invoice_counters_migrator ON invoice_counters
  TO app_migrator
  USING (true)
  WITH CHECK (true);

-- app_migrator cannot change its own role flags. `pnpm db:migrate` runs
-- bootstrap first, as the database superuser, and that sets NOBYPASSRLS.
-- This migration only adds the policies those functions need once bypass is off.
