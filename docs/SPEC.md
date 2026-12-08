# PayLedger: Full Build Specification

A Stripe-style payments API built on a double-entry ledger. **Test mode only, no real money.**

Sections 0–8 are the owner's original specification. Sections 9–17 were missing from the
original document; they were written during the build (8 Dec 2026) to be consistent with 0–8,
and the owner chose to have them written rather than supplied. Where 9–17 pick a default, the
choice is also recorded in `docs/DECISIONS.md`.

---

## 0. Read this first (instructions to the builder)

- Write readable code, not clever code: every decision must be easy to explain and defend.
- Work phase by phase (Section 17). Do not start a phase until the previous one passes its acceptance checks.
- After every phase: run all tests, make a commit with a conventional-commit message (feat:, fix:, test:, docs:), and write `docs/phase-notes/phase-N.md` explaining in plain language what was built, why each non-obvious decision was made, and 5 likely interview questions with answers.
- Keep `docs/DECISIONS.md` as a running log of architecture decisions: context, options considered, decision, why, trade-off.
- Money code and ledger code need tests before or together with the implementation. For every bug fix, first write a test that fails on the old code.
- Never use real card numbers, real payment providers, real customer data, or any code or data from an employer. All data is fake and generated.
- Do not add features outside the scope in Section 2 without asking. If something is ambiguous, pick the default stated here and record it in DECISIONS.md.
- The app must always display a clear "TEST MODE: no real money moves" notice in the dashboard and in the README.

## 1. Goal and positioning

Build a small but production-minded payments platform where merchants accept (simulated) card payments through an HTTP API, see balances, refund, and withdraw payouts, and receive signed webhooks. The goal is not to copy Stripe's UI. The goal is to demonstrate the hard backend problems every company cares about:

- Never losing or duplicating money (double-entry ledger, DB transactions, idempotency).
- Behaving correctly under concurrency (row locks, lock ordering, parallel-request tests).
- Reliable asynchronous delivery (webhooks with signing, retries, backoff, dead letters).
- Safe failure handling (crash recovery, reconciliation).
- Professional engineering (tests, CI, Docker, docs, deployed live demo).

Headline sentence for README and resume: **"A payments API where money is a double-entry ledger, every request is idempotent, and 100 parallel requests cannot create a double charge."**

## 2. Scope

In scope:

- Merchant signup/login (dashboard) and API keys (API).
- Customers, test payment methods (tokenized fake cards), payment intents (create, confirm, cancel).
- A fake card processor with deterministic test cards.
- Double-entry ledger, platform fee, balances, refunds (full and partial), payouts.
- Idempotency keys on all POST endpoints that move money.
- Events and signed webhooks with retries and a delivery log.
- Reconciliation, audit log, crash-recovery job.
- React dashboard, Swagger docs, tests, CI, Docker, deployment.

Out of scope (list as "future work" in README, do not build unless asked): real card networks, 3D Secure, disputes/chargebacks, FX conversion, subscriptions, KYC, multi-region.

## 3. Tech stack and why

- Backend: Node.js 20, TypeScript (strict mode), NestJS. The owner already knows NestJS and TypeORM; Nest gives clean modules, DI, validation and Swagger.
- Database: PostgreSQL 16. Real transactions, row locking, constraint triggers, bigint, jsonb. The correctness story depends on Postgres features.
- ORM: TypeORM with explicit migrations (never `synchronize: true`). Use QueryRunner and raw SQL where locking is needed (`SELECT ... FOR UPDATE`, `SKIP LOCKED`).
- Queue: no Redis. A Postgres-backed queue (the `webhook_deliveries` table polled with `FOR UPDATE SKIP LOCKED`). Fewer moving parts, transactional enqueue (an event and its deliveries commit together or not at all), and it shows real locking knowledge.
- Frontend: React 18, Vite, TypeScript, React Router, TanStack Query, Tailwind CSS, Recharts.
- Validation: class-validator and class-transformer with `whitelist: true`, `forbidNonWhitelisted: true`.
- Auth: argon2 for passwords, JWT (short-lived access token) for the dashboard, hashed API keys for the public API.
- Docs: @nestjs/swagger (OpenAPI served at `/docs`).
- Testing: Jest, Supertest, Testcontainers (real Postgres in tests, never mock the database for ledger code), fast-check (property-based tests), k6 or autocannon (load test).
- Logging/metrics: pino (structured JSON logs), prom-client (`/metrics`).
- Tooling: npm workspaces monorepo, ESLint, Prettier, Husky pre-commit (lint + typecheck), GitHub Actions CI, Docker multi-stage builds, docker-compose.

