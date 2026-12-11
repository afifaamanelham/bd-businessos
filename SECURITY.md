# Security notes

This file explains the choices that keep one shop from seeing another shop's data.
It is written for someone setting the project up, not as a formal audit.

## Database roles

Postgres has five roles. The bootstrap script creates them: `app_owner` (no login, owns the tables), `app_migrator` (must `SET ROLE app_owner`), `app_auth` (sign-in), `app_user` (shop queries), and `ai_reader` (select only, and only with a live session hash).

| Role | Who uses it | Important limits |
| --- | --- | --- |
| `app_migrator` | `pnpm db:migrate` only | Owns the tables. `NOBYPASSRLS`. Policies on the login tables let the security-definer functions run. Shop tables still need a shop id. The API refuses to start if it is connected as this role. |
| `app_user` | The API | `NOSUPERUSER`, `NOBYPASSRLS`, not the table owner. This is the role in `DATABASE_URL`. The API also refuses to start if this role is a superuser. |
| `ai_reader` | Nobody yet | `SELECT` only, `NOBYPASSRLS`. AI features are not built. |

`app_migrator` does not bypass row level security. Login, registration, sessions, recovery codes, password resets, and invoice numbers run as that role through security-definer functions. Those functions are allowed by policies that apply only to `app_migrator` on the login tables (`users`, `user_credentials`, `sessions`, `recovery_codes`) and on the few tables those functions also write (`businesses`, `memberships`, `audit_logs`, `password_reset_tokens`, `invoice_counters`).

A direct connection as `app_migrator` with no shop setting still sees zero products, sales, and dues. It can read users, password hashes, and sessions, because login has to. It also owns the tables, so someone with that password can turn row level security off. Treat the migrator password as a full database secret. The API never uses it.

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

A Prisma extension also adds `businessId` to tenant queries. That is a second check. The database policy is the one that actually blocks a bad query.

Anyone who has the `app_user` password can set the shop id themselves and read any shop. That password must stay on the server. Shop staff never receive a database login.

Child rows use a foreign key that includes `business_id`, so a product in shop A cannot point at a category in shop B.

## Login before a shop is known

Passwords are not on the `users` table. They live in `user_credentials`, which `app_user` cannot read. Sessions and recovery codes are the same: no direct privileges, row level security with no policy.

These functions in the `app_private` schema do the pre-login work. They run as `app_migrator` and are the only way in:

- look up a phone number and check the password hash in the API (argon2id)
- register an owner, shop, and recovery codes
- create, read, and delete sessions
- list the shops a person belongs to
- use a recovery code or a staff reset link
- take the next invoice number, after checking the shop setting matches

A failed login always returns "Invalid phone or password." The message is the same when the phone does not exist, the password is wrong, the account is locked, or the person has no active shop. Five failures lock the account for 15 minutes. The login route is also rate limited per IP.

## Sessions and CSRF

The session id is a random token stored only as a SHA-256 hash. The cookie is `HttpOnly`, `SameSite=Lax`, and `Secure` in production.

A person has one active login. Signing in deletes that person's older sessions, so a stolen cookie stops working after they sign in again. A shop computer and a phone cannot stay signed in at the same time. Signing in on one signs the other out. That is deliberate for a small shop.

Logging out deletes that session. Changing a password, using a recovery code, or opening a staff reset link deletes every session.

Turning someone off in one shop deletes sessions that were using that shop, including a session that had not picked a shop. A session already open on a different shop stays, and that person can keep working there. They cannot switch back into the shop that turned them off. If it was their only shop, every session is deleted and a new login is refused. Turning them back on lets them sign in again. Every request checks that the session's shop membership is still active. If it is not, the API returns 401 and the screen goes to the sign-in page.

`delete_user_sessions` only runs for the person named in `app.current_user_id`. `revoke_shop_access` only runs when that person is an owner of the shop in the call. A raw query as `app_user`, with no user set, cannot end someone else's session.

Cashiers do not receive cost or profit. The API removes `costPricePoisha`, `averageCostPoisha`, `unitCostPoisha`, and `grossProfitPoisha` unless the role has `costs.view` (owner, manager, and accountant).

Cookie requests that change data must send the `x-csrf-token` header. The token comes from `GET /api/auth/csrf` (before login) or from the login response (after login).

## Staff passwords

An owner can add staff. If the phone is new, the API returns a temporary password once. If the person already has an account, their password is not changed.

A password reset link is random, stored as a hash, valid for 30 minutes, and can be used once. It also signs that person out everywhere.

A reset changes the person's login for every shop they belong to. A manager can reset a cashier. Only an owner can reset other roles. This is a real risk if one person works in two shops: an owner in shop A can reset a shared cashier and that also signs them out of shop B. The README mentions it.

Owner self-service recovery uses one-time codes created at signup. They are hashed and shown once. Email reset and SMS OTP are not built.

## Money and stock records

`stock_movements`, `customer_ledger_entries`, `payments`, and `audit_logs` are append-only. `app_user` can select and insert, not update or delete. Triggers reject update and delete even for the table owner. Sales and returns are also insert-only. A correction is a new reversing row, not an edit. Nothing cascades a delete onto financial rows.

## What is intentionally off

`AI_ENABLED`, `SMS_ENABLED`, and `PAYMENTS_ENABLED` must be `false`. The process exits if any of them is `true`. There is no code that calls an AI, SMS, or payment provider. bKash, Nagad, and card on a sale are labels typed by the cashier.
