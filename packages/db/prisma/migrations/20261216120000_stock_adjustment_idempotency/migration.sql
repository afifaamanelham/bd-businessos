-- Stop a repeated Save from adding stock twice.
--
-- Each manual stock adjustment (opening stock, purchase in, count correction)
-- can carry an idempotency key and a fingerprint of the request, the same
-- design the sales table already uses. The same key with the same details
-- returns the first movement. The same key with different details is refused.
--
-- Additive only:
-- * two nullable columns, so existing rows keep NULL and are not rewritten;
-- * one unique constraint on (business_id, idempotency_key). NULLs never
--   collide, so old movements, sale movements and return movements are fine.
-- No rows are updated or deleted. The append-only trigger, the sign check,
-- row level security and the grants on stock_movements stay as they are.
--
-- Run as app_migrator. SET ROLE app_owner before changing objects.
-- Do not edit migrations that already ran.

SET ROLE app_owner;

ALTER TABLE stock_movements ADD COLUMN idempotency_key uuid;
ALTER TABLE stock_movements ADD COLUMN idempotency_fingerprint text;

ALTER TABLE stock_movements
  ADD CONSTRAINT stock_movements_idempotency_key UNIQUE (business_id, idempotency_key);

RESET ROLE;