## 4. Architecture

Two deployable processes from the same backend image:

1. API process: HTTP server (REST, versioned under `/v1`).
2. Worker process: background jobs (webhook delivery, stuck-payment recovery, reconciliation). Command: `node dist/worker.js`. For free-tier hosting, support `WORKER_MODE=embedded` to run the worker inside the API process.

NestJS modules (each with controller, service, repository, DTOs, tests): auth, merchants, api-keys, customers, payment-methods, payment-intents, processor (fake card network), ledger, refunds, payouts, balance, events, webhooks, idempotency, audit, reconciliation, health, common (money, errors, pagination, request-id).

Request flow for money-moving calls: request-id middleware → rate limit → API-key auth guard → idempotency interceptor → validation → service call inside DB transaction → event + webhook rows written in the same transaction → response.

**Golden rule:** never call an external system (the fake processor, a webhook URL) inside an open DB transaction. Open transaction, write, commit; then call out. Holding row locks while waiting on the network causes lock pile-ups and timeouts.

## 5. Core concepts (implement exactly like this)

### 5.1 Money

- All amounts are integers in minor units (cents, paise, yen). No floats anywhere, including JSON input: reject non-integers with a 400.
- Store as bigint. In code use BigInt inside the Money value object (`common/money.ts`) with add, subtract, compare, and fee calculation. Convert at API boundaries (safe because max amount is capped below 2^53).
- Currency table (code, minor-unit exponent, min amount, flat fee): usd (2, 50, 30), inr (2, 500, 200), jpy (0, 50, 30). Reject unsupported currencies. Max amount 99,999,999 minor units.
- Platform fee: `fee = floor((amount * 29 + 500) / 1000) + flat_fee` — 2.9% rounded half-up plus a flat fee. Net to merchant = amount − fee.
- Why integers: 0.1 + 0.2 is not 0.3 in floating point; a payments system cannot be off by a cent.

### 5.2 Double-entry ledger

- Every money movement is one `ledger_transaction` containing two or more `ledger_entries`. Each entry is a debit or credit of a positive amount against one account.
- Invariant: for every ledger transaction, total debits equal total credits, in a single currency.
- Ledger tables are append-only. Never UPDATE or DELETE. A mistake is fixed by posting a new reversing transaction (`reverses_transaction_id`).
- Account types and normal balance: asset and expense are debit-normal; liability, revenue and equity are credit-normal. Store balance on the account as a signed number in its normal direction, updated in the same DB transaction as the entries.
- Accounts: system accounts per currency — `platform_cash` (asset) and `platform_fee_revenue` (revenue); per merchant per currency — `merchant_payable` (liability, what the platform owes the merchant). Merchant accounts are created lazily on first use.
- Worked example, capture of 10,000 usd: fee = floor((10000*29+500)/1000) + 30 = 320. Entries: debit platform_cash 10,000; credit merchant_payable 9,680; credit platform_fee_revenue 320.
- Refund of 10,000: debit merchant_payable 10,000; credit platform_cash 10,000. Fees are not refunded (as Stripe), so a merchant balance can go below the net it received. Default: payouts are blocked when the payout exceeds the available balance; refunds are allowed even if they push the balance negative (the merchant owes the platform).
- Payout of 5,000: debit merchant_payable 5,000; credit platform_cash 5,000.
- Global invariants (checked by reconciliation and tests): total debits = total credits across the whole ledger; assets = liabilities + revenue; each cached account balance = the sum recomputed from entries.
- Database-enforced safety (not only application code):
  - A trigger that raises on UPDATE or DELETE of `ledger_entries` and `ledger_transactions`.
  - A deferred constraint trigger (`DEFERRABLE INITIALLY DEFERRED`) on `ledger_entries` that checks at COMMIT that debits equal credits for that transaction.
  - CHECK constraints: amount > 0, direction in ('debit','credit').
  - The application's DB role has no UPDATE/DELETE privilege on ledger tables (REVOKE), only INSERT and SELECT. Migrations run with a separate owner role.

