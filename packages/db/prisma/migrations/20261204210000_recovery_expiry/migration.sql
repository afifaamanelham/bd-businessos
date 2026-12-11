-- Recovery codes expire 90 days after they are created.
-- The number lives here. Callers cannot pass a different deadline.

SET ROLE app_owner;

ALTER TABLE recovery_codes ADD COLUMN expires_at timestamptz;
UPDATE recovery_codes SET expires_at = created_at + interval '90 days' WHERE expires_at IS NULL;
ALTER TABLE recovery_codes ALTER COLUMN expires_at SET NOT NULL;

CREATE OR REPLACE FUNCTION app_private.register_owner(
  p_phone text, p_email text, p_name text, p_password_hash text,
  p_business_name text, p_locale text, p_recovery_hashes jsonb
)
RETURNS TABLE (user_id uuid, business_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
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
  INSERT INTO recovery_codes (user_id, code_hash, expires_at)
  SELECT v_user_id, value, now() + interval '90 days'
  FROM jsonb_array_elements_text(COALESCE(p_recovery_hashes, '[]'::jsonb)) AS value;
  user_id := v_user_id;
  business_id := v_business_id;
  RETURN NEXT;
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'registration_failed' USING ERRCODE = 'P0001';
END;
$fn$;

CREATE OR REPLACE FUNCTION app_private.consume_recovery_code(
  p_phone text, p_code_hash text, p_new_password_hash text, p_ip text
)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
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
  WHERE user_id = v_user AND used_at IS NULL AND code_hash = p_code_hash AND expires_at > now()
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
