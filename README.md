# Warehouse Watch — Costco tracker

A subscription-free alternative to "Warehouse Runner"-style Costco apps: live
full-catalog search, real Costco prices and promotions, **true per-warehouse
in-warehouse stock**, region-wide availability scans, and back-in-stock push
alerts — all from Costco's own public endpoints. No Costco login, no headless
browser, no scraping HTML.

**Live at:** `costco.pawandanani.com` (a subdomain CNAME to this app's own
Vercel deployment — fully independent of the [pawandanani.com portfolio](https://github.com/pdanani/portfolio),
no shared deploy, no shared database).

- UI: `src/routes/_app/` (TanStack Start + Tailwind v4)
- API: `src/routes/api/costco/` (Nitro server handlers)
- Engine: `src/server/costco/` (Drizzle pg-core + Neon, async services)
- Diagram: [`docs/system-design.html`](./docs/system-design.html) · endpoint
  notes: [`docs/data-sources.md`](./docs/data-sources.md)

> This app was ported from an earlier standalone prototype
> (Fastify + SQLite + node-cron, at `pdanani/warehouse-watch`) into a
> portfolio monorepo for development, then extracted back out into this repo
> so it deploys, scales, and fails independently of anything else on the
> domain. `pdanani/warehouse-watch` remains a separate reference/probe
> workbench for reverse-engineering Costco's endpoints when they drift — it
> is not what's deployed.

## System design

Everything stateless lives on Vercel; everything stateful lives in Neon. The
serverless functions are the only component that talks to Costco, and the
free external scheduler is the only thing that "runs" when nobody is looking
— one GET every ten minutes stands in for the background process a VPS would
provide. See [`docs/system-design.html`](./docs/system-design.html) for the
full diagram.

### Life of a request (checking an item's warehouse stock)

1. `costco.pawandanani.com` is served SSR from this app's own deployment.
2. The UI calls `POST /api/costco/items/:id` `{action:'stock'}` with the
   signed session cookie.
3. The function loads the item's pricing child-id from Neon, then fans out to
   Costco's `inventorylevels/availability/pickup` endpoint once per tracked
   warehouse (concurrency-capped for free-tier `maxDuration`).
4. Results are persisted (`ww_warehouse_items`) and returned:
   in stock / low / out / not sold — per physical warehouse.

### Life of an alert (back-in-stock push)

1. cron-job.org fires `GET /api/costco/poll?key=CRON_SECRET`.
2. The poll function re-checks every watch (online stock or tracked-warehouse
   stock, per the watch's scope) against Costco.
3. It diffs against last-known state in Neon — only an **out → in**
   transition counts, so you're pinged on the change, not every cycle.
4. On a transition it POSTs to the private ntfy topic; the ntfy app pushes to
   the phone. (Web Push can slot in beside this later — same poller.)

## The data story (the interesting part)

Costco has no public API. The feature runs on reverse-engineered endpoints
the costco.com frontend itself calls — documented with headers and gotchas in
[`docs/data-sources.md`](./docs/data-sources.md). Highlights:

| Capability | Endpoint family | Notes |
| --- | --- | --- |
| Full-catalog search | `gdx-api…/catalog/search/api/v1/search` | **POST** (GET → 403); needs `locale` + `searchresultprovider: GRS` headers; returns items the sitemaps omit |
| Price + promotions | `gdx-api…/dispprice-api/v2/display-price-lite` | national price, active deals w/ end dates — powers "biggest savings" |
| **Per-warehouse stock** | `ecom-api…/inventorylevels/availability/pickup/{childId}?selectedWarehouse={n}-wh` | INSTOCK / LOWSTOCK / NOSTOCK per building; empty = not sold there |
| Warehouse locator | `ecom-api…/warehouse-locator/v1/salesLocations.json` | all warehouses near lat/lng; ZIP via geocode service |
| Item metadata | `gdx-api…/product-api/v1/products/summary` | batchable; resolves discontinued items search can't find |

All plain server-side `fetch` with static per-service `client-identifier`
headers — no membership, no browser. Prices are fetched lazily per item (6h
TTL) and search results self-heal the local catalog on every query.

## Development

```bash
npm install
cp .env.example .env      # fill in DATABASE_URL, APP_PASSWORD, SESSION_SECRET, NTFY_TOPIC, CRON_SECRET
npm run db:push            # drizzle-kit push, creates the ww_* tables
npm run dev                 # http://localhost:3000
```

## Deploying (fresh setup, ~10 minutes, free)

1. **Vercel**: new project, import this repo.
2. **Neon**: Vercel project → Storage → Create Database → **Neon** (adds
   `DATABASE_URL`) — a database of its own, not shared with the portfolio.
3. **Env vars** on the Vercel project: `DATABASE_URL`, `APP_PASSWORD`,
   `SESSION_SECRET`, `NTFY_TOPIC`, `CRON_SECRET`, `PUBLIC_URL`.
4. **Tables**: `npm run db:push` (drizzle-kit), pointed at the Neon URL.
5. **Domain**: at the DNS provider for `pawandanani.com`, add
   `CNAME costco → cname.vercel-dns.com`, then on this Vercel project
   `vercel domains add costco.pawandanani.com`. SSL is automatic.
6. **Scheduler**: cron-job.org → `GET https://costco.pawandanani.com/api/costco/poll?key=<CRON_SECRET>`
   every 10 minutes.
7. **Phone**: install ntfy, subscribe to the `NTFY_TOPIC` string.

### Free-tier fitting

- Alert cadence comes from the external scheduler, not Vercel Cron (Hobby
  cron is ~daily).
- The region scan (~80 warehouses) runs at concurrency 10 ≈ 3s — inside the
  Hobby function ceiling.
- Deal scans price a bounded batch (≤60) per invocation; re-run (or cron) to
  accumulate coverage.

## Why a subdomain, not a path

`costco.pawandanani.com` rather than `pawandanani.com/costco`: this app and
the portfolio are unrelated in content, audience, and stack, with no SEO or
brand reason to unify them under one path — the standard pattern for a
personal-site side tool (`app.`, `tools.`, `status.` subdomains everywhere).
A subdomain means this app deploys, scales, and fails completely
independently: no reverse proxy, no shared cookie domain, no dependency on
whatever the portfolio happens to be hosted on.
