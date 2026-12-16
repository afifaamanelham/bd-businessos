# BD BusinessOS

A multi-tenant point-of-sale and shop management app for small clothing boutiques in Bangladesh. It tracks products and variants, stock, sales, invoices, returns, and customer dues (baki) for one shop at a time. Shop isolation is enforced by PostgreSQL row level security, not only by application code.

The interface is in Bangla by default, with an English toggle in the header.

**Live website:** https://bd-businessos-web.onrender.com

The first request after the free instance has been idle can take up to a minute while the API wakes up.

## The problem

A small boutique often keeps stock, sales, and what a customer still owes in a notebook or one shared sheet. A missed line becomes the wrong stock count or a due nobody can explain. More than one person may stand at the counter, and they should not all use the owner's password. Two shops must not see each other's books.

BD BusinessOS is that counter: one shop at a time, with stock, sales, invoices, returns, and dues kept apart by the database.

## Main features

- Register a shop with a Bangladesh mobile number
- Products with sizes and colours (variants), categories, and archiving
- Opening stock, purchases, and stock corrections with duplicate-safe (idempotent) adjustments
- Phone-friendly POS screen, including due (baki) sales
- Printable invoices (A4 or 80mm receipt) from the browser
- Customer records and due payments
- Returns recorded without editing the original sale
- Dashboard with today's numbers and a plain daily summary (no AI)
- Staff management with four roles and one-time password reset links
- Audit log of sensitive actions
- Money stored as integer poisha (1 taka = 100 poisha) so totals never drift
- A public read-only demo of two fictional shops, with a separate short session for each visitor

## Technology stack

| Layer    | Technology                                                                                         |
| -------- | -------------------------------------------------------------------------------------------------- |
| Frontend | React 18, TypeScript, Vite 6, React Router 7, TanStack Query 5, Tailwind CSS, i18next              |
| Backend  | Node.js 22+, Express 4, Zod 4 validation, Helmet, argon2id (`@node-rs/argon2`)                     |
| Database | PostgreSQL 16+, Prisma 7 with `@prisma/adapter-pg`, row level security, security-definer functions |
| Tooling  | pnpm workspaces, ESLint, Prettier, Vitest, Testing Library, GitHub Actions CI                      |
| Hosting  | Render (API web service + static site), Neon PostgreSQL                                            |

## Architecture

```text
apps/
  api/      Express REST API (/api/...), sessions, RBAC, business logic
  web/      React single-page app (Vite)
packages/
  db/       Prisma schema, SQL migrations, role bootstrap, DB clients
  shared/   Zod schemas, permissions, money/phone/date helpers shared by api and web
```

- The browser only talks to `/api` on its own origin. In development Vite proxies `/api` to `localhost:4000`; in production the static host rewrites `/api/*` to the API, so the session cookie stays first-party.
- Sessions are opaque random tokens in an `HttpOnly` cookie. Only a SHA-256 hash is stored in the database. A real shop session lasts 12 hours. A public demo session lasts 2 hours.
- Every state-changing request needs a CSRF token in the `x-csrf-token` header.
- The API uses two least-privilege database roles: `app_auth` (login, registration, recovery) and `app_user` (shop queries). Neither can bypass row level security. Migrations use a separate `app_migrator` role that never runs in the API.
- Each request runs in a transaction that sets the session hash with `set_config(..., true)`. RLS policies resolve the shop from that hash, so a query without a valid session sees zero rows.
- A real shop allows one active login per person. The public demo phones are the exception: each visitor gets an independent session, and signing in does not end anyone else's session.
- `trust proxy` stays off. The API never uses `X-Forwarded-For` as the client address. On Render it uses `CF-Connecting-IP` (then `True-Client-IP`) because Cloudflare sets those headers and rejects or overwrites a client-supplied copy.

See [SECURITY.md](SECURITY.md) and [docs/security-design.md](docs/security-design.md) for the full design.

## Roles and permissions

|                             | Owner | Manager | Cashier | Accountant |
| --------------------------- | ----- | ------- | ------- | ---------- |
| Dashboard                   | yes   | yes     | yes     | yes        |
| Daily summary               | yes   | yes     | no      | yes        |
| Change products             | yes   | yes     | no      | no         |
| Adjust stock                | yes   | yes     | no      | no         |
| Make a sale                 | yes   | yes     | yes     | no         |
| Return a sale               | yes   | yes     | no      | no         |
| Add customers               | yes   | yes     | no      | yes        |
| Take a due payment          | yes   | yes     | yes     | yes        |
| Add or remove staff         | yes   | no      | no      | no         |
| Reset a cashier password    | yes   | yes     | no      | no         |
| Shop settings and audit log | yes   | no      | no      | no         |

