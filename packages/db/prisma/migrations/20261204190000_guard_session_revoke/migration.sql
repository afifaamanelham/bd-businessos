-- A connection as app_user must not be able to end someone else's session
-- just by calling these functions. The caller has to be that person, or an
-- owner of the shop the function is asked to close.

CREATE OR REPLACE FUNCTION app_private.delete_user_sessions(p_user_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_removed integer;
BEGIN
  -- Login deletes this person's own older sessions. Nobody else's.
  IF NULLIF(current_setting('app.current_user_id', true), '')::uuid IS DISTINCT FROM p_user_id THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  DELETE FROM sessions WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_removed = ROW_COUNT;
  RETURN v_removed;
END;
$fn$;

CREATE OR REPLACE FUNCTION app_private.revoke_shop_access(p_user_id uuid, p_business_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_actor uuid := NULLIF(current_setting('app.current_user_id', true), '')::uuid;
  v_role member_role;
  v_removed integer;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT role INTO v_role
  FROM memberships
  WHERE user_id = v_actor
    AND business_id = p_business_id
    AND active = true
    AND deleted_at IS NULL;

  -- Only the owner of this shop can turn off access here.
  IF v_role IS DISTINCT FROM 'OWNER' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  -- The person must actually belong to this shop. A deleted membership does not count.
  IF NOT EXISTS (
    SELECT 1
    FROM memberships
    WHERE user_id = p_user_id
      AND business_id = p_business_id
      AND deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  DELETE FROM sessions
  WHERE user_id = p_user_id
    AND (business_id = p_business_id OR business_id IS NULL);
  GET DIAGNOSTICS v_removed = ROW_COUNT;

  IF NOT EXISTS (
    SELECT 1
    FROM memberships
    WHERE user_id = p_user_id
      AND active = true
      AND deleted_at IS NULL
  ) THEN
    DELETE FROM sessions WHERE user_id = p_user_id;
  END IF;

  RETURN v_removed;
END;
$fn$;
