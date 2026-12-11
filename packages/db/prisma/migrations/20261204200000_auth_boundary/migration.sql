-- Auth boundary.
-- Run as app_migrator. This file reowns objects, then SET ROLE app_owner.
-- Do not edit the migrations that already ran.
--
-- Before a session exists, the connection must have logged in as app_auth.
-- Inside SECURITY DEFINER functions current_user is app_owner, so the check
-- uses session_user, which SET ROLE does not change.
-- After a session exists, the proof is the SHA-256 of the cookie.
-- A session lasts 12 hours. start_session computes that itself.

-- The new owner must be allowed to create in the schema, or ALTER OWNER fails.
GRANT USAGE, CREATE ON SCHEMA app_private TO app_owner;
DO $body$
BEGIN
  IF NOT has_schema_privilege('app_owner', 'public', 'CREATE') THEN
    GRANT USAGE, CREATE ON SCHEMA public TO app_owner;
  END IF;
END
$body$;

DO $body$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT n.nspname AS schema_name, c.relname AS object_name, c.relkind
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('public', 'app_private')
      AND c.relkind IN ('r', 'p', 'S', 'v')
  LOOP
    IF r.relkind = 'S' THEN
      EXECUTE format('ALTER SEQUENCE %I.%I OWNER TO app_owner', r.schema_name, r.object_name);
    ELSIF r.relkind = 'v' THEN
      EXECUTE format('ALTER VIEW %I.%I OWNER TO app_owner', r.schema_name, r.object_name);
    ELSE
      EXECUTE format('ALTER TABLE %I.%I OWNER TO app_owner', r.schema_name, r.object_name);
    END IF;
  END LOOP;

  FOR r IN
    SELECT n.nspname AS schema_name, t.typname AS type_name
    FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public' AND t.typtype = 'e'
  LOOP
    EXECUTE format('ALTER TYPE %I.%I OWNER TO app_owner', r.schema_name, r.type_name);
  END LOOP;

  FOR r IN
    SELECT n.nspname AS schema_name, p.proname AS function_name,
           pg_get_function_identity_arguments(p.oid) AS args
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'app_private'
  LOOP
    EXECUTE format('ALTER FUNCTION %I.%I(%s) OWNER TO app_owner', r.schema_name, r.function_name, r.args);
  END LOOP;
END
$body$;

ALTER SCHEMA app_private OWNER TO app_owner;
DO $body$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_namespace n
    JOIN pg_roles r ON r.oid = n.nspowner
    WHERE n.nspname = 'public' AND r.rolname = current_user
  ) THEN
    ALTER SCHEMA public OWNER TO app_owner;
  END IF;
END
$body$;

SET ROLE app_owner;

ALTER DEFAULT PRIVILEGES IN SCHEMA app_private REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

DROP POLICY IF EXISTS users_migrator ON users;
DROP POLICY IF EXISTS user_credentials_migrator ON user_credentials;
DROP POLICY IF EXISTS recovery_codes_migrator ON recovery_codes;
DROP POLICY IF EXISTS sessions_migrator ON sessions;
DROP POLICY IF EXISTS businesses_migrator ON businesses;
DROP POLICY IF EXISTS memberships_migrator ON memberships;
DROP POLICY IF EXISTS audit_logs_migrator ON audit_logs;
DROP POLICY IF EXISTS password_reset_tokens_migrator ON password_reset_tokens;
DROP POLICY IF EXISTS invoice_counters_migrator ON invoice_counters;

DO $body$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT c.relname AS table_name
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', r.table_name || '_owner', r.table_name);
    EXECUTE format(
      'CREATE POLICY %I ON %I AS PERMISSIVE FOR ALL TO app_owner USING (true) WITH CHECK (true)',
      r.table_name || '_owner', r.table_name
    );
  END LOOP;
END
$body$;

CREATE FUNCTION app_private.assert_auth_login()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
BEGIN
  -- current_user here is app_owner. session_user is the login role.
  IF session_user IS DISTINCT FROM 'app_auth' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
END;
$fn$;

CREATE FUNCTION app_private.session_user_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
  SELECT s.user_id
  FROM sessions s
  WHERE s.token_hash = NULLIF(current_setting('app.session_token_hash', true), '')
    AND s.expires_at > now()
  LIMIT 1
