-- Stop a temporary table from standing in for a real table inside
-- SECURITY DEFINER functions.
--
-- If search_path does not mention pg_temp, Postgres searches the caller's
-- temporary schema first, even before pg_catalog. A shop login could create
-- a temp table named sessions, grant it to app_owner, and the function would
-- read that table instead of public.sessions.
--
-- Two independent controls:
-- 1. Every table reference is schema-qualified.
-- 2. search_path lists pg_temp last: pg_catalog, public, pg_temp.
-- TEMP on the database is also revoked from PUBLIC so app_user and ai_reader
-- cannot create temporary tables in the first place.
--
-- Run as app_migrator. SET ROLE app_owner before changing objects.
-- Do not edit migrations that already ran.

SET ROLE app_owner;

-- Global, not "IN SCHEMA". The schema-specific revoke did not record a row.
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

DO $body$
BEGIN
  EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', current_database());
  EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM app_user, ai_reader', current_database());
END
$body$;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM app_user, app_auth, ai_reader;

CREATE OR REPLACE FUNCTION app_private.assert_auth_login()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
BEGIN
  IF session_user IS DISTINCT FROM 'app_auth' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
END;
$fn$;

CREATE OR REPLACE FUNCTION app_private.session_user_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
  SELECT s.user_id
  FROM public.sessions s
  WHERE s.token_hash = NULLIF(current_setting('app.session_token_hash', true), '')
    AND s.expires_at > pg_catalog.now()
  LIMIT 1
$fn$;

CREATE OR REPLACE FUNCTION app_private.session_business_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
  SELECT s.business_id
  FROM public.sessions s
  WHERE s.token_hash = NULLIF(current_setting('app.session_token_hash', true), '')
    AND s.expires_at > pg_catalog.now()
  LIMIT 1
$fn$;

CREATE OR REPLACE FUNCTION app_private.actor_role(p_business uuid)
RETURNS public.member_role
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
  SELECT role FROM public.memberships
  WHERE user_id = app_private.session_user_id()
    AND business_id = p_business AND active = true AND deleted_at IS NULL
$fn$;

