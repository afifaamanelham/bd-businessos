-- BD BusinessOS initial schema.
--
-- Run this as app_migrator (the table owner), never as app_user.
--
-- Roles
--   app_migrator  owns tables and the security-definer functions below.
--                 BYPASSRLS is on so those functions can look up a phone number
--                 before any shop is selected. The API must not use this role.
--   app_user      the API. NOSUPERUSER, NOBYPASSRLS, not the table owner.
--                 A missing app.current_business_id means zero rows.
--   ai_reader     SELECT only, NOBYPASSRLS. The app does not connect as this role.
--
-- Pre-auth choice
--   Login, registration, sessions, recovery codes, and password-reset redemption
--   go through functions in app_private. Passwords live in user_credentials,
--   which app_user cannot read. See SECURITY.md.

CREATE SCHEMA IF NOT EXISTS app_private;

CREATE TYPE member_role AS ENUM ('OWNER', 'MANAGER', 'STAFF', 'ACCOUNTANT');
CREATE TYPE stock_movement_type AS ENUM ('OPENING', 'PURCHASE_IN', 'SALE_OUT', 'RETURN_IN', 'ADJUSTMENT');
CREATE TYPE payment_method AS ENUM ('CASH', 'BKASH', 'NAGAD', 'CARD');
CREATE TYPE ledger_entry_type AS ENUM ('SALE_DUE', 'PAYMENT', 'RETURN_REVERSAL');

CREATE TABLE businesses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  address text,
  phone text,
  city text,
  block_negative_stock boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT businesses_name_not_blank CHECK (length(btrim(name)) > 0)
);

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone text NOT NULL,
  email text,
  name text NOT NULL,
  preferred_locale text NOT NULL DEFAULT 'bn',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT users_phone_format CHECK (phone ~ '^\+8801[3-9][0-9]{8}$'),
  CONSTRAINT users_locale_check CHECK (preferred_locale IN ('bn', 'en')),
  CONSTRAINT users_name_not_blank CHECK (length(btrim(name)) > 0)
);

CREATE UNIQUE INDEX users_phone_active_key ON users (phone) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX users_email_active_key ON users (email) WHERE email IS NOT NULL AND deleted_at IS NULL;

-- Passwords, lockouts. No privileges for app_user. Functions in app_private only.
CREATE TABLE user_credentials (
  user_id uuid PRIMARY KEY REFERENCES users (id) ON DELETE RESTRICT,
  password_hash text NOT NULL,
  failed_login_count integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  CONSTRAINT user_credentials_failed_nonnegative CHECK (failed_login_count >= 0)
);

CREATE TABLE recovery_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  code_hash text NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT recovery_codes_user_hash_key UNIQUE (user_id, code_hash)
);

CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  business_id uuid REFERENCES businesses (id) ON DELETE RESTRICT,
  token_hash text NOT NULL UNIQUE,
  csrf_token text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  ip text,
  user_agent text
);

CREATE INDEX sessions_user_idx ON sessions (user_id);

CREATE TABLE memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses (id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  role member_role NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT memberships_user_business_key UNIQUE (user_id, business_id),
  CONSTRAINT memberships_id_business_key UNIQUE (id, business_id)
);

CREATE INDEX memberships_business_idx ON memberships (business_id);

CREATE TABLE categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses (id) ON DELETE RESTRICT,
  name text NOT NULL,
  name_bn text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT categories_id_business_key UNIQUE (id, business_id),
  CONSTRAINT categories_name_not_blank CHECK (length(btrim(name)) > 0)
);

CREATE UNIQUE INDEX categories_name_active_key ON categories (business_id, name) WHERE deleted_at IS NULL;

CREATE TABLE products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses (id) ON DELETE RESTRICT,
  category_id uuid,
  name text NOT NULL,
  name_bn text,
  brand text,
  description text,
  base_price_poisha integer NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT products_id_business_key UNIQUE (id, business_id),
  CONSTRAINT products_price_nonnegative CHECK (base_price_poisha >= 0),
  CONSTRAINT products_name_not_blank CHECK (length(btrim(name)) > 0),
  CONSTRAINT products_category_business_fk
    FOREIGN KEY (category_id, business_id) REFERENCES categories (id, business_id) ON DELETE RESTRICT
);

CREATE INDEX products_business_idx ON products (business_id);