### 5.3 Payment intent state machine

Statuses: `requires_payment_method`, `requires_confirmation`, `processing`, `succeeded`, `canceled`.

- create → `requires_payment_method` (no payment method) or `requires_confirmation` (payment method given)
- attach payment method: `requires_payment_method` → `requires_confirmation`
- confirm: `requires_confirmation` → `processing`
- processor approved: `processing` → `succeeded` (ledger entries posted in the same transaction)
- processor declined: `processing` → `requires_payment_method` with failure_code and failure_message
- cancel: from `requires_payment_method` or `requires_confirmation` → `canceled`
- `succeeded` and `canceled` are terminal. Refunds are separate objects and do not change the intent status.

Implement as an explicit transition map in one file. Illegal transitions throw 409. Test every status × action combination.

### 5.4 Idempotency

- Header `Idempotency-Key` (max 255 chars) on POSTs that create or move money. Required for `POST /v1/payment_intents/:id/confirm`, `/v1/refunds`, `/v1/payouts`; optional but supported on other POSTs.
- Table `idempotency_keys`, unique on (merchant_id, key): request_method, request_path, request_hash (SHA-256 of the canonicalized body), status (in_progress, completed), response_status, response_body, created_at, expires_at (24 h).
- Inside the same DB transaction as the business write: `INSERT ... ON CONFLICT DO NOTHING`. If inserted, proceed and store the response before commit. If it exists: different request_hash → 422 `idempotency_key_reuse`; status in_progress → 409 `request_in_progress` with Retry-After; completed → replay the stored status and body with header `Idempotent-Replayed: true`.
- Store 2xx and business-rule 4xx responses. Do not store 5xx or validation errors.
- A cleanup job deletes expired keys.

### 5.5 Concurrency rules

- READ COMMITTED plus explicit row locks.
- Lock order, always: payment_intent row, then ledger accounts sorted by id ascending.
- Refund: lock the payment_intent row (FOR UPDATE), sum prior refunds, reject if prior refunds + new amount exceed the captured amount.
- Payout: lock the merchant's merchant_payable account row, check balance, insert entries, update balance.
- Confirm in three steps: (1) transaction: lock intent, validate state, set processing, commit; (2) call the fake processor with the intent id as reference; (3) transaction: lock intent, verify still processing, apply result, post ledger entries, write event, commit.
- Optimistic `version` column on payment_intents as a second safety net.

## 6. Database schema (PostgreSQL)

uuid primary keys (`gen_random_uuid()`) except `ledger_entries.id` (bigserial). All tables have `created_at timestamptz default now()`. timestamptz everywhere, UTC. Every merchant-owned table has merchant_id and every query filters by it.

- merchants: id, name, email (unique), password_hash, status, role (merchant or admin).
- api_keys: id, merchant_id, name, prefix (first 12 chars), key_hash (SHA-256 of full key), last4, last_used_at, revoked_at. Full key shown once.
- customers: id, merchant_id, email, name, metadata jsonb.
- payment_methods: id, merchant_id, customer_id (nullable), token (unique), brand, last4, exp_month, exp_year. Never the full number or CVC.
- payment_intents: id, merchant_id, customer_id, payment_method_id, amount bigint, currency, status, description, metadata jsonb, fee_amount bigint, net_amount bigint, failure_code, failure_message, processor_reference, version int, updated_at.
- ledger_accounts: id, merchant_id (null for system), code, type, currency, balance bigint. Unique (merchant_id, code, currency).
- ledger_transactions: id, type (capture, refund, payout, reversal), reference_type, reference_id, description, reverses_transaction_id, effective_at.
- ledger_entries: id bigserial, transaction_id, account_id, direction, amount bigint, currency, created_at.
- refunds: id, merchant_id, payment_intent_id, amount, reason, status.
- payouts: id, merchant_id, amount, currency, status (pending, paid), arrival_date.
- events: id, merchant_id, type, payload jsonb, created_at. Immutable.
- webhook_endpoints: id, merchant_id, url, secret (shown once), enabled_events text[], status.
- webhook_deliveries: id, event_id, endpoint_id, status (pending, succeeded, failed, dead), attempt_count, next_attempt_at, last_response_status, last_response_body (2 KB), last_error, locked_until.
- idempotency_keys: see 5.4.
- audit_log: id, merchant_id, actor, action, entity_type, entity_id, ip, request_id, created_at. Append-only.
- api_request_logs: id, merchant_id, request_id, method, path, status, duration_ms, created_at (7 days).

