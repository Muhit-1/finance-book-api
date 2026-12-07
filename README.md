# Finance Books — API

The server behind Finance Books, a bookkeeping and invoicing tool for one person who runs several small businesses. People build their own tables, like in a spreadsheet; the server keeps the accounts underneath them right. Every total, balance and posting is worked out here, so the website and the phone app can never disagree.

| Repository | What it is |
|---|---|
| `finance-books-api` | **This one.** The server. |
| `finance-books-web` | The website. |
| `finance-books-app` | The Android app. |

```mermaid
flowchart LR
  web[Website] -->|HTTPS + JSON| api
  app[Android app] -->|HTTPS + JSON| api
  subgraph server [This repository]
    api[REST API] --> engine[Table, formula and posting engine]
  end
  engine --> db[(MariaDB)]
  api --> files[(Receipts and invoice PDFs)]
```

## What it does

- Several businesses per person, each with accounts, categories, clients and its own currency.
- A cash book with running balances, invoices with PDF, and reports (statement, monthly view, CSV and PDF).
- User-made tables with formula, link, lookup and rollup columns, totals rows and saved views.
- Import of a spreadsheet as tables, and export with the formulas kept.
- Reading a photo or PDF of a receipt to suggest the amount, date and name.
- Sharing a business or a single table, to view or edit, until a chosen date.
- History, a trash that restores, and a lock date that closes the books.
- Support requests and an admin panel for whoever runs the server.

## The interesting parts

### Tables that feed the accounts

![A map of tables: Orders and Costs post to the Cash book, Costs links to Partners](docs/table-map.png)

A table can carry a rule such as *"when Status is Delivered, add Total to the Cash book"*. The posting engine runs **inside the same database transaction** as the row change, so a row and its cash book entry cannot disagree: edit the row and the entry follows, undo the condition and it is removed.

### A formula language without `eval`

Column formulas such as `{Subtotal} + {Delivery} - {Discount}` go through a tokenizer, parser and evaluator written for this project ([`src/engine/formula.ts`](src/engine/formula.ts)): a fixed list of functions, hard limits on length and depth, and errors in plain words, checked against a table of test cases.

### Money that does not drift

Amounts are stored as `DECIMAL(14,2)` and added in whole cents ([`src/common/money.ts`](src/common/money.ts)), so `0.1 + 0.2` never shows up in a long ledger.

### A closed period stays closed

Once the owner sets a lock date, nothing dated before it can be added, changed or removed, including through a table rule.

## Security

| Concern | What the server does |
|---|---|
| Bank details at rest | AES-256-GCM on account, routing and SWIFT numbers. |
| Passwords | Hashed with bcrypt. |
| Password guessing | Five wrong passwords lock that account for 15 minutes, on top of a limit of 5 sign-in requests a minute per address. |
| Flooding | Rate limits on every route, tighter on the costly and sensitive ones. |
| Phone sign-in | A short access token and a refresh token that changes on every use. Only its hash is stored, and reusing an old one ends the whole session. |
| Saving twice | A create sent again with the same `Idempotency-Key` returns the first answer instead of making a second record. |
| Who changed what | An audit log per business, with deleted tables, columns and rows recoverable from the trash. |
| Seeing other people's data | Every business route checks that you own it or were given access, at the level the action needs. |
| PDF rendering | The page that renders user text and logos has all network requests blocked, so it cannot be used to reach other services or read files. |
| Uploads | The file's first bytes must match the type it claims to be. |
| Start-up | The server refuses to start with a missing or weak secret, or with `CORS_ORIGIN="*"`. |

Rate limits and lockouts are kept in memory, which suits a single server.

## API at a glance

All routes also answer under `/v1`. Outside production, the full description is served at `/openapi.json`.

| Routes | For |
|---|---|
| `/auth`, `/auth/mobile` | Register, sign in, refresh, sign out |
| `/businesses` | Businesses, templates, copies, summaries |
| `/businesses/:id/accounts`, `/transactions`, `/categories` | The cash book |
| `/businesses/:id/clients`, `/invoices` | Invoicing and PDFs |
| `/businesses/:id/tables`, `/tables/:tableId/rows` | User-made tables and their rows |
| `/businesses/:id/import`, `/export`, `/search` | Spreadsheets and search |
| `/businesses/:id/access-grants`, `/audit` | Sharing and history |
| `/support`, `/admin` | Help requests and the admin panel |

```bash
curl -X POST http://localhost:3000/v1/auth/register \
  -H "Content-Type: application/json" \
  -d '{"name":"Dana","email":"dana@example.com","password":"a-long-password"}'
```

The answer holds an `accessToken`; send it as `Authorization: Bearer <token>` on every other request.

## Run it

First make your settings file:

```bash
cp .env.example .env
```

Fill in `JWT_SECRET` and `ENCRYPTION_KEY` in `.env`; the file shows a command that makes each one.

### With Docker

Also set `DB_PASSWORD` in `.env`, then:

```bash
docker compose up --build
```

This starts MariaDB and the API on `http://localhost:3000` and creates the database tables.

### Without Docker

You need Node.js 24 and MariaDB or MySQL. Create an empty database and put its address in `DATABASE_URL`.

```bash
npm install
npx prisma generate
npx prisma migrate deploy
npm run start:dev
```

PDFs are rendered with Chromium, which `npm install` fetches. If a PDF fails with a missing browser, run `npx puppeteer browsers install chrome`.

### Demo data

With the API running, this creates a demo account with a few made-up businesses. The sign-in is written in the script, so use it on your own machine only.

```bash
node scripts/seed-demo.mjs
```

### An admin account

Register normally, then promote that account. The command uses the compiled code, so start the server once first.

```bash
npm run superadmin -- promote --email you@example.com
```

With Docker:

```bash
docker compose exec api node dist/cli/superadmin.js promote --email you@example.com
```

## Tests

| Command | What it does |
|---|---|
| `npm test` | 715 tests in 63 files, no database needed |
| `npm run lint` | Lint with oxlint |
| `npm run build` | Compile to `dist/` |

## Built with

NestJS 12, TypeScript (ES modules), Prisma 7, MariaDB, Puppeteer for PDFs and Tesseract for reading receipts, with its language data bundled so nothing is sent to an outside service.

## Where things are

```
prisma/      the database schema and migration
src/
  engine/    the formula language
  tables/    user-made tables, templates, import, export, posting
  common/    money, period lock, rate limits, idempotency, PDF browser
  auth/      sign-in, lockout, refresh tokens
  invoice/, report/, transaction/ …   one folder per area
scripts/     demo data
```

## What's next

- Password reset by email.
- A shared store for rate limits and lockouts, so more than one server can run.
- Currency conversion across businesses.

Built by Muhit.
# finance-book-api
