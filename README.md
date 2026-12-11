# BD BusinessOS

A simple shop app for a clothing boutique in Bangladesh. It keeps products, stock, sales, invoices, and customer dues (baki) for one shop at a time. Two demo shops are included so you can see that they cannot see each other's data.

The screen is in Bangla by default. You can switch to English from the header.

## What you need

- Node.js 22 or newer
- pnpm 10 (`npm install -g pnpm`)
- Either Docker Desktop, or nothing extra (the project can start its own Postgres)

## First-time setup (Windows)

Open PowerShell in this folder.

1. Copy the example environment file.

```powershell
copy .env.example .env
```

The passwords in that file are local placeholders. Do not use them on a public server.

2. Install the packages. Do this before starting the built-in Postgres. A clean folder does not have `tsx` yet, so `pnpm db:embedded` fails until this step.

```powershell
pnpm install
```

3. Start Postgres. Pick one option.

**Option A — Docker**

```powershell
docker compose up -d
```

**Option B — no Docker**

Leave this window open while you work:

```powershell
pnpm db:embedded
```

The first run downloads Postgres. It listens on port 5432.

4. In a second window, create the database roles, build, and load the demo shops.

A clean install does not build the database package yet. `pnpm db:seed` builds it before loading demo data. Do not skip that step.

```powershell
pnpm db:setup
pnpm db:seed
pnpm dev
```

5. Open http://localhost:5173

`pnpm db:setup` creates the database roles and runs the migrations. `pnpm db:seed` fills two fictional shops. If you already seeded and want to start over:

```powershell
pnpm db:reset
```

## Demo logins

Password for every demo user: `DemoPass!123`

| Shop | Person | Phone | Role |
| --- | --- | --- | --- |
| Nobanno Fashion House (Dhaka) | Amina Rahman | 01700000001 | Owner |
| Nobanno Fashion House | Nusrat Jahan | 01700000002 | Manager |
| Nobanno Fashion House | Karim Uddin | 01700000003 | Cashier |
| Rangdhanu Boutique (Chattogram) | Farhana Akter | 01800000001 | Owner |
| Rangdhanu Boutique | Imran Hossain | 01800000002 | Accountant |
| Both shops | Shop Helper | 01900000001 | Cashier |

Owner recovery codes, shown again here only because this is demo data:

- Nobanno: `DEMO-NOBO-0001`
- Rangdhanu: `DEMO-RANG-0001`

A real signup shows random recovery codes once and does not print them again. Every recovery code stops working 90 days after it was created. If a demo code stops working, `pnpm db:reset` prints a new one.

Shop Helper belongs to both shops. Use the shop menu in the header to switch. Each shop's products and customers stay separate.

## What you can do

- Register a shop with a Bangladesh mobile number
- Add products with sizes and colours
- Add opening stock, purchases, and stock corrections
- Sell from the phone-friendly screen, including a due (baki) sale
- Print an invoice (A4 or 80mm receipt) from the browser
- Record a customer payment
- Return items without editing the original sale
- See today's numbers on the dashboard
- Read a plain daily summary (no AI)
- Add staff and reset a password with a one-time link

Money is stored as poisha (1 taka = 100 poisha) so totals do not drift.

## Who can do what

| | Owner | Manager | Cashier | Accountant |
| --- | --- | --- | --- | --- |
| Dashboard | yes | yes | yes | yes |
| Daily summary | yes | yes | no | yes |
| Change products | yes | yes | no | no |
| Adjust stock | yes | yes | no | no |
| Make a sale | yes | yes | yes | no |
| Return a sale | yes | yes | no | no |
| Add customers | yes | yes | no | yes |
| Take a due payment | yes | yes | yes | yes |
| Add or remove staff | yes | no | no | no |
| Reset a cashier password | yes | yes | no | no |
| Shop settings and audit log | yes | no | no | no |

A manager can reset a cashier only. An owner can reset anyone in that shop. A reset changes that person's login for every shop they belong to, and signs them out everywhere.

## Checks

```powershell
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

Tests use a second database named `businessos_test`. Postgres must be running. GitHub Actions starts its own Postgres.

## Not in this version

These are left for later. They are not pretending to work.

- AI features (`AI_ENABLED` stays `false`)
- SMS or OTP
- Email password reset
- Real bKash, Nagad, or card payments (the sale screen only stores the name)
- Camera barcode scanning (a USB scanner that types into the search box works)
- Suppliers, purchase orders, and expenses
- Offline / PWA mode
- More than one branch per shop
- Deploying the app

## Deploy later (do not do this now)

A free-tier sketch, when you are ready:

1. **Database:** Neon free Postgres. Run `pnpm db:setup` so it creates `app_owner`, `app_migrator`, `app_auth`, `app_user`, and `ai_reader`. Use the **direct** connection string.
2. **API:** set `DATABASE_URL` to the `app_user` URL and `AUTH_DATABASE_URL` to the `app_auth` URL. Do not put `MIGRATE_DATABASE_URL` on the API host. Set `NODE_ENV=production`, `AI_ENABLED=false`, `SMS_ENABLED=false`, `PAYMENTS_ENABLED=false`, and `WEB_ORIGIN`. Leave `TRUST_PROXY` unset.
3. **Website:** a free static host. Build with `pnpm --filter @bd/web build` and publish the `apps/web/dist` folder. Point it at the API. If the site and API are on different hosts, set `COOKIE_SAMESITE=none` and serve both with HTTPS.

Do not deploy from this task. The limits above (sleeping servers, role creation, direct database connections) need a human decision.