A manager can reset a cashier only. An owner can reset anyone in that shop. A reset changes that person's login for every shop they belong to and signs them out everywhere. Cashiers do not see cost prices.

Public demo sessions keep the same view of the shop and cannot use the change permissions above. The API rejects those requests. The screen hides the matching buttons as well.

## Application Screenshots

Screenshots from the live demo, using the fictional demo shops.

### Nobanno Fashion House dashboard

![Nobanno Fashion House dashboard with today's sales, profit, customer dues, low stock, and a 30-day sales chart](docs/screenshots/dashboard-nobanno.png)

### Products

![Product list with categories, variant counts, and prices](docs/screenshots/products.png)

### Inventory

![Stock page listing low-stock variants](docs/screenshots/inventory.png)

### Point of sale

![POS screen with product search and cart](docs/screenshots/pos.png)

### Sales history

![Sales history with numbered invoices](docs/screenshots/sales.png)

### Customers

![Customer list with outstanding dues](docs/screenshots/customers.png)

### Rangdhanu Boutique dashboard

A separate shop with its own sales, products, and stock.

![Rangdhanu Boutique dashboard](docs/screenshots/dashboard-rangdhanu.png)

## Local installation

### Requirements

- Node.js 22 or newer
- pnpm 10 (`npm install -g pnpm`)
- Docker Desktop, or nothing extra (the project can start an embedded Postgres)

### Setup

The commands below use PowerShell; on macOS/Linux use `cp` instead of `copy`.

1. Copy the example environment file. The passwords in it are local placeholders only.

   ```powershell
   copy .env.example .env
   ```

2. Install packages (do this before starting the embedded Postgres, which needs `tsx`).

   ```powershell
   pnpm install
   ```

3. Start Postgres. Pick one option.
   - **Docker:** `docker compose up -d`
   - **No Docker:** `pnpm db:embedded` (leave this window open; it listens on port 5432)

4. In a second window, create the roles, run migrations, load the demo shops, and start the app.

   ```powershell
   pnpm db:setup
   pnpm db:seed
   pnpm dev
   ```

5. Open http://localhost:5173

## Environment variables

All variables are documented in [.env.example](.env.example). Never commit a real `.env`; it is ignored by Git.

| Variable                                                                               | Used by             | Purpose                                                                                      |
| -------------------------------------------------------------------------------------- | ------------------- | -------------------------------------------------------------------------------------------- |
| `BOOTSTRAP_DATABASE_URL`                                                               | `db:bootstrap` only | Admin connection used once to create the roles                                               |
| `MIGRATE_DATABASE_URL`                                                                 | `db:migrate` only   | `app_migrator` connection. Never set this on the API host                                    |
| `AUTH_DATABASE_URL`                                                                    | API                 | `app_auth` connection for login, registration, recovery, reset                               |
| `DATABASE_URL`                                                                         | API                 | `app_user` connection for shop queries (RLS enforced)                                        |
| `TEST_DATABASE_URL`, `TEST_MIGRATE_DATABASE_URL`, `TEST_AUTH_DATABASE_URL`             | tests               | Optional; default to a `businessos_test` database on the same host                           |
| `APP_MIGRATE_PASSWORD`, `APP_AUTH_PASSWORD`, `APP_USER_PASSWORD`, `AI_READER_PASSWORD` | `db:bootstrap` only | Role passwords the bootstrap script sets. Not read by the API                                |
| `API_PORT`                                                                             | API                 | Port to listen on (default 4000)                                                             |
| `NODE_ENV`                                                                             | API                 | `production` enables `Secure` cookies; the seed refuses to run in production                 |
| `WEB_ORIGIN`                                                                           | API                 | Exact website origin allowed by CORS                                                         |
| `SESSION_TTL_HOURS`                                                                    | API                 | Fixed at 12 for a real shop; any other value stops the API. Demo sessions are 2 hours        |
| `SESSION_COOKIE_NAME`                                                                  | API                 | Optional cookie name (default `bdbos_session`)                                               |
| `COOKIE_SAMESITE`                                                                      | API                 | `lax` when site and API share an origin (default); `none` only over HTTPS on different hosts |
| `AI_ENABLED`, `SMS_ENABLED`, `PAYMENTS_ENABLED`                                        | API                 | Must be `false`; the API refuses to start if any is `true`                                   |
| `EMBEDDED_PG_PORT`, `EMBEDDED_PG_DATA`                                                 | `db:embedded`       | Embedded Postgres port and data folder                                                       |
| `VITE_API_URL`                                                                         | web dev             | Leave empty; the app calls `/api` on its own origin                                          |
| `RENDER`                                                                               | API on Render       | Set by Render. When it is `true`, login rate limits use Cloudflare's client IP headers       |

## Database setup

| Command           | What it does                                                                                                                |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `pnpm db:setup`   | Creates the roles (`app_owner`, `app_migrator`, `app_auth`, `app_user`, `ai_reader`) and applies migrations. Safe to repeat |
| `pnpm db:migrate` | Applies pending migrations only                                                                                             |
| `pnpm db:seed`    | Loads two fictional demo shops. Refuses to run when `NODE_ENV=production`                                                   |
| `pnpm db:reset`   | Drops and recreates the local data, then reseeds. **Local development only**                                                |

Migrations run as `app_migrator`. Do not put `MIGRATE_DATABASE_URL` on the API service. The public demo's separate visitor sessions are created by the latest migration, so that migration has to be applied before those sessions behave as described above.

## Testing

```powershell
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

- API tests run against a separate `businessos_test` database (or `TEST_DATABASE_URL`), so Postgres must be running. They cover authentication, CSRF, RBAC, cross-shop isolation, password recovery, stock idempotency, the public demo, and the seed.
- On Node.js 25 or newer, if web tests fail in `src/i18n.ts` because Node's built-in `localStorage` hides jsdom's, run them with `NODE_OPTIONS=--no-webstorage`.
- GitHub Actions runs lint, typecheck, migrations, tests, and build against a Postgres service on every push and pull request.

## Deployment overview

The live demo runs on free tiers:

1. **Database: Neon PostgreSQL.** Roles and migrations are applied with the migrator connection (the direct, non-pooled string for setup). The API service never receives the migrator or owner password.
2. **API: Render web service.** Build `pnpm install --frozen-lockfile && pnpm build`, start `pnpm --filter @bd/api start`, health check `/api/health`. Environment: `NODE_ENV=production`, `DATABASE_URL` (`app_user`), `AUTH_DATABASE_URL` (`app_auth`), `WEB_ORIGIN`, `COOKIE_SAMESITE=lax`, `SESSION_TTL_HOURS=12`, and the three feature flags set to `false`. Leave `trust proxy` unset. Render sets `RENDER=true` itself.
3. **Website: Render static site.** Build `pnpm install --frozen-lockfile && pnpm --filter @bd/shared build && pnpm --filter @bd/web build`, publish `apps/web/dist`. Rewrite rules, in this order:
   - `/api/*` → `https://bd-businessos-api.onrender.com/api/*`
   - `/*` → `/index.html`

Clickjacking headers for the static site are set in the Render Dashboard, not in this repository. This site is not managed by a Blueprint, and Render does not read a headers file from the repo on its own. Open the static site, choose **Headers**, and add both rules for the path `/*`:

| Header                    | Value                    |
| ------------------------- | ------------------------ |
| `X-Frame-Options`         | `DENY`                   |
| `Content-Security-Policy` | `frame-ancestors 'none'` |

The API already sends `X-Frame-Options` and `frame-ancestors` through Helmet. Those headers protect API responses. The HTML document is what a frame would load, so the static site needs the two rules above.

## Demo access

All demo people, shops, and phone numbers are fictional. These logins are public on purpose and work on the live demo and on a locally seeded database.

Password for every demo user: `DemoPass!123`

| Shop                            | Person        | Phone       | Role       |
| ------------------------------- | ------------- | ----------- | ---------- |
| Nobanno Fashion House (Dhaka)   | Amina Rahman  | 01700000001 | Owner      |
| Nobanno Fashion House           | Nusrat Jahan  | 01700000002 | Manager    |
| Nobanno Fashion House           | Karim Uddin   | 01700000003 | Cashier    |
| Rangdhanu Boutique (Chattogram) | Farhana Akter | 01800000001 | Owner      |
| Rangdhanu Boutique              | Imran Hossain | 01800000002 | Accountant |
| Both shops                      | Shop Helper   | 01900000001 | Cashier    |

Open the live website, sign in with one of those phones, and look through that shop. Sign in again from another browser with the same phone: the first visitor stays signed in. Each demo session lasts 2 hours. Shop Helper belongs to both shops; use the shop menu in the header to switch and see that products and customers stay separate.

The demo can read both shops. It cannot change passwords, use a recovery code, change products, edit customers, manage staff, change settings, adjust stock, or record a sale. A wrong password does not lock the shared account. A shop you register yourself keeps the normal permissions in the table above, including one active login per person.

## Not in this version

These are intentionally not implemented and do not pretend to work:

- AI features (`AI_ENABLED` stays `false`)
- SMS or OTP
- Email password reset
- Real bKash, Nagad, or card payments (the sale screen only stores the method name)
- Camera barcode scanning (a USB scanner that types into the search box works)
- Suppliers, purchase orders, and expenses
- Offline / PWA mode
- More than one branch per shop

## License

No license has been chosen yet. All rights reserved by the author.