CREATE TABLE product_variants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses (id) ON DELETE RESTRICT,
  product_id uuid NOT NULL,
  size text NOT NULL,
  colour text NOT NULL,
  sku text NOT NULL,
  barcode text,
  selling_price_poisha integer NOT NULL,
  cost_price_poisha integer NOT NULL,
  reorder_level integer NOT NULL DEFAULT 0,
  quantity_on_hand integer NOT NULL DEFAULT 0,
  average_cost_poisha integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT product_variants_id_business_key UNIQUE (id, business_id),
  CONSTRAINT product_variants_product_fk
    FOREIGN KEY (product_id, business_id) REFERENCES products (id, business_id) ON DELETE RESTRICT,
  CONSTRAINT product_variants_money_nonnegative CHECK (
    selling_price_poisha >= 0
    AND cost_price_poisha >= 0
    AND average_cost_poisha >= 0
    AND reorder_level >= 0
  )
);

CREATE INDEX product_variants_product_idx ON product_variants (product_id);
CREATE UNIQUE INDEX product_variants_sku_active_key
  ON product_variants (business_id, sku) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX product_variants_barcode_active_key
  ON product_variants (business_id, barcode) WHERE barcode IS NOT NULL AND deleted_at IS NULL;
CREATE UNIQUE INDEX product_variants_size_colour_active_key
  ON product_variants (business_id, product_id, size, colour) WHERE deleted_at IS NULL;

CREATE TABLE customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses (id) ON DELETE RESTRICT,
  name text NOT NULL,
  phone text,
  address text,
  notes text,
  balance_poisha integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT customers_id_business_key UNIQUE (id, business_id),
  CONSTRAINT customers_balance_nonnegative CHECK (balance_poisha >= 0),
  CONSTRAINT customers_name_not_blank CHECK (length(btrim(name)) > 0)
);

CREATE INDEX customers_business_idx ON customers (business_id);

CREATE TABLE sales (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses (id) ON DELETE RESTRICT,
  invoice_number text NOT NULL,
  customer_id uuid,
  subtotal_poisha integer NOT NULL,
  discount_poisha integer NOT NULL,
  total_poisha integer NOT NULL,
  paid_poisha integer NOT NULL,
  due_poisha integer NOT NULL,
  change_poisha integer NOT NULL,
  gross_profit_poisha integer NOT NULL,
  idempotency_key uuid NOT NULL,
  shop_name text NOT NULL,
  shop_address text,
  shop_phone text,
  shop_city text,
  note text,
  created_by_id uuid REFERENCES users (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sales_id_business_key UNIQUE (id, business_id),
  CONSTRAINT sales_invoice_key UNIQUE (business_id, invoice_number),
  CONSTRAINT sales_idempotency_key UNIQUE (business_id, idempotency_key),
  CONSTRAINT sales_customer_fk
    FOREIGN KEY (customer_id, business_id) REFERENCES customers (id, business_id) ON DELETE RESTRICT,
  CONSTRAINT sales_money_check CHECK (
    subtotal_poisha >= 0
    AND discount_poisha >= 0
    AND total_poisha >= 0
    AND paid_poisha >= 0
    AND due_poisha >= 0
    AND change_poisha >= 0
    AND paid_poisha + due_poisha = total_poisha + change_poisha
  )
);

CREATE INDEX sales_business_created_idx ON sales (business_id, created_at);
CREATE INDEX sales_customer_idx ON sales (customer_id);

CREATE TABLE sale_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses (id) ON DELETE RESTRICT,
  sale_id uuid NOT NULL,
  variant_id uuid NOT NULL,
  product_name text NOT NULL,
  product_name_bn text,
  size text NOT NULL,
  colour text NOT NULL,
  sku text NOT NULL,
  quantity integer NOT NULL,
  unit_price_poisha integer NOT NULL,
  unit_cost_poisha integer NOT NULL,
  discount_poisha integer NOT NULL,
  order_discount_share_poisha integer NOT NULL,
  line_total_poisha integer NOT NULL,
  CONSTRAINT sale_items_id_business_key UNIQUE (id, business_id),
  CONSTRAINT sale_items_sale_fk
    FOREIGN KEY (sale_id, business_id) REFERENCES sales (id, business_id) ON DELETE RESTRICT,
  CONSTRAINT sale_items_variant_fk
    FOREIGN KEY (variant_id, business_id) REFERENCES product_variants (id, business_id) ON DELETE RESTRICT,
  CONSTRAINT sale_items_quantity_check CHECK (quantity > 0),
  CONSTRAINT sale_items_money_check CHECK (
    unit_price_poisha >= 0
    AND unit_cost_poisha >= 0
    AND discount_poisha >= 0
    AND order_discount_share_poisha >= 0
    AND line_total_poisha >= 0
  )
);

