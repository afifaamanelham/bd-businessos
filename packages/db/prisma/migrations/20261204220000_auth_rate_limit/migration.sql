-- One Postgres counter per IP and action. It survives an API restart.

SET ROLE app_owner;

CREATE TABLE app_private.auth_rate_limits (
  ip text NOT NULL,
  action text NOT NULL,
  window_start timestamptz NOT NULL,
  attempts integer NOT NULL,
  PRIMARY KEY (ip, action),
  CONSTRAINT auth_rate_limits_attempts_positive CHECK (attempts > 0)
);

CREATE FUNCTION app_private.enforce_rate_limit(
  p_ip text, p_action text, p_max bigint, p_window_seconds bigint
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_attempts integer;
BEGIN
  PERFORM app_private.assert_auth_login();
  IF p_max < 1 OR p_window_seconds < 1 THEN
    RAISE EXCEPTION 'rate_limited' USING ERRCODE = 'P0001';
  END IF;
  DELETE FROM app_private.auth_rate_limits
  WHERE window_start <= now() - make_interval(secs => p_window_seconds::int);
  INSERT INTO app_private.auth_rate_limits AS existing (ip, action, window_start, attempts)
  VALUES (left(COALESCE(p_ip, ''), 80), p_action, now(), 1)
  ON CONFLICT (ip, action) DO UPDATE
  SET
    window_start = CASE
      WHEN existing.window_start <= now() - make_interval(secs => p_window_seconds::int) THEN now()
      ELSE existing.window_start
    END,
    attempts = CASE
      WHEN existing.window_start <= now() - make_interval(secs => p_window_seconds::int) THEN 1
      ELSE existing.attempts + 1
    END
  RETURNING attempts INTO v_attempts;
  IF v_attempts > p_max THEN
    RAISE EXCEPTION 'rate_limited' USING ERRCODE = 'P0001';
  END IF;
END;
$fn$;

REVOKE ALL ON FUNCTION app_private.enforce_rate_limit(text, text, bigint, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.enforce_rate_limit(text, text, bigint, bigint) TO app_auth;
REVOKE ALL ON TABLE app_private.auth_rate_limits FROM PUBLIC, app_user, ai_reader, app_auth, app_migrator;