Indexes: (merchant_id, created_at desc) on payment_intents, customers, refunds, payouts, events; (status, next_attempt_at) on webhook_deliveries; (account_id) and (transaction_id) on ledger_entries; unique (merchant_id, key) on idempotency_keys.

## 7. Public API (`/v1`, JSON, `Authorization: Bearer sk_test_...`)

- Error shape: `{ "error": { "type", "code", "message", "param", "request_id" } }`. Types: invalid_request, authentication_error, idempotency_error, rate_limit_error, api_error, card_error.
- Every response has `X-Request-Id`.
- Cursor pagination: `limit` (1–100, default 10), `starting_after` (id). Response `{ data: [], has_more }`.
- Rate limit 100 req/min per API key with X-RateLimit-Limit, X-RateLimit-Remaining, Retry-After.

Endpoints:

- POST/GET `/v1/customers`, GET `/v1/customers/:id`.
- POST `/v1/payment_methods` `{ card: { number, exp_month, exp_year, cvc } }`: Luhn check, fake processor tokenizes, store only brand + last4, return `{ id, token, brand, last4 }`. Raw number never logged or persisted.
- POST `/v1/payment_intents` `{ amount, currency, customer?, payment_method?, description?, metadata? }`; GET `/:id`; GET list (status, customer, created[gte], created[lte]).
- POST `/v1/payment_intents/:id/confirm` `{ payment_method? }` (Idempotency-Key required).
- POST `/v1/payment_intents/:id/cancel`.
- POST `/v1/refunds` `{ payment_intent, amount?, reason? }` (default amount = remaining refundable; Idempotency-Key required); GET `/:id`; GET list.
- GET `/v1/balance` → `{ available: [{ amount, currency }] }`.
- GET `/v1/balance_transactions` (type, amount, fee, net, running balance, source id).
- POST `/v1/payouts` `{ amount, currency }` (Idempotency-Key required; 422 `insufficient_balance`); GET list. A job marks payouts paid after a simulated delay.
- POST/GET/PATCH/DELETE `/v1/webhook_endpoints`; POST `/v1/webhook_endpoints/:id/test`.
- GET `/v1/events`, `/v1/events/:id`.
- GET `/v1/webhook_endpoints/:id/deliveries`, POST `/v1/webhook_deliveries/:id/retry`.

Dashboard/internal (JWT): POST `/auth/register`, POST `/auth/login`, GET `/me`, GET/POST/DELETE `/dashboard/api-keys`, GET `/dashboard/overview` (30-day volume, success rate, totals), GET `/dashboard/api-logs`. Admin only: GET `/admin/trial-balance`, POST `/admin/reconciliation/run`, GET `/admin/reconciliation/runs`.

Health: GET `/health/live`, `/health/ready` (checks DB), `/metrics`.

## 8. Webhooks

