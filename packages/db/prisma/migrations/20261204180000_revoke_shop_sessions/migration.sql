-- Turning a person off in one shop ends sessions that were using that shop.
-- A session open on a different shop is left alone.
-- If they have no active shop left, every session is deleted.

CREATE FUNCTION app_private.revoke_shop_access(p_user_id uuid, p_business_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_removed integer;
BEGIN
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

REVOKE ALL ON FUNCTION app_private.revoke_shop_access(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.revoke_shop_access(uuid, uuid) TO app_user;