$fn$;

CREATE FUNCTION app_private.session_business_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
  SELECT s.business_id
  FROM sessions s
  WHERE s.token_hash = NULLIF(current_setting('app.session_token_hash', true), '')
    AND s.expires_at > now()
  LIMIT 1
$fn$;

CREATE OR REPLACE FUNCTION app_private.actor_role(p_business uuid)
RETURNS member_role
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
  SELECT role FROM memberships
  WHERE user_id = app_private.session_user_id()
    AND business_id = p_business AND active = true AND deleted_at IS NULL
$fn$;

CREATE OR REPLACE FUNCTION app_private.actor_is_owner(p_business uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
  SELECT EXISTS (
    SELECT 1 FROM memberships
    WHERE user_id = app_private.session_user_id()
      AND business_id = p_business AND role = 'OWNER'
      AND active = true AND deleted_at IS NULL
  )
$fn$;

DROP FUNCTION IF EXISTS app_private.lookup_user_by_phone(text);

CREATE FUNCTION app_private.lookup_login(p_phone text)
RETURNS TABLE (
  user_id uuid,
  password_hash text,
  name text,
  preferred_locale text,
  failed_login_count integer,
  locked_until timestamptz,
  has_active_membership boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
BEGIN
  PERFORM app_private.assert_auth_login();
  RETURN QUERY
  SELECT u.id, c.password_hash, u.name, u.preferred_locale, c.failed_login_count, c.locked_until,
    EXISTS (
      SELECT 1 FROM memberships m
      JOIN businesses b ON b.id = m.business_id
      WHERE m.user_id = u.id AND m.active = true AND m.deleted_at IS NULL AND b.deleted_at IS NULL
    )
  FROM users u
  JOIN user_credentials c ON c.user_id = u.id
  WHERE u.phone = p_phone AND u.deleted_at IS NULL;
END;
$fn$;

CREATE OR REPLACE FUNCTION app_private.register_owner(
  p_phone text, p_email text, p_name text, p_password_hash text,
  p_business_name text, p_locale text, p_recovery_hashes jsonb
)
RETURNS TABLE (user_id uuid, business_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_user_id uuid := gen_random_uuid();
  v_business_id uuid := gen_random_uuid();
BEGIN
  PERFORM app_private.assert_auth_login();
  INSERT INTO users (id, phone, email, name, preferred_locale)
  VALUES (v_user_id, p_phone, NULLIF(p_email, ''), p_name, COALESCE(NULLIF(p_locale, ''), 'bn'));
  INSERT INTO user_credentials (user_id, password_hash) VALUES (v_user_id, p_password_hash);
  INSERT INTO businesses (id, name) VALUES (v_business_id, p_business_name);
  INSERT INTO memberships (business_id, user_id, role, active)
  VALUES (v_business_id, v_user_id, 'OWNER', true);
  INSERT INTO recovery_codes (user_id, code_hash)
  SELECT v_user_id, value
  FROM jsonb_array_elements_text(COALESCE(p_recovery_hashes, '[]'::jsonb)) AS value;
  user_id := v_user_id;
  business_id := v_business_id;
  RETURN NEXT;
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'registration_failed' USING ERRCODE = 'P0001';
END;
$fn$;

CREATE OR REPLACE FUNCTION app_private.record_login_failure(p_user_id uuid, p_max bigint, p_lock_minutes bigint)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
BEGIN
  PERFORM app_private.assert_auth_login();
  UPDATE user_credentials
  SET failed_login_count = failed_login_count + 1,
      locked_until = CASE
        WHEN locked_until IS NOT NULL AND locked_until > now() THEN locked_until
        WHEN failed_login_count + 1 >= p_max THEN now() + make_interval(mins => p_lock_minutes::int)
        ELSE NULL
      END
  WHERE user_id = p_user_id;
  RETURN 1;
END;
$fn$;

DROP FUNCTION IF EXISTS app_private.clear_login_failure(uuid);
CREATE FUNCTION app_private.clear_login_failure(p_user_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
BEGIN
  PERFORM app_private.assert_auth_login();
  UPDATE user_credentials SET failed_login_count = 0, locked_until = NULL WHERE user_id = p_user_id;
  RETURN 1;
END;
$fn$;

DROP FUNCTION IF EXISTS app_private.create_session(uuid, uuid, text, text, timestamptz, text, text);
DROP FUNCTION IF EXISTS app_private.delete_user_sessions(uuid);

CREATE FUNCTION app_private.start_session(
  p_phone text, p_token_hash text, p_csrf text, p_ip text, p_user_agent text
)
RETURNS TABLE (user_id uuid, business_id uuid, expires_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_user uuid;
  v_locked boolean;
  v_business uuid;
  v_expires timestamptz;
BEGIN
  PERFORM app_private.assert_auth_login();
  SELECT u.id, (c.locked_until IS NOT NULL AND c.locked_until > now())
    INTO v_user, v_locked
  FROM users u
  JOIN user_credentials c ON c.user_id = u.id
  WHERE u.phone = p_phone AND u.deleted_at IS NULL;
  IF v_user IS NULL OR v_locked IS TRUE THEN
    RAISE EXCEPTION 'login_failed' USING ERRCODE = 'P0001';
  END IF;
  DELETE FROM sessions WHERE sessions.user_id = v_user;
  SELECT m.business_id INTO v_business
  FROM memberships m
  JOIN businesses b ON b.id = m.business_id
  WHERE m.user_id = v_user AND m.active = true AND m.deleted_at IS NULL AND b.deleted_at IS NULL
  ORDER BY b.name
  LIMIT 1;
  IF v_business IS NULL THEN
    RETURN;
  END IF;
  v_expires := now() + interval '12 hours';
  INSERT INTO sessions (user_id, business_id, token_hash, csrf_token, expires_at, ip, user_agent)
  VALUES (v_user, v_business, p_token_hash, p_csrf, v_expires, NULLIF(p_ip, ''), NULLIF(p_user_agent, ''));
  user_id := v_user;
  business_id := v_business;
  expires_at := v_expires;
  RETURN NEXT;
END;
$fn$;

DROP FUNCTION IF EXISTS app_private.set_session_business(text, uuid, uuid);
CREATE FUNCTION app_private.set_session_business(p_token_hash text, p_business_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_user uuid;
BEGIN
  SELECT s.user_id INTO v_user FROM sessions s
  WHERE s.token_hash = p_token_hash AND s.expires_at > now();
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not_a_member' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM memberships
    WHERE user_id = v_user AND business_id = p_business_id AND active = true AND deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'not_a_member' USING ERRCODE = 'P0001';
  END IF;
  UPDATE sessions SET business_id = p_business_id
  WHERE token_hash = p_token_hash AND sessions.user_id = v_user;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_a_member' USING ERRCODE = 'P0001';
  END IF;
  RETURN 1;
END;
$fn$;

DROP FUNCTION IF EXISTS app_private.list_my_businesses(uuid);
CREATE FUNCTION app_private.list_my_businesses(p_token_hash text)
RETURNS TABLE (business_id uuid, business_name text, role member_role, city text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_user uuid;
BEGIN
  SELECT s.user_id INTO v_user FROM sessions s
  WHERE s.token_hash = p_token_hash AND s.expires_at > now();
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT b.id, b.name, m.role, b.city
  FROM memberships m
  JOIN businesses b ON b.id = m.business_id
  WHERE m.user_id = v_user AND m.deleted_at IS NULL AND m.active = true AND b.deleted_at IS NULL
  ORDER BY b.name;
END;
$fn$;

DROP FUNCTION IF EXISTS app_private.create_user_for_owner(text, text, text, text);
CREATE FUNCTION app_private.create_user_for_owner(
  p_token_hash text, p_phone text, p_email text, p_name text, p_password_hash text
)
RETURNS TABLE (user_id uuid, created boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
#variable_conflict use_column
DECLARE
  v_actor uuid;
  v_business uuid;
  v_existing uuid;
  v_new uuid;
BEGIN
  SELECT s.user_id, s.business_id INTO v_actor, v_business
  FROM sessions s
  WHERE s.token_hash = p_token_hash AND s.expires_at > now();
  IF v_actor IS NULL OR v_business IS NULL OR NOT EXISTS (
    SELECT 1 FROM memberships
    WHERE memberships.user_id = v_actor AND memberships.business_id = v_business
      AND role = 'OWNER' AND active = true AND deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT id INTO v_existing FROM users WHERE phone = p_phone AND deleted_at IS NULL;
  IF v_existing IS NOT NULL THEN
    user_id := v_existing;
    created := false;
    RETURN NEXT;
    RETURN;
  END IF;
  v_new := gen_random_uuid();
  INSERT INTO users (id, phone, email, name) VALUES (v_new, p_phone, NULLIF(p_email, ''), p_name);
  INSERT INTO user_credentials (user_id, password_hash) VALUES (v_new, p_password_hash);
  user_id := v_new;
  created := true;
  RETURN NEXT;
EXCEPTION
  WHEN unique_violation THEN
    SELECT id INTO v_existing FROM users WHERE phone = p_phone AND deleted_at IS NULL;
    IF v_existing IS NULL THEN
      RAISE;
    END IF;
    user_id := v_existing;
    created := false;
    RETURN NEXT;
END;
$fn$;

DROP FUNCTION IF EXISTS app_private.revoke_shop_access(uuid, uuid);
CREATE FUNCTION app_private.revoke_shop_access(p_token_hash text, p_target uuid, p_business uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_actor uuid;
  v_role member_role;
  v_removed integer;
BEGIN
  SELECT s.user_id INTO v_actor FROM sessions s
  WHERE s.token_hash = p_token_hash AND s.expires_at > now();
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT role INTO v_role FROM memberships
  WHERE user_id = v_actor AND business_id = p_business AND active = true AND deleted_at IS NULL;
  IF v_role IS DISTINCT FROM 'OWNER' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM memberships
    WHERE user_id = p_target AND business_id = p_business AND deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  DELETE FROM sessions WHERE user_id = p_target AND (business_id = p_business OR business_id IS NULL);
  GET DIAGNOSTICS v_removed = ROW_COUNT;
  IF NOT EXISTS (
    SELECT 1 FROM memberships WHERE user_id = p_target AND active = true AND deleted_at IS NULL
  ) THEN
    DELETE FROM sessions WHERE user_id = p_target;
  END IF;
  RETURN v_removed;
END;
$fn$;

DROP FUNCTION IF EXISTS app_private.revoke_member_sessions(uuid, uuid, uuid);
CREATE FUNCTION app_private.revoke_member_sessions(p_token_hash text, p_target uuid, p_business uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_actor uuid;
  v_actor_role member_role;
  v_target_role member_role;
BEGIN
  SELECT s.user_id INTO v_actor FROM sessions s
  WHERE s.token_hash = p_token_hash AND s.expires_at > now();
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT role INTO v_actor_role FROM memberships
  WHERE user_id = v_actor AND business_id = p_business AND active = true AND deleted_at IS NULL;
  SELECT role INTO v_target_role FROM memberships
  WHERE user_id = p_target AND business_id = p_business AND deleted_at IS NULL;
  IF v_actor_role IS NULL OR v_target_role IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF v_actor_role = 'OWNER' THEN
    NULL;
  ELSIF v_actor_role = 'MANAGER' AND v_target_role = 'STAFF' THEN
    NULL;
  ELSE
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  DELETE FROM sessions WHERE user_id = p_target;
  RETURN 1;
END;
$fn$;

CREATE FUNCTION app_private.issue_password_reset(
  p_token_hash text, p_target uuid, p_business uuid, p_reset_hash text, p_expires timestamptz
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_actor uuid;
  v_actor_role member_role;
  v_target_role member_role;
  v_expires timestamptz;
BEGIN
  SELECT s.user_id INTO v_actor FROM sessions s
  WHERE s.token_hash = p_token_hash AND s.expires_at > now();
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT role INTO v_actor_role FROM memberships
  WHERE user_id = v_actor AND business_id = p_business AND active = true AND deleted_at IS NULL;
  SELECT role INTO v_target_role FROM memberships
  WHERE user_id = p_target AND business_id = p_business AND deleted_at IS NULL;
  IF v_actor_role IS NULL OR v_target_role IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF v_actor_role = 'OWNER' THEN
    NULL;
  ELSIF v_actor_role = 'MANAGER' AND v_target_role = 'STAFF' THEN
    NULL;
  ELSE
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  v_expires := least(p_expires, now() + interval '30 minutes');
  IF v_expires <= now() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  INSERT INTO password_reset_tokens (business_id, user_id, token_hash, expires_at, created_by_id)
  VALUES (p_business, p_target, p_reset_hash, v_expires, v_actor);
  RETURN 1;
END;
$fn$;

CREATE OR REPLACE FUNCTION app_private.consume_recovery_code(
  p_phone text, p_code_hash text, p_new_password_hash text, p_ip text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_user uuid;
  v_code uuid;
BEGIN
  PERFORM app_private.assert_auth_login();
  SELECT id INTO v_user FROM users WHERE phone = p_phone AND deleted_at IS NULL;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'recovery_failed' USING ERRCODE = 'P0001';
  END IF;
  SELECT id INTO v_code FROM recovery_codes
  WHERE user_id = v_user AND used_at IS NULL AND code_hash = p_code_hash
  ORDER BY created_at LIMIT 1 FOR UPDATE;
  IF v_code IS NULL THEN
    RAISE EXCEPTION 'recovery_failed' USING ERRCODE = 'P0001';
  END IF;
  UPDATE recovery_codes SET used_at = now() WHERE id = v_code;
  UPDATE user_credentials
  SET password_hash = p_new_password_hash, failed_login_count = 0, locked_until = NULL
  WHERE user_id = v_user;
  DELETE FROM sessions WHERE user_id = v_user;
  INSERT INTO audit_logs (business_id, user_id, action, entity_type, entity_id, after_json, ip)
  SELECT m.business_id, v_user, 'PASSWORD_RESET', 'user', v_user,
         jsonb_build_object('via', 'recovery_code'), NULLIF(p_ip, '')
  FROM memberships m
  WHERE m.user_id = v_user AND m.active = true AND m.deleted_at IS NULL;
  RETURN v_user;
END;
$fn$;

CREATE OR REPLACE FUNCTION app_private.consume_password_reset(
  p_token_hash text, p_new_password_hash text, p_ip text
)
RETURNS TABLE (user_id uuid, business_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_user uuid;
  v_business uuid;
BEGIN
  PERFORM app_private.assert_auth_login();
  SELECT t.user_id, t.business_id INTO v_user, v_business
  FROM password_reset_tokens t
  WHERE t.token_hash = p_token_hash AND t.used_at IS NULL AND t.expires_at > now()
  FOR UPDATE;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'reset_failed' USING ERRCODE = 'P0001';
  END IF;
  UPDATE password_reset_tokens SET used_at = now()
  WHERE password_reset_tokens.user_id = v_user AND used_at IS NULL;
  UPDATE user_credentials
  SET password_hash = p_new_password_hash, failed_login_count = 0, locked_until = NULL
  WHERE user_credentials.user_id = v_user;
  DELETE FROM sessions WHERE sessions.user_id = v_user;
  INSERT INTO audit_logs (business_id, user_id, action, entity_type, entity_id, after_json, ip)
  VALUES (v_business, v_user, 'PASSWORD_RESET', 'user', v_user,
          jsonb_build_object('via', 'reset_token'), NULLIF(p_ip, ''));
  user_id := v_user;
  business_id := v_business;
  RETURN NEXT;
END;
$fn$;

DROP FUNCTION IF EXISTS app_private.next_invoice_number(uuid, bigint);
CREATE FUNCTION app_private.next_invoice_number(p_token_hash text, p_business_id uuid, p_year bigint)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_ctx uuid;
  v_n integer;
BEGIN
  SELECT s.business_id INTO v_ctx FROM sessions s
  WHERE s.token_hash = p_token_hash AND s.expires_at > now();
  IF v_ctx IS NULL OR v_ctx <> p_business_id THEN
    RAISE EXCEPTION 'business context mismatch' USING ERRCODE = '42501';
  END IF;
  INSERT INTO invoice_counters (business_id, year, last_number)
  VALUES (p_business_id, p_year::int, 0)
  ON CONFLICT (business_id, year) DO NOTHING;
  SELECT last_number INTO v_n FROM invoice_counters
  WHERE business_id = p_business_id AND year = p_year::int FOR UPDATE;
  v_n := v_n + 1;
  UPDATE invoice_counters SET last_number = v_n
  WHERE business_id = p_business_id AND year = p_year::int;
  RETURN v_n;
END;
$fn$;

CREATE OR REPLACE FUNCTION app_private.set_updated_at()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $fn$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$fn$;

CREATE OR REPLACE FUNCTION app_private.reject_mutation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $fn$
BEGIN
  RAISE EXCEPTION 'append-only table % cannot be updated or deleted', TG_TABLE_NAME
    USING ERRCODE = '55000';
END;
$fn$;

CREATE OR REPLACE FUNCTION app_private.prevent_phone_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $fn$
BEGIN
  IF NEW.phone IS DISTINCT FROM OLD.phone THEN
    RAISE EXCEPTION 'phone cannot be changed' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$fn$;

DROP POLICY IF EXISTS businesses_select ON businesses;
CREATE POLICY businesses_select ON businesses FOR SELECT
  USING (id = app_private.session_business_id());
DROP POLICY IF EXISTS businesses_update ON businesses;
CREATE POLICY businesses_update ON businesses FOR UPDATE
  USING (id = app_private.session_business_id() AND app_private.actor_is_owner(id))
  WITH CHECK (id = app_private.session_business_id() AND app_private.actor_is_owner(id));

DROP POLICY IF EXISTS users_select_self ON users;
CREATE POLICY users_select_self ON users FOR SELECT
  USING (id = app_private.session_user_id());
DROP POLICY IF EXISTS users_select_coworker ON users;
CREATE POLICY users_select_coworker ON users FOR SELECT
  USING (
    deleted_at IS NULL AND EXISTS (
      SELECT 1 FROM memberships m
      WHERE m.user_id = users.id
        AND m.business_id = app_private.session_business_id()
        AND m.deleted_at IS NULL
    )
  );
DROP POLICY IF EXISTS users_update_self ON users;
CREATE POLICY users_update_self ON users FOR UPDATE
  USING (id = app_private.session_user_id())
  WITH CHECK (id = app_private.session_user_id());

DROP POLICY IF EXISTS memberships_select ON memberships;
CREATE POLICY memberships_select ON memberships FOR SELECT
  USING (business_id = app_private.session_business_id());
DROP POLICY IF EXISTS memberships_insert ON memberships;
CREATE POLICY memberships_insert ON memberships FOR INSERT
  WITH CHECK (business_id = app_private.session_business_id() AND app_private.actor_is_owner(business_id));
DROP POLICY IF EXISTS memberships_update ON memberships;
CREATE POLICY memberships_update ON memberships FOR UPDATE
  USING (business_id = app_private.session_business_id() AND app_private.actor_is_owner(business_id))
  WITH CHECK (business_id = app_private.session_business_id() AND app_private.actor_is_owner(business_id));

DROP POLICY IF EXISTS categories_tenant ON categories;
CREATE POLICY categories_tenant ON categories
  USING (business_id = app_private.session_business_id())
  WITH CHECK (business_id = app_private.session_business_id());
DROP POLICY IF EXISTS products_tenant ON products;
CREATE POLICY products_tenant ON products
  USING (business_id = app_private.session_business_id())
  WITH CHECK (business_id = app_private.session_business_id());
DROP POLICY IF EXISTS product_variants_tenant ON product_variants;
CREATE POLICY product_variants_tenant ON product_variants
  USING (business_id = app_private.session_business_id())
  WITH CHECK (business_id = app_private.session_business_id());
DROP POLICY IF EXISTS stock_movements_tenant ON stock_movements;
CREATE POLICY stock_movements_tenant ON stock_movements
  USING (business_id = app_private.session_business_id())
  WITH CHECK (business_id = app_private.session_business_id());
DROP POLICY IF EXISTS customers_tenant ON customers;
CREATE POLICY customers_tenant ON customers
  USING (business_id = app_private.session_business_id())
  WITH CHECK (business_id = app_private.session_business_id());
DROP POLICY IF EXISTS customer_ledger_entries_tenant ON customer_ledger_entries;
CREATE POLICY customer_ledger_entries_tenant ON customer_ledger_entries
  USING (business_id = app_private.session_business_id())
  WITH CHECK (business_id = app_private.session_business_id());
DROP POLICY IF EXISTS sales_tenant ON sales;
CREATE POLICY sales_tenant ON sales
  USING (business_id = app_private.session_business_id())
  WITH CHECK (business_id = app_private.session_business_id());
DROP POLICY IF EXISTS sale_items_tenant ON sale_items;
CREATE POLICY sale_items_tenant ON sale_items
  USING (business_id = app_private.session_business_id())
  WITH CHECK (business_id = app_private.session_business_id());
DROP POLICY IF EXISTS payments_tenant ON payments;
CREATE POLICY payments_tenant ON payments
  USING (business_id = app_private.session_business_id())
  WITH CHECK (business_id = app_private.session_business_id());
DROP POLICY IF EXISTS sale_returns_tenant ON sale_returns;
CREATE POLICY sale_returns_tenant ON sale_returns
  USING (business_id = app_private.session_business_id())
  WITH CHECK (business_id = app_private.session_business_id());
DROP POLICY IF EXISTS sale_return_items_tenant ON sale_return_items;
CREATE POLICY sale_return_items_tenant ON sale_return_items
  USING (business_id = app_private.session_business_id())
  WITH CHECK (business_id = app_private.session_business_id());
DROP POLICY IF EXISTS invoice_counters_tenant ON invoice_counters;
CREATE POLICY invoice_counters_tenant ON invoice_counters
  USING (business_id = app_private.session_business_id())
  WITH CHECK (business_id = app_private.session_business_id());
DROP POLICY IF EXISTS audit_logs_tenant ON audit_logs;
CREATE POLICY audit_logs_tenant ON audit_logs
  USING (business_id = app_private.session_business_id())
  WITH CHECK (business_id = app_private.session_business_id());
DROP POLICY IF EXISTS password_reset_tokens_tenant ON password_reset_tokens;

REVOKE ALL ON TABLE password_reset_tokens FROM app_user;
REVOKE ALL ON TABLE user_credentials, recovery_codes, sessions FROM app_user, ai_reader, app_auth, app_migrator;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private FROM app_user;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private FROM ai_reader;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private FROM app_auth;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private FROM app_migrator;

GRANT USAGE ON SCHEMA app_private TO app_user, app_auth, ai_reader;
GRANT USAGE ON SCHEMA public TO app_user, ai_reader;

GRANT EXECUTE ON FUNCTION app_private.session_user_id() TO app_user, ai_reader;
GRANT EXECUTE ON FUNCTION app_private.session_business_id() TO app_user, ai_reader;
GRANT EXECUTE ON FUNCTION app_private.actor_role(uuid) TO app_user, ai_reader;
GRANT EXECUTE ON FUNCTION app_private.actor_is_owner(uuid) TO app_user, ai_reader;
GRANT EXECUTE ON FUNCTION app_private.get_session(text) TO app_user;
GRANT EXECUTE ON FUNCTION app_private.delete_session(text) TO app_user;
GRANT EXECUTE ON FUNCTION app_private.set_session_business(text, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app_private.list_my_businesses(text) TO app_user;
GRANT EXECUTE ON FUNCTION app_private.create_user_for_owner(text, text, text, text, text) TO app_user;
GRANT EXECUTE ON FUNCTION app_private.revoke_shop_access(text, uuid, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app_private.revoke_member_sessions(text, uuid, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app_private.issue_password_reset(text, uuid, uuid, text, timestamptz) TO app_user;
GRANT EXECUTE ON FUNCTION app_private.next_invoice_number(text, uuid, bigint) TO app_user;

GRANT EXECUTE ON FUNCTION app_private.lookup_login(text) TO app_auth;
GRANT EXECUTE ON FUNCTION app_private.register_owner(text, text, text, text, text, text, jsonb) TO app_auth;
GRANT EXECUTE ON FUNCTION app_private.record_login_failure(uuid, bigint, bigint) TO app_auth;
GRANT EXECUTE ON FUNCTION app_private.clear_login_failure(uuid) TO app_auth;
GRANT EXECUTE ON FUNCTION app_private.start_session(text, text, text, text, text) TO app_auth;
GRANT EXECUTE ON FUNCTION app_private.consume_recovery_code(text, text, text, text) TO app_auth;
GRANT EXECUTE ON FUNCTION app_private.consume_password_reset(text, text, text) TO app_auth;

DO $body$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = '_prisma_migrations'
  ) THEN
    GRANT SELECT, INSERT, UPDATE ON TABLE public._prisma_migrations TO app_migrator;
  END IF;
END
$body$;