- Events: payment_intent.succeeded, payment_intent.payment_failed, payment_intent.canceled, refund.created, payout.created, payout.paid, customer.created.
- When a business transaction commits it also inserts an `events` row and one `webhook_deliveries` row per subscribed endpoint, in the same transaction (transactional outbox).
- Worker loop every second: `SELECT ... FROM webhook_deliveries WHERE status IN ('pending','failed') AND next_attempt_at <= now() ORDER BY next_attempt_at LIMIT 20 FOR UPDATE SKIP LOCKED`, mark locked_until, then send.
- HTTP delivery: POST JSON, 5 s timeout, no redirects, success = any 2xx.
- Header `PayLedger-Signature: t=<unix>,v1=<hex>`, v1 = HMAC_SHA256(endpoint_secret, t + "." + raw_body). Provide a verification helper and README example that rejects timestamps older than 5 minutes and compares with `crypto.timingSafeEqual`.
- Retries: 10s, 1m, 5m, 30m, 2h, 6h, 24h, each ±20% jitter; after the 7th failed retry mark dead.
- At-least-once, possibly out of order; payload includes id and created so receivers can dedupe. Document this.
- SSRF: only http/https; in production resolve the hostname and block private, loopback and link-local ranges (10/8, 172.16/12, 192.168/16, 127/8, 169.254/16, ::1, fc00::/7, fe80::/10), re-check at send time. localhost only when NODE_ENV=development.
- Dashboard shows every delivery with attempt count, response status, truncated body, next retry time, and a Resend button.

---

## 9. Background jobs, recovery and reconciliation _(written during the build)_

All jobs run in the worker process (or inside the API with `WORKER_MODE=embedded`). Periodic jobs take a Postgres **advisory lock** (`pg_try_advisory_lock`) so that if several workers run, each periodic job runs in only one of them at a time. The webhook job does not need it because `SKIP LOCKED` already shares work safely.

| Job                    | Interval         | What it does                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| webhook-delivery       | 1 s              | Section 8.                                                                                                                                                                                                                                                                                                                                                                                                             |
| stuck-payment-recovery | 30 s             | Finds intents in `processing` whose `updated_at` is older than 60 s (a crash between confirm steps 1 and 3). Asks the fake processor for the charge by reference (the intent id). If the processor has a result, applies it exactly as step 3 would. If the processor never saw the charge, moves the intent to `requires_payment_method` with `failure_code = processing_error` (system transition `recover_unseen`). |
| payout-settlement      | 10 s             | Marks `pending` payouts older than `PAYOUT_DELAY_SECONDS` (default 30) as `paid`, emits `payout.paid`.                                                                                                                                                                                                                                                                                                                 |
| idempotency-cleanup    | 1 h              | Deletes expired idempotency keys.                                                                                                                                                                                                                                                                                                                                                                                      |
| api-log-cleanup        | 1 h              | Deletes `api_request_logs` older than 7 days.                                                                                                                                                                                                                                                                                                                                                                          |
| reconciliation         | 24 h + on demand | Runs the checks below and stores a `reconciliation_runs` row.                                                                                                                                                                                                                                                                                                                                                          |

**Fake processor.** It behaves like an external system: its own tables (`processor_cards`, `processor_charges`) that the rest of the app never reads directly, idempotent on the charge reference (charging the same intent twice returns the first result, never a second charge), and a configurable artificial latency. Deterministic test cards:

| Number                      | Result                                                                   |
| --------------------------- | ------------------------------------------------------------------------ |
| 4242 4242 4242 4242         | approved (visa)                                                          |
| 5555 5555 5555 4444         | approved (mastercard)                                                    |
| 4000 0000 0000 0002         | declined `card_declined`                                                 |
| 4000 0000 0000 9995         | declined `insufficient_funds`                                            |
| 4000 0000 0000 0069         | declined `expired_card`                                                  |
| 4000 0000 0000 0119         | processor error (5xx-like) — intent is left in `processing` for recovery |
| any other Luhn-valid number | approved, brand from the first digit                                     |

**Reconciliation checks** (each reported pass/fail with details): (1) every ledger transaction balances; (2) total debits = total credits per currency; (3) every cached account balance = balance recomputed from entries; (4) assets = liabilities + revenue + equity − expenses per currency; (5) every `succeeded` intent has exactly one capture transaction for its amount and no other intent has one; (6) per intent, refunds ≤ captured and every refund has a ledger transaction; (7) every payout has a ledger transaction. Table `reconciliation_runs`: id, status (passed, failed), checks jsonb, started_at, finished_at, triggered_by.

## 10. Security

