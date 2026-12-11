# BD BusinessOS production hardening — design for PR #2

Re-checked against commit `8e1bb56d0755c6e16ee950787d4a20d15ac6051c` on PostgreSQL 16, the version CI uses. This is not a statement that the app is ready for production.

## The rule

A custom Postgres setting is not an identity. `app_user` can set `app.current_user_id` and `app.current_business_id` to any UUID. After this change, proof is one of two things:

1. Before a session exists, the connection logged in as `app_auth`. The in-function check uses `session_user`, not `current_user`. Inside a `SECURITY DEFINER` function, `current_user` is the owner (`app_owner`), so a `current_user` check would reject `app_auth` itself. `SET ROLE` does not change `session_user`. The exact login name is used rather than membership, so a later accidental grant of `app_auth` would not be enough.
2. After a session exists, the proof is the SHA-256 of the session cookie. Policies read `app.session_token_hash`. They ignore user-id settings.

Execute privileges are the primary control. `PUBLIC` cannot execute new `app_private` functions. Auth functions are granted only to `app_auth`.

`app_user` and `ai_reader` are not members of `app_auth` or `app_owner`, are not superusers, and cannot `SET ROLE app_auth` or `SET SESSION AUTHORIZATION`.

## Roles

| Role | Login | Purpose |
| --- | --- | --- |
| `app_owner` | NOLOGIN | Owns tables and security-definer functions. Nobody connects as this role. |
| `app_migrator` | LOGIN, must `SET ROLE app_owner` | Migrations only. Password stays off the API host. |
| `app_auth` | LOGIN | Login, registration, recovery, reset, sessions. |
| `app_user` | LOGIN | Shop queries (`DATABASE_URL`). |
| `ai_reader` | LOGIN, SELECT | Shop rows only with a live session hash. AI stays off. |

Membership of `app_owner` is `INHERIT FALSE, SET TRUE`. Before `SET ROLE`, a migrator `SELECT` on password hashes is permission denied (no grant). After `SET ROLE`, owner policies show every row. That is recorded in the tests.

Sessions last 12 hours. `start_session` sets `expires_at = now() + interval '12 hours'` and has no expiry argument. The cookie `Max-Age` is the same 12 hours.

## Approved decisions

1. Recovery codes expire after 90 days, fixed inside the database function.
2. Postgres rate limit: 20 attempts per 15 minutes per IP per action. No Redis. `express-rate-limit` is removed once replaced.
3. Sessions stay 12 hours absolute, one active login per person.
4. Changing a password signs the person out everywhere, including this browser.
5. `app_migrator` stays a login that must `SET ROLE app_owner`. Its password is not an API variable.
6. Prisma 7.10.1 with `@prisma/adapter-pg`, last commit. Not Prisma 8.
7. Zod 4.6.6 or newer.
8. `TRUST_PROXY` stays unset.
9. Keep `ai_reader`, with shop reads only through a live session hash. `AI_ENABLED` stays false.

## Migration

Bootstrap creates the roles, then migrations run. The new files start by handing ownership to `app_owner` (the new owner must have `CREATE` on the schema first) and then `SET ROLE app_owner`. Old migration files are not edited.

Fresh database: `pnpm db:setup`.

Database that already has PR #1: stop the API, run `pnpm db:setup` again (bootstrap is safe to repeat), start the new API. Existing cookies keep working until they expire or a password changes. Recovery codes get a deadline of 90 days after `created_at`.

Placeholder environment variables only:

```text
BOOTSTRAP_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/postgres
MIGRATE_DATABASE_URL=postgresql://app_migrator:dev_only_migrator_password@localhost:5432/businessos
AUTH_DATABASE_URL=postgresql://app_auth:dev_only_auth_password@localhost:5432/businessos
DATABASE_URL=postgresql://app_user:dev_only_app_user_password@localhost:5432/businessos
```

Do not put `MIGRATE_DATABASE_URL` on the API host.

## Residual risks

The superuser, `app_migrator` after `SET ROLE`, and `app_auth` (because argon2id is checked in the API) can still do more than a shop login. Both shop and auth passwords live in the API process. A stolen cookie is that person until it expires. Cashier-versus-owner rules are mostly in the API. Recovery codes stay fast SHA-256 of a short code. This needs an independent review. It is not production-ready.
