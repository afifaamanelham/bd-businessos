# Security notes

This file explains the choices that keep one shop from seeing another shop's data.
It is written for someone setting the project up, not as a formal audit.

## Database roles

Postgres has five roles. The bootstrap script creates them.

| Role | Who uses it | Important limits |
| --- | --- | --- |
| `app_owner` | Nobody connects as this role | `NOLOGIN`. Owns the tables, the functions, and the schemas. Security-definer functions run as this role. |
| `app_migrator` | `pnpm db:migrate` only | Login. Member of `app_owner` with `INHERIT FALSE, SET TRUE`. It must `SET ROLE app_owner` before it can change tables. Before that, it cannot read password hashes, sessions, or recovery codes. `NOBYPASSRLS`. Its password is not an API setting. |
| `app_auth` | The API, before a session exists | Login, registration, recovery, reset, and opening a session. `AUTH_DATABASE_URL`. |
| `app_user` | The API, after a session exists | Shop queries. `DATABASE_URL`. `NOSUPERUSER`, `NOBYPASSRLS`, not the table owner. No `TEMP` on the database, and no `CREATE` on schema `public`. |
| `ai_reader` | Nobody yet | `SELECT` only, and only rows for a live session hash. Same `TEMP` and `CREATE` limits as `app_user`. `AI_ENABLED` stays false. |

`app_owner` policies are `USING (true)` so the security-definer functions can see the rows they need. Those functions are still the only path to password hashes, session hashes, and recovery codes. `app_user` and `ai_reader` have no privileges on those columns.

After `SET ROLE app_owner`, the migration login can read every row and can turn row level security off. Treat that password as a full database secret. The API never uses it.

## How a request is isolated

Every shop table has `business_id`. Row level security is enabled and forced. The policy is:

```sql
business_id = app_private.session_business_id()
```

If the setting is missing, the comparison fails and the query sees zero rows. Inserts are rejected for the same reason.

The `businesses` table is the shop itself, so its policy compares `id` instead of `business_id`.

The API does its work inside a database transaction that first runs:

```sql
SELECT set_config('app.session_token_hash', <sha-256 of the cookie>, true);
```

The third argument `true` means the setting lasts only until the transaction ends. A later request on the same pooled connection does not keep the previous shop.

`app.current_user_id` and `app.current_business_id` are not used. Setting them does not reveal another shop.

A Prisma extension also adds `businessId` to tenant queries. That is a second check. The database policy is the one that actually blocks a bad query.

The `app_user` password must stay on the server. Shop staff never receive a database login. That password alone does not choose a shop: the cookie hash has to match a live session row.

Child rows use a foreign key that includes `business_id`, so a product in shop A cannot point at a category in shop B.

## Login before a shop is known

Passwords are not on the `users` table. They live in `user_credentials`, which `app_user` cannot read. Sessions and recovery codes are the same: no direct privileges, row level security with no policy.

These functions in the `app_private` schema run as `app_owner`. Execute is granted by name.

Only `app_auth` may call:

- sign in: look up a phone number, check the password hash in the API (argon2id), and start a session
- register an owner, shop, and recovery codes
- use a recovery code or a password reset
- apply rate limits and the lock after failed logins
- change a password

`app_user` may call:

- read or end the current session
- list the shops a person belongs to
- take the next invoice number, after checking the shop setting matches
- the shop-staff helpers that check the session hash (choose a shop, add a person, turn someone off, or issue a staff reset link)

A failed login always returns "Invalid phone or password." The message is the same when the phone does not exist, the password is wrong, the account is locked, or the person has no active shop. Five failures lock the account for 15 minutes. The six fictional demo phones are the exception: a wrong password does not lock that shared account, and the database ignores a lock that is already there. The login route is also rate limited per client address. Off Render that address is the socket. On Render it is `CF-Connecting-IP`, or `True-Client-IP` if that is the header Cloudflare sent. `X-Forwarded-For` is never used, and `trust proxy` stays off, so a caller cannot pick the address by sending that header.

## Sessions and CSRF

The session id is a random token stored only as a SHA-256 hash. The cookie is `HttpOnly`, `SameSite=Lax`, and `Secure` in production.

A session lasts 12 hours, enforced by the database itself, and the browser cookie uses the same 12-hour lifetime.

A real shop has one active login per person. Signing in deletes that person's older sessions, so a stolen cookie stops working after they sign in again. A shop computer and a phone cannot stay signed in at the same time. Signing in on one signs the other out. That is deliberate for a small shop.

The six fictional demo phones are different. Each visitor gets a separate session that lasts 2 hours, and a new visitor does not delete the others. Signing out deletes only that visitor's session. Those sessions can read the shop. The API rejects every other change, including passwords, recovery codes, products, customers, staff, settings, stock, and sales. Hiding a button is not the control. The database also refuses to change a demo password or to lock the shared account.

Logging out deletes that session. Changing a password, using a recovery code, or opening a staff reset link deletes every session.

Turning someone off in one shop deletes sessions that were using that shop, including a session that had not picked a shop. A session already open on a different shop stays, and that person can keep working there. They cannot switch back into the shop that turned them off. If it was their only shop, every session is deleted and a new login is refused. Turning them back on lets them sign in again. Every request checks that the session's shop membership is still active. If it is not, the API returns 401 and the screen goes to the sign-in page.

`revoke_shop_access` and `revoke_member_sessions` take the SHA-256 of the caller's cookie. A forged `app.current_user_id` does not end someone else's session. A raw query as `app_user` cannot call the sign-in functions.

Cashiers do not receive cost or profit. The API removes `costPricePoisha`, `averageCostPoisha`, `unitCostPoisha`, and `grossProfitPoisha` unless the role has `costs.view` (owner, manager, and accountant).

Cookie requests that change data must send the `x-csrf-token` header. The token comes from `GET /api/auth/csrf` (before login) or from the login response (after login).

## Staff passwords

An owner can add staff. If the phone is new, the API returns a temporary password once. If the person already has an account, their password is not changed.

A password reset link is random, stored as a hash, valid for 30 minutes, and can be used once. It also signs that person out everywhere.

A reset changes the person's login for every shop they belong to. A manager can reset a cashier. Only an owner can reset other roles. This is a real risk if one person works in two shops: an owner in shop A can reset a shared cashier and that also signs them out of shop B. The README mentions it.

Owner self-service recovery uses one-time codes created at signup. They are hashed and shown once. Email reset and SMS OTP are not built.

## Money and stock records

`stock_movements`, `customer_ledger_entries`, `payments`, and `audit_logs` are append-only. `app_user` can select and insert, not update or delete. Triggers reject update and delete even for the table owner. Sales and returns are also insert-only. A correction is a new reversing row, not an edit. Nothing cascades a delete onto financial rows.

## Temporary tables

Security-definer functions name every table with its schema (`public.sessions`, `public.users`, `app_private.auth_rate_limits`, and the rest). Each one sets `search_path = pg_catalog, public, pg_temp`, so a temporary table is searched last. `TEMP` is revoked from `PUBLIC` on the database, and `app_user` and `ai_reader` have no direct `TEMP` grant. They also cannot `CREATE` in schema `public`.

New functions created by `app_owner` are not executable by `PUBLIC`. The revoke is global (`ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC` while `SET ROLE app_owner` is active). Execute is then granted by name to `app_auth`, `app_user`, or `ai_reader`.

## What is intentionally off

`AI_ENABLED`, `SMS_ENABLED`, and `PAYMENTS_ENABLED` must be `false`. The process exits if any of them is `true`. There is no code that calls an AI, SMS, or payment provider. bKash, Nagad, and card on a sale are labels typed by the cashier.