- Passwords: argon2id. Dashboard JWT: HS256, 15-minute access token, secret from env. No refresh tokens (re-login) — future work.
- API keys: `sk_test_` + 32 random bytes (base62). SHA-256 stored, prefix and last4 for display, revocable, `last_used_at` updated at most once a minute.
- Tenant isolation: every query is scoped by merchant_id; another merchant's object is a 404 (not 403, so ids cannot be probed). Tests prove it for every resource.
- Card data: number and CVC are never logged (pino redaction on `card.number`, `card.cvc`, `*.password`, `authorization`) and never stored; the API request log stores method, path, status and duration only.
- Rate limit: fixed 60-second window per API key, in memory (single API instance). Documented as a limitation; a Postgres or Redis counter is the multi-instance answer.
- HTTP: helmet, CORS limited to the dashboard origin, JSON body limit 100 KB.
- Secrets via env (`.env.example` committed, `.env` never). Webhook endpoint secrets `whsec_…` shown once.
- Webhook SSRF protection as in Section 8.

## 11. Observability and audit

- pino JSON logs; every line carries `request_id` (from `X-Request-Id` if sent and valid, else generated).
- `/metrics` (prom-client): HTTP request duration histogram by route and status; `payledger_payments_total{status}`; `payledger_webhook_deliveries_total{result}`; `payledger_reconciliation_last_status` gauge (1 = passed); default Node metrics.
- Audit log (append-only, same trigger as the ledger): login, api_key.created/revoked, webhook_endpoint.created/updated/deleted, refund.created, payout.created, reconciliation.run.
- `api_request_logs` row for every `/v1` request (powers the dashboard API logs page).

## 12. Dashboard (React)

Always-visible banner: **"TEST MODE: no real money moves"**.

- Login / Register.
- Overview: available balance per currency, 30-day volume chart, success rate, totals.
- Payments: list with status filter; detail page with timeline (events), ledger entries, and Refund (full or partial).
- Customers: list and detail.
- Balance: balance transactions with running balance; Create payout.
- Developers: API keys (create — key shown once — and revoke); Webhooks (endpoints, enabled events, deliveries with attempts/status/body/next retry, Resend, Send test event); Events; API logs.
- Admin (role admin): trial balance, reconciliation runs with per-check results, Run now.
- "Create test payment" button (Payments page): calls a dashboard-only endpoint that creates and confirms a payment with a chosen test card for the logged-in merchant, so a demo needs no curl. (Demo convenience, recorded in DECISIONS.md.)

## 13. Testing strategy

- Unit: Money (fee, rounding, bounds), currency table, state machine (every status × action), Luhn, card brand, webhook signature + verification helper, retry schedule with jitter bounds, SSRF IP classification, canonical JSON hashing.
- Integration (real Postgres, separate test database, migrations applied once per run, tables truncated between tests): ledger posting and DB triggers (UPDATE/DELETE rejected; unbalanced transaction rejected at COMMIT; app role cannot UPDATE), idempotency (replay, reuse 422, in-progress 409), tenant isolation, every endpoint via Supertest.
- Concurrency (real Postgres): 100 parallel confirms with the same Idempotency-Key → exactly one charge; 100 parallel confirms with different keys on one intent → one charge, the rest 409; 50 parallel partial refunds → total never above captured; 50 parallel payouts → balance never below zero; deadlock-free under mixed load.
- Property-based (fast-check): random sequences of captures/refunds/payouts keep all reconciliation invariants.
- E2E: full flow — register, key, customer, card, intent, confirm, webhook received and signature verified, refund, payout, reconciliation passes.
- Load: k6 script — sustained confirms, report p95 latency and zero ledger imbalance afterwards.
- Coverage goal ≥ 80% lines on money, ledger, idempotency, payment-intents.
- Local note: the owner's machine has no Docker, so integration tests use a real local PostgreSQL test database (`DATABASE_URL_TEST`); CI uses a `postgres:16` service container. Testcontainers support can be switched on where Docker exists (`TEST_DB=testcontainers`).

## 14. CI and tooling

- GitHub Actions on push/PR: `npm ci`; lint; typecheck; unit + integration + concurrency tests against a `postgres:16` service; build api and web; build Docker images.
- Husky pre-commit: lint-staged (eslint + prettier on staged files) and typecheck.
- Node 20 in CI and Docker (local development also works on newer Node).

## 15. Docker and deployment

