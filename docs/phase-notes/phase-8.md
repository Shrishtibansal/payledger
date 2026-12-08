# Phase 8: Dashboard

## What was built

A React 18 + Vite + Tailwind 4 dashboard in `apps/web`, with the **TEST MODE: no real money moves** banner fixed at the top of every page, including login.

| Page                             | What it shows / does                                                                                                                                                                             |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Register / Log in                | creates a merchant or signs in; errors come from the API's error body                                                                                                                            |
| Overview                         | available balance, gross volume, success rate, customers; volume-per-day bar chart (opens on the busiest currency, hover tooltips, "view as table"); totals by currency; **Create test payment** |
| Payments                         | status filter chips, cursor pagination; detail page with summary, **ledger entries** (debit / credit per account), refunds, event timeline; **Refund** dialog (partial or full) and **Cancel**   |
| Customers                        | list and detail with the customer's payments                                                                                                                                                     |
| Balance                          | available per currency, balance transactions with a running balance, recent payouts; **Create payout** dialog                                                                                    |
| API keys                         | create (the secret is shown once), revoke, last used                                                                                                                                             |
| Webhooks                         | add endpoint (all or chosen events; the signing secret is shown once); detail with deliveries, response body, **Send test event**, **Resend**, enable / disable / delete                         |
| Events                           | type filter; click an event to see the exact JSON a webhook receives                                                                                                                             |
| API logs                         | the merchant's API-key requests: status, method, path, duration, request id                                                                                                                      |
| Admin (`/platform`, admins only) | platform trial balance per currency, reconciliation runs with each check, **Run reconciliation now**                                                                                             |

Shared pieces: `lib/api.ts` (fetch wrapper, typed errors, idempotency keys, 401 → logout), `lib/useApi.ts` (loading is derived, not set inside the effect), `components/ui.tsx` (cards, tables, badges, modal, pager).

## Manual walkthrough (8 Dec, real API + dev DB, headless Chrome, screen by screen)

Registered a merchant in the UI, created an API key in the UI, added a webhook endpoint (a small local receiver), loaded fake data through `/v1` with that key (5 customers, 7 payments including two declined cards, a refund, a payout), then opened every page.

Checked: banner on every page; fee and net on a $125.00 charge ($3.93 / $121.07); the ledger lines of a refunded payment; the running balance column adds up; the payout settled to `paid` through the worker; 16 webhook deliveries all `HTTP 200`; test event and resend; event JSON; API logs contain only API-key calls; refund too large → `amount_too_large`; payout above the balance → `insufficient_balance`; wrong password → `invalid_credentials`; a merchant gets no Admin link and a 403 from `/admin/*`; after `make-admin` the Admin page shows balanced books and 7 passing checks.

Fixed during the walkthrough:

- the volume chart opened on INR (alphabetical); it now opens on the currency with the most payments;
- the webhook card showed `*`; it now says "All events";
- tables overflowing their cards on Events, Balance and API logs (shorter times, shortened ids in paths with the full value on hover, wider list column);
- reloading `/admin` hit the API proxy → page moved to `/platform` (D-036);
- at phone width the Balance page scrolled sideways and the sidebar filled the first screen; the nav is now a scrollable row on phones.

## Likely interview questions

1. **Why does the dashboard call the public API instead of its own endpoints?**
   One implementation of each rule. If the dashboard had its own "refund" endpoint, it could drift from `/v1/refunds`: different checks, different events. The guard accepts the session token, so the dashboard is just another API client, and it gets the same idempotency, validation and errors.
2. **How do you avoid a double refund when someone double-clicks?**
   The dialog creates one idempotency key when it opens and sends it with every submit. A second click (or a retry after a timeout) replays the first answer instead of refunding again. The button is also disabled while a request is in flight, but the key is what makes it safe.
3. **Where is the token stored and what are the risks?**
   `sessionStorage`, so it is per tab and gone when the tab closes, and it expires after 15 minutes. XSS could read it; the alternative is an httpOnly cookie, which then needs CSRF protection. For a test-mode demo the simpler option is fine, and it is written down as a limitation.
4. **How did you test the UI?**
   Typecheck, lint and build in CI, plus a manual walkthrough of every page against the real API with screenshots. The money logic is tested in the API (249 tests), so the UI tests focus on what the user sees: the walkthrough found five real problems (wrong default currency, overflowing tables, a route that broke on reload, a phone layout issue, an unhelpful `*`).
5. **Why is the chart hand-made SVG instead of a chart library?**
   One bar chart does not need 100 KB of library. The SVG has hover tooltips, a "view as table" toggle for accessibility, and a 30-day axis with empty days shown as gaps rather than skipped.