CREATE INDEX sale_items_sale_idx ON sale_items (sale_id);

CREATE TABLE sale_returns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses (id) ON DELETE RESTRICT,
  sale_id uuid NOT NULL,
  total_poisha integer NOT NULL,
  gross_profit_poisha integer NOT NULL,
  note text,
  created_by_id uuid REFERENCES users (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sale_returns_id_business_key UNIQUE (id, business_id),
  CONSTRAINT sale_returns_sale_fk
    FOREIGN KEY (sale_id, business_id) REFERENCES sales (id, business_id) ON DELETE RESTRICT,
  CONSTRAINT sale_returns_total_check CHECK (total_poisha >= 0)
);

CREATE INDEX sale_returns_sale_idx ON sale_returns (sale_id);

CREATE TABLE sale_return_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses (id) ON DELETE RESTRICT,
  return_id uuid NOT NULL,
  sale_item_id uuid NOT NULL,
  variant_id uuid NOT NULL,
  quantity integer NOT NULL,
  unit_price_poisha integer NOT NULL,
  unit_cost_poisha integer NOT NULL,
  line_total_poisha integer NOT NULL,
  CONSTRAINT sale_return_items_return_fk
    FOREIGN KEY (return_id, business_id) REFERENCES sale_returns (id, business_id) ON DELETE RESTRICT,
  CONSTRAINT sale_return_items_sale_item_fk
    FOREIGN KEY (sale_item_id, business_id) REFERENCES sale_items (id, business_id) ON DELETE RESTRICT,
  CONSTRAINT sale_return_items_variant_fk
    FOREIGN KEY (variant_id, business_id) REFERENCES product_variants (id, business_id) ON DELETE RESTRICT,
  CONSTRAINT sale_return_items_quantity_check CHECK (quantity > 0)
);

CREATE INDEX sale_return_items_return_idx ON sale_return_items (return_id);

CREATE TABLE payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses (id) ON DELETE RESTRICT,
  sale_id uuid,
  customer_id uuid,
  return_id uuid,
  method payment_method NOT NULL,
  amount_poisha integer NOT NULL,
  note text,
  created_by_id uuid REFERENCES users (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payments_id_business_key UNIQUE (id, business_id),
  CONSTRAINT payments_amount_nonzero CHECK (amount_poisha <> 0),
  CONSTRAINT payments_sale_fk
    FOREIGN KEY (sale_id, business_id) REFERENCES sales (id, business_id) ON DELETE RESTRICT,
  CONSTRAINT payments_customer_fk
    FOREIGN KEY (customer_id, business_id) REFERENCES customers (id, business_id) ON DELETE RESTRICT,
  CONSTRAINT payments_return_fk
    FOREIGN KEY (return_id, business_id) REFERENCES sale_returns (id, business_id) ON DELETE RESTRICT
);

CREATE INDEX payments_business_created_idx ON payments (business_id, created_at);
CREATE INDEX payments_customer_idx ON payments (customer_id);

CREATE TABLE stock_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses (id) ON DELETE RESTRICT,
  variant_id uuid NOT NULL,
  type stock_movement_type NOT NULL,
  quantity integer NOT NULL,
  unit_cost_poisha integer,
  reason text,
  sale_id uuid,
  return_id uuid,
  created_by_id uuid REFERENCES users (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stock_movements_variant_fk
    FOREIGN KEY (variant_id, business_id) REFERENCES product_variants (id, business_id) ON DELETE RESTRICT,
  CONSTRAINT stock_movements_sale_fk
    FOREIGN KEY (sale_id, business_id) REFERENCES sales (id, business_id) ON DELETE RESTRICT,
  CONSTRAINT stock_movements_return_fk
    FOREIGN KEY (return_id, business_id) REFERENCES sale_returns (id, business_id) ON DELETE RESTRICT,
  CONSTRAINT stock_movements_sign CHECK (
    (type = 'SALE_OUT' AND quantity < 0)
    OR (type IN ('OPENING', 'PURCHASE_IN', 'RETURN_IN') AND quantity > 0)
    OR (type = 'ADJUSTMENT' AND quantity <> 0)
  )
);