CREATE OR REPLACE FUNCTION app_private.actor_is_owner(p_business uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
  SELECT EXISTS (
    SELECT 1 FROM public.memberships
    WHERE user_id = app_private.session_user_id()
      AND business_id = p_business AND role = 'OWNER'
      AND active = true AND deleted_at IS NULL
  )
$fn$;

CREATE OR REPLACE FUNCTION app_private.lookup_login(p_phone text)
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
SET search_path = pg_catalog, public, pg_temp
AS $fn$
BEGIN
  PERFORM app_private.assert_auth_login();
  RETURN QUERY
  SELECT u.id, c.password_hash, u.name, u.preferred_locale, c.failed_login_count, c.locked_until,
    EXISTS (
      SELECT 1 FROM public.memberships m
      JOIN public.businesses b ON b.id = m.business_id
      WHERE m.user_id = u.id AND m.active = true AND m.deleted_at IS NULL AND b.deleted_at IS NULL
    )
  FROM public.users u
  JOIN public.user_credentials c ON c.user_id = u.id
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
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  v_user_id uuid := pg_catalog.gen_random_uuid();
  v_business_id uuid := pg_catalog.gen_random_uuid();
BEGIN
  PERFORM app_private.assert_auth_login();
  INSERT INTO public.users (id, phone, email, name, preferred_locale)
  VALUES (v_user_id, p_phone, NULLIF(p_email, ''), p_name, COALESCE(NULLIF(p_locale, ''), 'bn'));
  INSERT INTO public.user_credentials (user_id, password_hash) VALUES (v_user_id, p_password_hash);
  INSERT INTO public.businesses (id, name) VALUES (v_business_id, p_business_name);
  INSERT INTO public.memberships (business_id, user_id, role, active)
  VALUES (v_business_id, v_user_id, 'OWNER', true);
  INSERT INTO public.recovery_codes (user_id, code_hash, expires_at)
  SELECT v_user_id, value, pg_catalog.now() + interval '90 days'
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
SET search_path = pg_catalog, public, pg_temp
AS $fn$
BEGIN
  PERFORM app_private.assert_auth_login();
  UPDATE public.user_credentials
  SET failed_login_count = failed_login_count + 1,
      locked_until = CASE
        WHEN locked_until IS NOT NULL AND locked_until > pg_catalog.now() THEN locked_until
        WHEN failed_login_count + 1 >= p_max THEN pg_catalog.now() + make_interval(mins => p_lock_minutes::int)
        ELSE NULL
      END
  WHERE user_id = p_user_id;
  RETURN 1;
END;
$fn$;

CREATE OR REPLACE FUNCTION app_private.clear_login_failure(p_user_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
BEGIN
  PERFORM app_private.assert_auth_login();
  UPDATE public.user_credentials SET failed_login_count = 0, locked_until = NULL WHERE user_id = p_user_id;
  RETURN 1;
END;
$fn$;

CREATE OR REPLACE FUNCTION app_private.start_session(
  p_phone text, p_token_hash text, p_csrf text, p_ip text, p_user_agent text
)
RETURNS TABLE (user_id uuid, business_id uuid, expires_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  v_user uuid;
  v_locked boolean;
  v_business uuid;
  v_expires timestamptz;
BEGIN
  PERFORM app_private.assert_auth_login();
  SELECT u.id, (c.locked_until IS NOT NULL AND c.locked_until > pg_catalog.now())
    INTO v_user, v_locked
  FROM public.users u
  JOIN public.user_credentials c ON c.user_id = u.id
  WHERE u.phone = p_phone AND u.deleted_at IS NULL;
  IF v_user IS NULL OR v_locked IS TRUE THEN
    RAISE EXCEPTION 'login_failed' USING ERRCODE = 'P0001';
  END IF;
  DELETE FROM public.sessions AS s WHERE s.user_id = v_user;
  SELECT m.business_id INTO v_business
  FROM public.memberships m
  JOIN public.businesses b ON b.id = m.business_id
  WHERE m.user_id = v_user AND m.active = true AND m.deleted_at IS NULL AND b.deleted_at IS NULL
  ORDER BY b.name
  LIMIT 1;
  IF v_business IS NULL THEN
    RETURN;
  END IF;
  v_expires := pg_catalog.now() + interval '12 hours';
  INSERT INTO public.sessions (user_id, business_id, token_hash, csrf_token, expires_at, ip, user_agent)
  VALUES (v_user, v_business, p_token_hash, p_csrf, v_expires, NULLIF(p_ip, ''), NULLIF(p_user_agent, ''));
  user_id := v_user;
  business_id := v_business;
  expires_at := v_expires;
  RETURN NEXT;
END;
$fn$;

CREATE OR REPLACE FUNCTION app_private.get_session(p_token_hash text)
RETURNS TABLE (
  session_id uuid,
  user_id uuid,
  business_id uuid,
  csrf_token text,
  expires_at timestamptz,
  name text,
  preferred_locale text,
  phone text,
  role public.member_role,
  membership_active boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
  SELECT
    s.id,
    s.user_id,
    s.business_id,
    s.csrf_token,
    s.expires_at,
    u.name,
    u.preferred_locale,
    u.phone,
    m.role,
    m.active
  FROM public.sessions s
  JOIN public.users u ON u.id = s.user_id
  LEFT JOIN public.memberships m
    ON m.user_id = s.user_id
   AND m.business_id = s.business_id
   AND m.deleted_at IS NULL
  WHERE s.token_hash = p_token_hash
    AND s.expires_at > pg_catalog.now()
    AND u.deleted_at IS NULL
$fn$;

CREATE OR REPLACE FUNCTION app_private.delete_session(p_token_hash text)
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
  WITH removed AS (
    DELETE FROM public.sessions WHERE token_hash = p_token_hash RETURNING 1
  )
  SELECT COALESCE((SELECT 1 FROM removed), 1)
$fn$;

CREATE OR REPLACE FUNCTION app_private.set_session_business(p_token_hash text, p_business_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  v_user uuid;
BEGIN
  SELECT s.user_id INTO v_user FROM public.sessions s
  WHERE s.token_hash = p_token_hash AND s.expires_at > pg_catalog.now();
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not_a_member' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.memberships
    WHERE user_id = v_user AND business_id = p_business_id AND active = true AND deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'not_a_member' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.sessions SET business_id = p_business_id
  WHERE token_hash = p_token_hash AND user_id = v_user;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_a_member' USING ERRCODE = 'P0001';
  END IF;
  RETURN 1;
END;
$fn$;

CREATE OR REPLACE FUNCTION app_private.list_my_businesses(p_token_hash text)
RETURNS TABLE (business_id uuid, business_name text, role public.member_role, city text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  v_user uuid;
BEGIN
  SELECT s.user_id INTO v_user FROM public.sessions s
  WHERE s.token_hash = p_token_hash AND s.expires_at > pg_catalog.now();
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT b.id, b.name, m.role, b.city
  FROM public.memberships m
  JOIN public.businesses b ON b.id = m.business_id
  WHERE m.user_id = v_user AND m.deleted_at IS NULL AND m.active = true AND b.deleted_at IS NULL
  ORDER BY b.name;
END;
$fn$;

CREATE OR REPLACE FUNCTION app_private.create_user_for_owner(
  p_token_hash text, p_phone text, p_email text, p_name text, p_password_hash text
)
RETURNS TABLE (user_id uuid, created boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
#variable_conflict use_column
DECLARE
  v_actor uuid;
  v_business uuid;
  v_existing uuid;
  v_new uuid;
BEGIN
  SELECT s.user_id, s.business_id INTO v_actor, v_business
  FROM public.sessions s
  WHERE s.token_hash = p_token_hash AND s.expires_at > pg_catalog.now();
  IF v_actor IS NULL OR v_business IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.memberships
    WHERE public.memberships.user_id = v_actor AND public.memberships.business_id = v_business
      AND role = 'OWNER' AND active = true AND deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT id INTO v_existing FROM public.users WHERE phone = p_phone AND deleted_at IS NULL;
  IF v_existing IS NOT NULL THEN
    user_id := v_existing;
    created := false;
    RETURN NEXT;
    RETURN;
  END IF;
  v_new := pg_catalog.gen_random_uuid();
  INSERT INTO public.users (id, phone, email, name) VALUES (v_new, p_phone, NULLIF(p_email, ''), p_name);
  INSERT INTO public.user_credentials (user_id, password_hash) VALUES (v_new, p_password_hash);
  user_id := v_new;
  created := true;
  RETURN NEXT;
EXCEPTION
  WHEN unique_violation THEN
    SELECT id INTO v_existing FROM public.users WHERE phone = p_phone AND deleted_at IS NULL;
    IF v_existing IS NULL THEN
      RAISE;
    END IF;
    user_id := v_existing;
    created := false;
    RETURN NEXT;
END;
$fn$;

CREATE OR REPLACE FUNCTION app_private.revoke_shop_access(p_token_hash text, p_target uuid, p_business uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  v_actor uuid;
  v_role public.member_role;
  v_removed integer;
BEGIN
  SELECT s.user_id INTO v_actor FROM public.sessions s
  WHERE s.token_hash = p_token_hash AND s.expires_at > pg_catalog.now();
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT role INTO v_role FROM public.memberships
  WHERE user_id = v_actor AND business_id = p_business AND active = true AND deleted_at IS NULL;
  IF v_role IS DISTINCT FROM 'OWNER' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.memberships
    WHERE user_id = p_target AND business_id = p_business AND deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.sessions WHERE user_id = p_target AND (business_id = p_business OR business_id IS NULL);
  GET DIAGNOSTICS v_removed = ROW_COUNT;
  IF NOT EXISTS (
    SELECT 1 FROM public.memberships WHERE user_id = p_target AND active = true AND deleted_at IS NULL
  ) THEN
    DELETE FROM public.sessions WHERE user_id = p_target;
  END IF;
  RETURN v_removed;
END;
$fn$;

CREATE OR REPLACE FUNCTION app_private.revoke_member_sessions(p_token_hash text, p_target uuid, p_business uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  v_actor uuid;
  v_actor_role public.member_role;
  v_target_role public.member_role;
BEGIN
  SELECT s.user_id INTO v_actor FROM public.sessions s
  WHERE s.token_hash = p_token_hash AND s.expires_at > pg_catalog.now();
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT role INTO v_actor_role FROM public.memberships
  WHERE user_id = v_actor AND business_id = p_business AND active = true AND deleted_at IS NULL;
  SELECT role INTO v_target_role FROM public.memberships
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
  DELETE FROM public.sessions WHERE user_id = p_target;
  RETURN 1;
END;
$fn$;

CREATE OR REPLACE FUNCTION app_private.issue_password_reset(
  p_token_hash text, p_target uuid, p_business uuid, p_reset_hash text, p_expires timestamptz
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  v_actor uuid;
  v_actor_role public.member_role;
  v_target_role public.member_role;
  v_expires timestamptz;
BEGIN
  SELECT s.user_id INTO v_actor FROM public.sessions s
  WHERE s.token_hash = p_token_hash AND s.expires_at > pg_catalog.now();
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT role INTO v_actor_role FROM public.memberships
  WHERE user_id = v_actor AND business_id = p_business AND active = true AND deleted_at IS NULL;
  SELECT role INTO v_target_role FROM public.memberships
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
  v_expires := least(p_expires, pg_catalog.now() + interval '30 minutes');
  IF v_expires <= pg_catalog.now() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.password_reset_tokens (business_id, user_id, token_hash, expires_at, created_by_id)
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
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  v_user uuid;
  v_code uuid;
BEGIN
  PERFORM app_private.assert_auth_login();
  SELECT id INTO v_user FROM public.users WHERE phone = p_phone AND deleted_at IS NULL;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'recovery_failed' USING ERRCODE = 'P0001';
  END IF;
  SELECT id INTO v_code FROM public.recovery_codes
  WHERE user_id = v_user AND used_at IS NULL AND code_hash = p_code_hash AND expires_at > pg_catalog.now()
  ORDER BY created_at LIMIT 1 FOR UPDATE;
  IF v_code IS NULL THEN
    RAISE EXCEPTION 'recovery_failed' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.recovery_codes SET used_at = pg_catalog.now() WHERE id = v_code;
  UPDATE public.user_credentials
  SET password_hash = p_new_password_hash, failed_login_count = 0, locked_until = NULL
  WHERE user_id = v_user;
  DELETE FROM public.sessions WHERE user_id = v_user;
  INSERT INTO public.audit_logs (business_id, user_id, action, entity_type, entity_id, after_json, ip)
  SELECT m.business_id, v_user, 'PASSWORD_RESET', 'user', v_user,
         jsonb_build_object('via', 'recovery_code'), NULLIF(p_ip, '')
  FROM public.memberships m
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
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  v_user uuid;
  v_business uuid;
BEGIN
  PERFORM app_private.assert_auth_login();
  SELECT t.user_id, t.business_id INTO v_user, v_business
  FROM public.password_reset_tokens t
  WHERE t.token_hash = p_token_hash AND t.used_at IS NULL AND t.expires_at > pg_catalog.now()
  FOR UPDATE;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'reset_failed' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.password_reset_tokens AS t SET used_at = pg_catalog.now()
  WHERE t.user_id = v_user AND t.used_at IS NULL;
  UPDATE public.user_credentials AS c
  SET password_hash = p_new_password_hash, failed_login_count = 0, locked_until = NULL
  WHERE c.user_id = v_user;
  DELETE FROM public.sessions AS s WHERE s.user_id = v_user;
  INSERT INTO public.audit_logs (business_id, user_id, action, entity_type, entity_id, after_json, ip)
  VALUES (v_business, v_user, 'PASSWORD_RESET', 'user', v_user,
          jsonb_build_object('via', 'reset_token'), NULLIF(p_ip, ''));
  user_id := v_user;
  business_id := v_business;
  RETURN NEXT;
END;
$fn$;

CREATE OR REPLACE FUNCTION app_private.next_invoice_number(p_token_hash text, p_business_id uuid, p_year bigint)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  v_ctx uuid;
  v_n integer;
BEGIN
  SELECT s.business_id INTO v_ctx FROM public.sessions s
  WHERE s.token_hash = p_token_hash AND s.expires_at > pg_catalog.now();
  IF v_ctx IS NULL OR v_ctx <> p_business_id THEN
    RAISE EXCEPTION 'business context mismatch' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.invoice_counters (business_id, year, last_number)
  VALUES (p_business_id, p_year::int, 0)
  ON CONFLICT (business_id, year) DO NOTHING;
  SELECT last_number INTO v_n FROM public.invoice_counters
  WHERE business_id = p_business_id AND year = p_year::int FOR UPDATE;
  v_n := v_n + 1;
  UPDATE public.invoice_counters SET last_number = v_n
  WHERE business_id = p_business_id AND year = p_year::int;
  RETURN v_n;
END;
$fn$;

CREATE OR REPLACE FUNCTION app_private.enforce_rate_limit(
  p_ip text, p_action text, p_max bigint, p_window_seconds bigint
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  v_attempts integer;
BEGIN
  PERFORM app_private.assert_auth_login();
  IF p_max < 1 OR p_window_seconds < 1 THEN
    RAISE EXCEPTION 'rate_limited' USING ERRCODE = 'P0001';
  END IF;
  DELETE FROM app_private.auth_rate_limits
  WHERE window_start <= pg_catalog.now() - make_interval(secs => p_window_seconds::int);
  INSERT INTO app_private.auth_rate_limits AS existing (ip, action, window_start, attempts)
  VALUES (left(COALESCE(p_ip, ''), 80), p_action, pg_catalog.now(), 1)
  ON CONFLICT (ip, action) DO UPDATE
  SET
    window_start = CASE
      WHEN existing.window_start <= pg_catalog.now() - make_interval(secs => p_window_seconds::int) THEN pg_catalog.now()
      ELSE existing.window_start
    END,
    attempts = CASE
      WHEN existing.window_start <= pg_catalog.now() - make_interval(secs => p_window_seconds::int) THEN 1
      ELSE existing.attempts + 1
    END
  RETURNING attempts INTO v_attempts;
  IF v_attempts > p_max THEN
    RAISE EXCEPTION 'rate_limited' USING ERRCODE = 'P0001';
  END IF;
END;
$fn$;

CREATE OR REPLACE FUNCTION app_private.credential_for_session(p_token_hash text)
RETURNS TABLE (user_id uuid, password_hash text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
BEGIN
  PERFORM app_private.assert_auth_login();
  RETURN QUERY
  SELECT s.user_id, c.password_hash
  FROM public.sessions s
  JOIN public.user_credentials c ON c.user_id = s.user_id
  JOIN public.users u ON u.id = s.user_id
  WHERE s.token_hash = p_token_hash AND s.expires_at > pg_catalog.now() AND u.deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
END;
$fn$;

CREATE OR REPLACE FUNCTION app_private.replace_password(p_token_hash text, p_new_hash text, p_ip text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  v_user uuid;
BEGIN
  PERFORM app_private.assert_auth_login();
  SELECT s.user_id INTO v_user FROM public.sessions s
  WHERE s.token_hash = p_token_hash AND s.expires_at > pg_catalog.now();
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  UPDATE public.user_credentials
  SET password_hash = p_new_hash, failed_login_count = 0, locked_until = NULL
  WHERE user_id = v_user;
  DELETE FROM public.sessions WHERE user_id = v_user;
  INSERT INTO public.audit_logs (business_id, user_id, action, entity_type, entity_id, after_json, ip)
  SELECT m.business_id, v_user, 'PASSWORD_CHANGED', 'user', v_user,
         jsonb_build_object('via', 'change_password'), NULLIF(p_ip, '')
  FROM public.memberships m
  WHERE m.user_id = v_user AND m.active = true AND m.deleted_at IS NULL;
END;
$fn$;

CREATE OR REPLACE FUNCTION app_private.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
BEGIN
  NEW.updated_at = pg_catalog.now();
  RETURN NEW;
END;
$fn$;

CREATE OR REPLACE FUNCTION app_private.reject_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
BEGIN
  RAISE EXCEPTION 'append-only table % cannot be updated or deleted', TG_TABLE_NAME
    USING ERRCODE = '55000';
END;
$fn$;

CREATE OR REPLACE FUNCTION app_private.prevent_phone_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
BEGIN
  IF NEW.phone IS DISTINCT FROM OLD.phone THEN
    RAISE EXCEPTION 'phone cannot be changed' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$fn$;

-- Catch any security-definer function this file did not replace.
DO $body$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT n.nspname AS schema_name, p.proname AS function_name,
           pg_get_function_identity_arguments(p.oid) AS args
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE p.prosecdef AND n.nspname IN ('public', 'app_private')
  LOOP
    EXECUTE format(
      'ALTER FUNCTION %I.%I(%s) SET search_path = pg_catalog, public, pg_temp',
      r.schema_name, r.function_name, r.args
    );
  END LOOP;
END
$body$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private FROM app_user;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private FROM ai_reader;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private FROM app_auth;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private FROM app_migrator;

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
GRANT EXECUTE ON FUNCTION app_private.enforce_rate_limit(text, text, bigint, bigint) TO app_auth;
GRANT EXECUTE ON FUNCTION app_private.credential_for_session(text) TO app_auth;
GRANT EXECUTE ON FUNCTION app_private.replace_password(text, text, text) TO app_auth;

RESET ROLE;