- `apps/api/Dockerfile`: multi-stage (deps → build → slim runtime, non-root user); one image runs `node dist/main.js` (API) or `node dist/worker.js` (worker).
- `apps/web/Dockerfile`: build with Vite, serve with nginx.
- `docker-compose.yml`: postgres:16, api, worker, web; a one-shot `migrate` service running migrations as the owner role and creating the restricted app role.
- Live demo (free tier): API with `WORKER_MODE=embedded` on Render/Railway/Fly, managed Postgres (e.g. Neon), dashboard on a static host. A seed script creates a demo merchant with fake data. Account creation and deployment need the owner's approval.

## 16. Documentation

- README: headline, TEST MODE notice, architecture diagram (Mermaid), quickstart (local and Docker), curl walkthrough, webhook verification example, key design decisions, testing summary, limitations and future work.
- `docs/DECISIONS.md`, `docs/phase-notes/phase-N.md`, `docs/INTERVIEW.md` (a 2-minute talk track, a whiteboard walkthrough of a payment, and the hardest questions with answers).
- Swagger at `/docs` with examples and error shapes.

## 17. Phases and acceptance checks

| Phase                         | Builds                                                                                                                                                                                                                                            | Acceptance checks                                                                                                                                                                                      |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 0 Scaffold                    | npm workspaces (`apps/api`, `apps/web`), strict TS, Nest app with config, pino, request-id, error filter, `/health/live`, `/health/ready`; web placeholder with TEST MODE banner; ESLint, Prettier, Husky; CI skeleton; README stub; DECISIONS.md | lint + typecheck pass; health endpoints tested; app boots against the local DB                                                                                                                         |
| 1 Money + ledger              | `Money` value object and currency table; migrations for ledger tables, triggers, deferred balance check, owner/app roles and grants; `LedgerService.post()` with lock ordering and balance updates; `reverse()`; trial balance query              | unit tests for Money; integration tests: balanced post works, unbalanced rejected at commit, UPDATE/DELETE rejected by trigger and by grants, balances match recomputed sums, worked examples from 5.2 |
| 2 Merchants + auth            | merchants, register/login (argon2, JWT), API keys (create/list/revoke, hashed), API-key guard, error shape, cursor pagination helper, rate limit, audit log (append-only), api request logs                                                       | auth tests; revoked key rejected; tenant isolation test helper; rate-limit test; audit rows written                                                                                                    |
| 3 Payments                    | customers, fake processor, payment methods (Luhn, tokenization, redaction), payment intents (state machine, three-step confirm, capture posting, version column), events table + outbox rows                                                      | state machine matrix test; every test card behaves as specified; capture posts the 5.2 entries; card number never in logs or DB                                                                        |
| 4 Idempotency                 | idempotency table, interceptor/service, required on confirm/refund/payout, cleanup job                                                                                                                                                            | replay returns same body + header; reuse with different body 422; in-progress 409; 100 parallel confirms with one key → one charge                                                                     |
| 5 Refunds + payouts + balance | refunds (full/partial, default remaining), payouts (balance check under lock), balance, balance transactions, payout-settlement job                                                                                                               | parallel refund and payout tests; negative balance only via refunds; balance transactions running balance correct                                                                                      |
| 6 Webhooks                    | endpoints CRUD with secret, outbox deliveries, worker (SKIP LOCKED), signing + verify helper, retries with jitter, dead letters, manual retry, test event, SSRF guard                                                                             | delivery to a local test server verified with the helper; retry schedule test; two workers never double-send; SSRF blocked                                                                             |
| 7 Reliability                 | stuck-payment recovery, reconciliation runs + admin endpoints, advisory-locked scheduler, metrics, property-based tests                                                                                                                           | crash-between-steps test recovers; reconciliation passes on a busy ledger and fails on a tampered one; property tests pass                                                                             |
| 8 Dashboard                   | all pages in Section 12                                                                                                                                                                                                                           | manual walkthrough with screenshots; build passes; TEST MODE banner on every page                                                                                                                      |
| 9 Ship                        | k6 load test, Dockerfiles + compose, final CI, README, INTERVIEW.md, seed script, deployment (with approval)                                                                                                                                      | CI green; `docker compose up` documented; load test report; live demo URL (if approved)                                                                                                                |