CREATE INDEX stock_movements_variant_idx ON stock_movements (business_id, variant_id, created_at);

CREATE TABLE customer_ledger_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses (id) ON DELETE RESTRICT,
  customer_id uuid NOT NULL,
  entry_type ledger_entry_type NOT NULL,
  amount_poisha integer NOT NULL,
  sale_id uuid,
  payment_id uuid,
  return_id uuid,
  note text,
  created_by_id uuid REFERENCES users (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT customer_ledger_customer_fk
    FOREIGN KEY (customer_id, business_id) REFERENCES customers (id, business_id) ON DELETE RESTRICT,
  CONSTRAINT customer_ledger_sale_fk
    FOREIGN KEY (sale_id, business_id) REFERENCES sales (id, business_id) ON DELETE RESTRICT,
  CONSTRAINT customer_ledger_payment_fk
    FOREIGN KEY (payment_id, business_id) REFERENCES payments (id, business_id) ON DELETE RESTRICT,
  CONSTRAINT customer_ledger_return_fk
    FOREIGN KEY (return_id, business_id) REFERENCES sale_returns (id, business_id) ON DELETE RESTRICT,
  CONSTRAINT customer_ledger_sign CHECK (
    (entry_type = 'SALE_DUE' AND amount_poisha > 0)
    OR (entry_type IN ('PAYMENT', 'RETURN_REVERSAL') AND amount_poisha < 0)
  )
);

CREATE INDEX customer_ledger_customer_idx
  ON customer_ledger_entries (business_id, customer_id, created_at);

CREATE TABLE invoice_counters (
  business_id uuid NOT NULL REFERENCES businesses (id) ON DELETE RESTRICT,
  year integer NOT NULL,
  last_number integer NOT NULL DEFAULT 0,
  PRIMARY KEY (business_id, year),
  CONSTRAINT invoice_counters_nonnegative CHECK (last_number >= 0 AND year >= 2000)
);

CREATE TABLE audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses (id) ON DELETE RESTRICT,
  user_id uuid REFERENCES users (id) ON DELETE RESTRICT,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid,
  before_json jsonb,
  after_json jsonb,
  ip text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX audit_logs_business_created_idx ON audit_logs (business_id, created_at);

CREATE TABLE password_reset_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses (id) ON DELETE RESTRICT,
  user_id uuid NOT NULL,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_by_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT password_reset_member_fk
    FOREIGN KEY (user_id, business_id) REFERENCES memberships (user_id, business_id) ON DELETE RESTRICT
);

CREATE INDEX password_reset_business_idx ON password_reset_tokens (business_id);

-- Helpers used by policies. SECURITY DEFINER so they can read memberships
-- without the policy calling itself (that would recurse forever).

CREATE FUNCTION app_private.actor_role(p_business uuid)
RETURNS member_role
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
  SELECT role
  FROM memberships
  WHERE user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
    AND business_id = p_business
    AND active = true
    AND deleted_at IS NULL
$fn$;

