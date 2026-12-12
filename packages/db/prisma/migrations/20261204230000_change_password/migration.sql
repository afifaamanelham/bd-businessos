-- Signed-in password change. The user comes from the session hash.
-- Every session for that person is deleted, including the current one.

SET ROLE app_owner;

CREATE FUNCTION app_private.credential_for_session(p_token_hash text)
RETURNS TABLE (user_id uuid, password_hash text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $fn$
BEGIN
  PERFORM app_private.assert_auth_login();
  RETURN QUERY
  SELECT s.user_id, c.password_hash
  FROM sessions s
  JOIN user_credentials c ON c.user_id = s.user_id
  JOIN users u ON u.id = s.user_id
  WHERE s.token_hash = p_token_hash AND s.expires_at > now() AND u.deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
END;
$fn$;

CREATE FUNCTION app_private.replace_password(p_token_hash text, p_new_hash text, p_ip text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_user uuid;
BEGIN
  PERFORM app_private.assert_auth_login();
  SELECT s.user_id INTO v_user FROM sessions s
  WHERE s.token_hash = p_token_hash AND s.expires_at > now();
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  UPDATE user_credentials
  SET password_hash = p_new_hash, failed_login_count = 0, locked_until = NULL
  WHERE user_credentials.user_id = v_user;
  DELETE FROM sessions WHERE sessions.user_id = v_user;
  INSERT INTO audit_logs (business_id, user_id, action, entity_type, entity_id, after_json, ip)
  SELECT m.business_id, v_user, 'PASSWORD_CHANGED', 'user', v_user,
         jsonb_build_object('via', 'change_password'), NULLIF(p_ip, '')
  FROM memberships m
  WHERE m.user_id = v_user AND m.active = true AND m.deleted_at IS NULL;
END;
$fn$;

REVOKE ALL ON FUNCTION app_private.credential_for_session(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.replace_password(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.credential_for_session(text) TO app_auth;
GRANT EXECUTE ON FUNCTION app_private.replace_password(text, text, text) TO app_auth;
