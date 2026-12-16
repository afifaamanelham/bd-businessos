-- Public demo visitors each get their own short session.
--
-- app_private.start_session used to delete every session for that person
-- before inserting the new one. app_auth cannot insert into sessions itself
-- (those privileges are revoked, and create_session was dropped), so this
-- function is the only way to keep two demo visitors signed in at once.
--
-- The six phones are the fictional seeded shops. A real shop login still
-- deletes that person's other sessions and still lasts 12 hours.
-- Demo sessions last 2 hours, matching DEMO_SESSION_TTL_HOURS in the API.
-- Failed demo logins do not lock the shared account.
-- Recovery, reset, and password change refuse those phones, because each of
-- those paths would replace the shared password and delete every session.
--
-- No table or column changes. Apply with the migrator role. Do not run this
-- from the API service, and do not point it at a database you were told to leave alone.

SET ROLE app_owner;

CREATE OR REPLACE FUNCTION app_private.is_demo_phone(p_phone text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
  SELECT p_phone IN (
    '+8801700000001',
    '+8801700000002',
    '+8801700000003',
    '+8801800000001',
    '+8801800000002',
    '+8801900000001'
  )
$fn$;

CREATE OR REPLACE FUNCTION app_private.is_demo_user(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
  SELECT EXISTS (
    SELECT 1
    FROM public.users AS u
    WHERE u.id = p_user_id
      AND app_private.is_demo_phone(u.phone)
  )
$fn$;

REVOKE ALL ON FUNCTION app_private.is_demo_phone(text) FROM PUBLIC, app_user, ai_reader, app_auth, app_migrator;
REVOKE ALL ON FUNCTION app_private.is_demo_user(uuid) FROM PUBLIC, app_user, ai_reader, app_auth, app_migrator;

CREATE OR REPLACE FUNCTION app_private.record_login_failure(p_user_id uuid, p_max bigint, p_lock_minutes bigint)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
BEGIN
  PERFORM app_private.assert_auth_login();
  -- One visitor's wrong password must not lock the shared demo account.
  IF app_private.is_demo_user(p_user_id) THEN
    UPDATE public.user_credentials
    SET failed_login_count = 0, locked_until = NULL
    WHERE user_id = p_user_id;
    RETURN 1;
  END IF;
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
  v_demo boolean;
BEGIN
  PERFORM app_private.assert_auth_login();
  v_demo := app_private.is_demo_phone(p_phone);
  SELECT u.id, (c.locked_until IS NOT NULL AND c.locked_until > pg_catalog.now())
    INTO v_user, v_locked
  FROM public.users u
  JOIN public.user_credentials c ON c.user_id = u.id
  WHERE u.phone = p_phone AND u.deleted_at IS NULL;
  IF v_user IS NULL OR (v_locked IS TRUE AND NOT v_demo) THEN
    RAISE EXCEPTION 'login_failed' USING ERRCODE = 'P0001';
  END IF;
  IF v_demo THEN
    DELETE FROM public.sessions AS s
    WHERE s.user_id = v_user AND s.expires_at <= pg_catalog.now();
  ELSE
    DELETE FROM public.sessions AS s WHERE s.user_id = v_user;
  END IF;
  SELECT m.business_id INTO v_business
  FROM public.memberships m
  JOIN public.businesses b ON b.id = m.business_id
  WHERE m.user_id = v_user AND m.active = true AND m.deleted_at IS NULL AND b.deleted_at IS NULL
  ORDER BY b.name
  LIMIT 1;
  IF v_business IS NULL THEN
    RETURN;
  END IF;
  IF v_demo THEN
    v_expires := pg_catalog.now() + interval '2 hours';
  ELSE
    v_expires := pg_catalog.now() + interval '12 hours';
  END IF;
  INSERT INTO public.sessions (user_id, business_id, token_hash, csrf_token, expires_at, ip, user_agent)
  VALUES (v_user, v_business, p_token_hash, p_csrf, v_expires, NULLIF(p_ip, ''), NULLIF(p_user_agent, ''));
  user_id := v_user;
  business_id := v_business;
  expires_at := v_expires;
  RETURN NEXT;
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
  IF app_private.is_demo_phone(p_phone) THEN
    RAISE EXCEPTION 'demo_readonly' USING ERRCODE = 'P0001';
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
  IF app_private.is_demo_user(v_user) THEN
    RAISE EXCEPTION 'demo_readonly' USING ERRCODE = 'P0001';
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
  IF app_private.is_demo_user(v_user) THEN
    RAISE EXCEPTION 'demo_readonly' USING ERRCODE = 'P0001';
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

RESET ROLE;