CREATE FUNCTION app_private.actor_is_owner(p_business uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
  SELECT EXISTS (
    SELECT 1
    FROM memberships
    WHERE user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
      AND business_id = p_business
      AND role = 'OWNER'
      AND active = true
      AND deleted_at IS NULL
  )
$fn$;

CREATE FUNCTION app_private.lookup_user_by_phone(p_phone text)
RETURNS TABLE (
  user_id uuid,
  password_hash text,
  name text,
  preferred_locale text,
  failed_login_count integer,
  locked_until timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
  SELECT u.id, c.password_hash, u.name, u.preferred_locale, c.failed_login_count, c.locked_until
  FROM users u
  JOIN user_credentials c ON c.user_id = u.id
  WHERE u.phone = p_phone
    AND u.deleted_at IS NULL
$fn$;

CREATE FUNCTION app_private.register_owner(
  p_phone text,
  p_email text,
  p_name text,
  p_password_hash text,
  p_business_name text,
  p_locale text,
  p_recovery_hashes jsonb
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
  INSERT INTO users (id, phone, email, name, preferred_locale)
  VALUES (
    v_user_id,
    p_phone,
    NULLIF(p_email, ''),
    p_name,
    COALESCE(NULLIF(p_locale, ''), 'bn')
  );

  INSERT INTO user_credentials (user_id, password_hash)
  VALUES (v_user_id, p_password_hash);

  INSERT INTO businesses (id, name)
  VALUES (v_business_id, p_business_name);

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

-- Prisma sends JavaScript numbers as bigint, so these parameters are bigint.
CREATE FUNCTION app_private.record_login_failure(
  p_user_id uuid,
  p_max bigint,
  p_lock_minutes bigint
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
BEGIN
  UPDATE user_credentials
  SET
    failed_login_count = failed_login_count + 1,
    locked_until = CASE
      WHEN locked_until IS NOT NULL AND locked_until > now() THEN locked_until
      WHEN failed_login_count + 1 >= p_max THEN now() + make_interval(mins => p_lock_minutes::int)
      ELSE NULL
    END
  WHERE user_id = p_user_id;
  RETURN 1;
END;
$fn$;

CREATE FUNCTION app_private.clear_login_failure(p_user_id uuid)
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
  UPDATE user_credentials
  SET failed_login_count = 0, locked_until = NULL
  WHERE user_id = p_user_id;
  SELECT 1
$fn$;

CREATE FUNCTION app_private.create_session(
  p_user_id uuid,
  p_business_id uuid,
  p_token_hash text,
  p_csrf text,
  p_expires timestamptz,
  p_ip text,
  p_user_agent text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_id uuid;
BEGIN
  INSERT INTO sessions (user_id, business_id, token_hash, csrf_token, expires_at, ip, user_agent)
  VALUES (
    p_user_id,
    p_business_id,
    p_token_hash,
    p_csrf,
    p_expires,
    NULLIF(p_ip, ''),
    NULLIF(p_user_agent, '')
  )
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$fn$;

CREATE FUNCTION app_private.get_session(p_token_hash text)
RETURNS TABLE (
  session_id uuid,
  user_id uuid,
  business_id uuid,
  csrf_token text,
  expires_at timestamptz,
  name text,
  preferred_locale text,
  phone text,
  role member_role,
  membership_active boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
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
  FROM sessions s
  JOIN users u ON u.id = s.user_id
  LEFT JOIN memberships m
    ON m.user_id = s.user_id
   AND m.business_id = s.business_id
   AND m.deleted_at IS NULL
  WHERE s.token_hash = p_token_hash
    AND s.expires_at > now()
    AND u.deleted_at IS NULL
$fn$;

CREATE FUNCTION app_private.delete_session(p_token_hash text)
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
  WITH removed AS (
    DELETE FROM sessions WHERE token_hash = p_token_hash RETURNING 1
  )
  SELECT COALESCE((SELECT 1 FROM removed), 1)
$fn$;

CREATE FUNCTION app_private.set_session_business(
  p_token_hash text,
  p_business_id uuid,
  p_user_id uuid
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM memberships
    WHERE user_id = p_user_id
      AND business_id = p_business_id
      AND active = true
      AND deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'not_a_member' USING ERRCODE = 'P0001';
  END IF;

  UPDATE sessions
  SET business_id = p_business_id
  WHERE token_hash = p_token_hash
    AND user_id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_a_member' USING ERRCODE = 'P0001';
  END IF;
  RETURN 1;
END;
$fn$;

CREATE FUNCTION app_private.list_my_businesses(p_user_id uuid)
RETURNS TABLE (
  business_id uuid,
  business_name text,
  role member_role,
  city text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
BEGIN
  IF NULLIF(current_setting('app.current_user_id', true), '')::uuid IS DISTINCT FROM p_user_id THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT b.id, b.name, m.role, b.city
  FROM memberships m
  JOIN businesses b ON b.id = m.business_id
  WHERE m.user_id = p_user_id
    AND m.deleted_at IS NULL
    AND m.active = true
    AND b.deleted_at IS NULL
  ORDER BY b.name;
END;
$fn$;

-- Creates a person only when the caller is the owner of the current shop.
-- If the phone already exists, the password is left alone (no account takeover).
CREATE FUNCTION app_private.create_user_for_owner(
  p_phone text,
  p_email text,
  p_name text,
  p_password_hash text
)
RETURNS TABLE (user_id uuid, created boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_business uuid := NULLIF(current_setting('app.current_business_id', true), '')::uuid;
  v_existing uuid;
  v_new uuid;
BEGIN
  IF v_business IS NULL OR NOT app_private.actor_is_owner(v_business) THEN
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

CREATE FUNCTION app_private.revoke_member_sessions(
  p_actor uuid,
  p_target uuid,
  p_business uuid
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_actor_role member_role;
  v_target_role member_role;
BEGIN
  IF NULLIF(current_setting('app.current_user_id', true), '')::uuid IS DISTINCT FROM p_actor THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT role INTO v_actor_role
  FROM memberships
  WHERE user_id = p_actor AND business_id = p_business AND active = true AND deleted_at IS NULL;

  SELECT role INTO v_target_role
  FROM memberships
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

CREATE FUNCTION app_private.consume_recovery_code(
  p_phone text,
  p_code_hash text,
  p_new_password_hash text,
  p_ip text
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
  SELECT id INTO v_user FROM users WHERE phone = p_phone AND deleted_at IS NULL;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'recovery_failed' USING ERRCODE = 'P0001';
  END IF;

  SELECT id INTO v_code
  FROM recovery_codes
  WHERE user_id = v_user AND used_at IS NULL AND code_hash = p_code_hash
  ORDER BY created_at
  LIMIT 1
  FOR UPDATE;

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

CREATE FUNCTION app_private.consume_password_reset(
  p_token_hash text,
  p_new_password_hash text,
  p_ip text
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
  SELECT t.user_id, t.business_id INTO v_user, v_business
  FROM password_reset_tokens t
  WHERE t.token_hash = p_token_hash
    AND t.used_at IS NULL
    AND t.expires_at > now()
  FOR UPDATE;

  IF v_user IS NULL THEN
    RAISE EXCEPTION 'reset_failed' USING ERRCODE = 'P0001';
  END IF;

  UPDATE password_reset_tokens
  SET used_at = now()
  WHERE password_reset_tokens.user_id = v_user
    AND used_at IS NULL;

  UPDATE user_credentials
  SET password_hash = p_new_password_hash, failed_login_count = 0, locked_until = NULL
  WHERE user_credentials.user_id = v_user;

  DELETE FROM sessions WHERE sessions.user_id = v_user;

  INSERT INTO audit_logs (business_id, user_id, action, entity_type, entity_id, after_json, ip)
  VALUES (
    v_business,
    v_user,
    'PASSWORD_RESET',
    'user',
    v_user,
    jsonb_build_object('via', 'reset_token'),
    NULLIF(p_ip, '')
  );

  user_id := v_user;
  business_id := v_business;
  RETURN NEXT;
END;
$fn$;

-- Gapless invoice numbers. The increment rolls back if the sale rolls back.
CREATE FUNCTION app_private.next_invoice_number(p_business_id uuid, p_year bigint)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_ctx uuid := NULLIF(current_setting('app.current_business_id', true), '')::uuid;
  v_n integer;
BEGIN
  IF v_ctx IS NULL OR v_ctx <> p_business_id THEN
    RAISE EXCEPTION 'business context mismatch' USING ERRCODE = '42501';
  END IF;

  INSERT INTO invoice_counters (business_id, year, last_number)
  VALUES (p_business_id, p_year::int, 0)
  ON CONFLICT (business_id, year) DO NOTHING;

  SELECT last_number INTO v_n
  FROM invoice_counters
  WHERE business_id = p_business_id AND year = p_year::int
  FOR UPDATE;

  v_n := v_n + 1;

  UPDATE invoice_counters
  SET last_number = v_n
  WHERE business_id = p_business_id AND year = p_year::int;

  RETURN v_n;
END;
$fn$;

CREATE FUNCTION app_private.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $fn$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$fn$;

CREATE FUNCTION app_private.reject_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $fn$
BEGIN
  RAISE EXCEPTION 'append-only table % cannot be updated or deleted', TG_TABLE_NAME
    USING ERRCODE = '55000';
END;
$fn$;

CREATE FUNCTION app_private.prevent_phone_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $fn$
BEGIN
  IF NEW.phone IS DISTINCT FROM OLD.phone THEN
    RAISE EXCEPTION 'phone cannot be changed' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$fn$;

CREATE TRIGGER businesses_set_updated_at BEFORE UPDATE ON businesses
  FOR EACH ROW EXECUTE FUNCTION app_private.set_updated_at();
CREATE TRIGGER users_set_updated_at BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION app_private.set_updated_at();
CREATE TRIGGER users_prevent_phone_change BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION app_private.prevent_phone_change();
CREATE TRIGGER memberships_set_updated_at BEFORE UPDATE ON memberships
  FOR EACH ROW EXECUTE FUNCTION app_private.set_updated_at();
CREATE TRIGGER categories_set_updated_at BEFORE UPDATE ON categories
  FOR EACH ROW EXECUTE FUNCTION app_private.set_updated_at();
CREATE TRIGGER products_set_updated_at BEFORE UPDATE ON products
  FOR EACH ROW EXECUTE FUNCTION app_private.set_updated_at();
CREATE TRIGGER product_variants_set_updated_at BEFORE UPDATE ON product_variants
  FOR EACH ROW EXECUTE FUNCTION app_private.set_updated_at();
CREATE TRIGGER customers_set_updated_at BEFORE UPDATE ON customers
  FOR EACH ROW EXECUTE FUNCTION app_private.set_updated_at();

CREATE TRIGGER stock_movements_append_only
  BEFORE UPDATE OR DELETE ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION app_private.reject_mutation();
CREATE TRIGGER customer_ledger_entries_append_only
  BEFORE UPDATE OR DELETE ON customer_ledger_entries
  FOR EACH ROW EXECUTE FUNCTION app_private.reject_mutation();
CREATE TRIGGER payments_append_only
  BEFORE UPDATE OR DELETE ON payments
  FOR EACH ROW EXECUTE FUNCTION app_private.reject_mutation();
CREATE TRIGGER audit_logs_append_only
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION app_private.reject_mutation();
CREATE TRIGGER sales_append_only
  BEFORE UPDATE OR DELETE ON sales
  FOR EACH ROW EXECUTE FUNCTION app_private.reject_mutation();
CREATE TRIGGER sale_items_append_only
  BEFORE UPDATE OR DELETE ON sale_items
  FOR EACH ROW EXECUTE FUNCTION app_private.reject_mutation();
CREATE TRIGGER sale_returns_append_only
  BEFORE UPDATE OR DELETE ON sale_returns
  FOR EACH ROW EXECUTE FUNCTION app_private.reject_mutation();
CREATE TRIGGER sale_return_items_append_only
  BEFORE UPDATE OR DELETE ON sale_return_items
  FOR EACH ROW EXECUTE FUNCTION app_private.reject_mutation();

-- Row level security.
-- The tenant rule is the same everywhere:
--   business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid
-- If the setting is missing, the comparison is unknown and the row is hidden.
-- Inserts fail the WITH CHECK for the same reason.

ALTER TABLE businesses ENABLE ROW LEVEL SECURITY;
ALTER TABLE businesses FORCE ROW LEVEL SECURITY;
CREATE POLICY businesses_select ON businesses
  FOR SELECT
  USING (id = NULLIF(current_setting('app.current_business_id', true), '')::uuid);
CREATE POLICY businesses_update ON businesses
  FOR UPDATE
  USING (
    id = NULLIF(current_setting('app.current_business_id', true), '')::uuid
    AND app_private.actor_is_owner(id)
  )
  WITH CHECK (
    id = NULLIF(current_setting('app.current_business_id', true), '')::uuid
    AND app_private.actor_is_owner(id)
  );

ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE users FORCE ROW LEVEL SECURITY;
CREATE POLICY users_select_self ON users
  FOR SELECT
  USING (id = NULLIF(current_setting('app.current_user_id', true), '')::uuid);
CREATE POLICY users_select_coworker ON users
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1
      FROM memberships m
      WHERE m.user_id = users.id
        AND m.business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid
        AND m.deleted_at IS NULL
        AND m.active = true
    )
  );
CREATE POLICY users_update_self ON users
  FOR UPDATE
  USING (id = NULLIF(current_setting('app.current_user_id', true), '')::uuid)
  WITH CHECK (id = NULLIF(current_setting('app.current_user_id', true), '')::uuid);

ALTER TABLE user_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_credentials FORCE ROW LEVEL SECURITY;
ALTER TABLE recovery_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE recovery_codes FORCE ROW LEVEL SECURITY;
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions FORCE ROW LEVEL SECURITY;

ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
CREATE POLICY memberships_select ON memberships
  FOR SELECT
  USING (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid);
CREATE POLICY memberships_insert ON memberships
  FOR INSERT
  WITH CHECK (
    business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid
    AND app_private.actor_is_owner(business_id)
  );
CREATE POLICY memberships_update ON memberships
  FOR UPDATE
  USING (
    business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid
    AND app_private.actor_is_owner(business_id)
  )
  WITH CHECK (
    business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid
    AND app_private.actor_is_owner(business_id)
  );

ALTER TABLE categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE categories FORCE ROW LEVEL SECURITY;
CREATE POLICY categories_tenant ON categories
  USING (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid);

ALTER TABLE products ENABLE ROW LEVEL SECURITY;
ALTER TABLE products FORCE ROW LEVEL SECURITY;
CREATE POLICY products_tenant ON products
  USING (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid);

ALTER TABLE product_variants ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_variants FORCE ROW LEVEL SECURITY;
CREATE POLICY product_variants_tenant ON product_variants
  USING (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid);

ALTER TABLE stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_movements FORCE ROW LEVEL SECURITY;
CREATE POLICY stock_movements_tenant ON stock_movements
  USING (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid);

ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE customers FORCE ROW LEVEL SECURITY;
CREATE POLICY customers_tenant ON customers
  USING (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid);

ALTER TABLE customer_ledger_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_ledger_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY customer_ledger_entries_tenant ON customer_ledger_entries
  USING (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid);

ALTER TABLE sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales FORCE ROW LEVEL SECURITY;
CREATE POLICY sales_tenant ON sales
  USING (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid);

ALTER TABLE sale_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE sale_items FORCE ROW LEVEL SECURITY;
CREATE POLICY sale_items_tenant ON sale_items
  USING (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid);

ALTER TABLE payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE payments FORCE ROW LEVEL SECURITY;
CREATE POLICY payments_tenant ON payments
  USING (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid);

ALTER TABLE sale_returns ENABLE ROW LEVEL SECURITY;
ALTER TABLE sale_returns FORCE ROW LEVEL SECURITY;
CREATE POLICY sale_returns_tenant ON sale_returns
  USING (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid);

ALTER TABLE sale_return_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE sale_return_items FORCE ROW LEVEL SECURITY;
CREATE POLICY sale_return_items_tenant ON sale_return_items
  USING (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid);

ALTER TABLE invoice_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoice_counters FORCE ROW LEVEL SECURITY;
CREATE POLICY invoice_counters_tenant ON invoice_counters
  USING (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid);

ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_logs_tenant ON audit_logs
  USING (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid);

ALTER TABLE password_reset_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE password_reset_tokens FORCE ROW LEVEL SECURITY;
CREATE POLICY password_reset_tokens_tenant ON password_reset_tokens
  USING (
    business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid
    AND app_private.actor_role(business_id) IN ('OWNER', 'MANAGER')
  )
  WITH CHECK (
    business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid
    AND app_private.actor_role(business_id) IN ('OWNER', 'MANAGER')
  );

REVOKE ALL ON SCHEMA app_private FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO app_user, ai_reader;
GRANT USAGE ON SCHEMA app_private TO app_user;

GRANT SELECT, UPDATE ON businesses, memberships, categories, products, product_variants, customers TO app_user;
GRANT INSERT ON memberships, categories, products, product_variants, customers TO app_user;
GRANT SELECT, UPDATE ON users TO app_user;
GRANT SELECT, INSERT ON password_reset_tokens TO app_user;

GRANT SELECT, INSERT ON
  stock_movements,
  customer_ledger_entries,
  payments,
  audit_logs,
  sales,
  sale_items,
  sale_returns,
  sale_return_items
TO app_user;

GRANT SELECT ON invoice_counters TO app_user;

GRANT SELECT ON
  businesses,
  memberships,
  users,
  categories,
  products,
  product_variants,
  stock_movements,
  customers,
  customer_ledger_entries,
  sales,
  sale_items,
  payments,
  sale_returns,
  sale_return_items,
  invoice_counters,
  audit_logs
TO ai_reader;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private FROM PUBLIC;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app_private TO app_user;
