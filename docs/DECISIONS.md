# Architecture decision log

Each entry: context, options considered, decision, why, trade-off. Newest at the bottom.

---

## D-001 Versions: NestJS 11, TypeORM 0.3, TypeScript 5.8, Jest 29, Node 24 (Phase 0)

- **Context.** The spec names Node 20 and NestJS. At build time (Dec 2026) Node 20 is past end of life (April 2026), NestJS 12 is ESM-only, and TypeORM 1.x is new.
- **Options.** (a) Latest everything (Nest 12 ESM, TypeORM 1, TS 6, Jest 30). (b) The mature CommonJS line: Nest 11, TypeORM 0.3, TS 5.8, Jest 29, on a supported Node LTS.
- **Decision.** (b), with Node 24 LTS in CI and Docker; `engines` says `>=20`.
- **Why.** Jest, ts-node and ts-jest work with CommonJS without experimental flags; TypeORM 0.3 is what the owner already knows; most docs and interview questions refer to these versions. Node 20 no longer gets security fixes.
- **Trade-off.** A move to Nest 12 / ESM later is a mechanical upgrade we postpone.

## D-002 Integration tests use a real local Postgres database, not Testcontainers (Phase 0)

- **Context.** The spec asks for Testcontainers (a throwaway Postgres in Docker). The development machine has no Docker.
- **Options.** (a) Mock the database. (b) In-memory substitute (pg-mem). (c) A real local Postgres with a dedicated test database. (d) Install Docker.
- **Decision.** (c) locally (`payledger_test`, `DATABASE_URL_TEST`); CI uses a `postgres:16` service container, which is the same idea as Testcontainers.
- **Why.** The whole correctness story (row locks, deferred constraint triggers, grants) only exists in real Postgres. Mocks and pg-mem would test our assumptions, not the database.
- **Trade-off.** Tests share one database, so integration tests run one file at a time (`--runInBand`) and clean tables between tests. Local Postgres is 18; CI is 16 — both support everything we use.

## D-003 Two database roles: owner and application (Phase 0)

- **Context.** Section 5.2 requires that the application role cannot UPDATE or DELETE ledger rows.
- **Decision.** `payledger_owner` owns the schema and runs migrations; `payledger_app` is what the API uses. A baseline migration gives the app role SELECT/INSERT/UPDATE/DELETE on new tables by default and never CREATE; ledger and audit migrations then revoke UPDATE/DELETE on those tables.
- **Why.** Defence in depth: even a bug or an injected query in the app cannot rewrite money history.
- **Trade-off.** One more connection string (`DATABASE_OWNER_URL`) to manage, and the role names are fixed in migrations.

## D-004 Sections 9–17 of the spec written during the build (Phase 0)

- **Context.** The specification arrived with sections 0–8 only; 9–17 (jobs, security, observability, dashboard, testing, CI, deployment, docs, phases) were missing. The owner chose to have them written rather than supply them.
- **Decision.** Written in `docs/SPEC.md`, consistent with 0–8. Notable defaults chosen there: fake processor test cards (incl. one that leaves a payment in `processing` to exercise recovery), advisory-locked periodic jobs, in-memory rate limiting, 15-minute JWT with no refresh token, a dashboard-only "Create test payment" button for demos.

## D-005 Request ids: accept a safe client id, otherwise generate (Phase 0)

- **Decision.** `X-Request-Id` from the client is reused only if it matches `[A-Za-z0-9_-]{8,64}`; otherwise `req_<24 hex>`. Always echoed back and included in every error body.
- **Why.** Lets a client correlate across systems without letting it inject newlines or huge strings into our logs.

## D-006 Our own JSON body parser wrapper (Phase 0)

- **Context.** Nest converts a JSON syntax error into a generic `BadRequestException`, so the client could not tell broken JSON from a wrong field.
- **Decision.** `common/json-body.ts` wraps Express's parser (100 KB limit) and turns its errors into `invalid_json` (400) and `payload_too_large` (413) before Nest sees them.

## D-007 Cached balances updated by the service, checked by the database (Phase 1)

- **Context.** Reading a balance by summing every entry gets slower as history grows. A cached `balance` column is fast but can drift from the entries.
- **Options.** (a) Always sum entries. (b) A trigger on `ledger_entries` that updates the account. (c) The ledger service updates the balance in the same transaction as the entries.
- **Decision.** (c), plus a reconciliation check (`accountsWithWrongBalance`) that recomputes every balance from entries.
- **Why.** The service already holds the account row locks, so the update is cheap and explicit in one readable place. A hidden trigger would be harder to explain and test. Drift, if it ever happened, is caught by reconciliation (Phase 7) and by the integration tests.
- **Trade-off.** Anyone writing to `ledger_entries` without the service would leave balances stale; the app role can only reach the ledger through the service, and reconciliation flags it.

## D-008 `UNIQUE NULLS NOT DISTINCT` for account identity (Phase 1)

- **Context.** System accounts have `merchant_id = NULL`. In a normal unique index `NULL <> NULL`, so two `platform_cash/usd` accounts could be created by two racing requests.
- **Decision.** One constraint `UNIQUE NULLS NOT DISTINCT (merchant_id, code, currency)` (PostgreSQL 15+) plus `INSERT ... ON CONFLICT DO NOTHING` for lazy creation.
- **Why.** One rule for system and merchant accounts; the race test creates `platform_cash/jpy` from ten transactions at once and exactly one row exists.

## D-009 Balance enforced by a DEFERRED constraint trigger (Phase 1)

- **Context.** "Debits equal credits" is a property of a whole transaction, not of a single row, so a CHECK constraint cannot express it. Rows are inserted one at a time, so a normal trigger would see a half-written transaction.
- **Decision.** A `CONSTRAINT TRIGGER ... DEFERRABLE INITIALLY DEFERRED` on both `ledger_entries` and `ledger_transactions` that, at COMMIT, requires ≥2 entries, equal debits and credits, one currency, and accounts of that currency.
- **Why.** The last line of defence is in the database: even raw SQL that bypasses the service cannot commit an unbalanced or empty transaction. The service also checks first (`assertBalanced`) so our own bugs get a clear message.
- **Trade-off.** The check runs once per entry row at COMMIT (re-reading the transaction's few entries); cheap at this scale.

## D-010 Lock accounts in ascending id order (Phase 1)

- **Context.** Two postings touching the same two accounts in opposite order (A then B, B then A) can deadlock.
- **Decision.** `post()` locks all touched accounts in one `SELECT ... WHERE id = ANY($1) ORDER BY id FOR UPDATE`, and updates them in the same order.
- **Why.** A single global lock order makes a deadlock cycle impossible; contending postings simply queue. The test runs 40 parallel postings, half listing the accounts in reverse order, with no deadlock and no lost update.
- **Note.** Transactions use READ COMMITTED: row locks give the correctness we need, and SERIALIZABLE would add retry loops for no benefit here.

## D-011 API keys hashed with SHA-256, passwords with argon2id (Phase 2)

- **Decision.** Passwords: argon2id (`@node-rs/argon2`, prebuilt binaries, no install scripts). API keys: SHA-256, looked up by hash.
- **Why.** A password is low-entropy and human-chosen, so it needs a slow, memory-hard hash. An API key is 256 random bits; nobody can brute-force that, so a fast hash is safe and lets every API request find its key with one indexed lookup. A slow hash on every API call would cost ~50 ms of CPU per request for no gain.

## D-012 Dashboard JWT re-checks the merchant on every request (Phase 2)

- **Decision.** The JWT (HS256, 15 min, no refresh token) carries only the merchant id and role; the guard re-reads the merchant row and refuses disabled accounts. Admin checks use the role from the database row, not the token.
- **Why.** Disabling an account or removing admin takes effect at once instead of after up to 15 minutes. The cost is one primary-key lookup per dashboard request.

## D-013 A malformed id is a 404, cross-tenant ids are 404 (Phase 2)

- **Decision.** `IdParam` turns a non-uuid `:id` into the same 404 `resource_missing` as an unknown id, and every lookup filters by `merchant_id`, so another merchant's object is also a 404. A foreign `starting_after` cursor is a 400.
- **Why.** A client can never tell "exists but not yours" from "does not exist", so ids cannot be probed, and a malformed value never reaches a uuid cast in SQL (which would be a 500).

## D-014 Small additions to the public API (Phase 2)

- `GET /v1/account` — returns the merchant behind the API key. Not in the original endpoint list; added so a developer can check a key works, and so auth, rate limit and request logs could be tested before payments existed.
- `scripts/make-admin.ts` — registration never creates admins; promoting needs database access.
- `merchant.registered` audit action, in addition to the list in Section 11.

## D-015 API request log written after the response (Phase 2)

- **Decision.** An Express middleware on `/v1` inserts the `api_request_logs` row on the response's `finish` event, fire-and-forget. Only method, path (no query string), status and duration are stored.
- **Why.** Logging adds no latency and a logging failure never fails a payment request. Query strings can carry emails or other data that does not belong in a log table.
- **Trade-off.** A crash right after a response can lose that one log row; acceptable for an operational log (it is not the audit log, which is written inside the business transaction).

## D-016 One processor reference per confirm attempt, not the intent id (Phase 3)

- **Context.** Section 5.5 says to call the processor "with the intent id as reference", and the processor is idempotent on the reference. A test showed the consequence: after a decline, a retry with a good card returned the stored decline, because the processor had already answered for that reference.
- **Decision.** Step 1 of confirm generates `att_<random>` and saves it in `payment_intents.processor_reference` **before** the processor is called. The processor is idempotent on that.
- **Why.** Retrying the _same_ attempt (a network retry, or crash recovery reading the saved reference) can never charge twice, while a _new_ attempt after a decline is a new charge. This is the same distinction a real processor makes between a retried request and a new charge.

## D-017 Declines return 200 with the intent, not a 402 (Phase 3)

- **Decision.** `POST /confirm` that ends in a decline returns 200 and the intent in `requires_payment_method` with `last_payment_error { code, message }`. Invalid card _input_ (Luhn, expiry) on `POST /v1/payment_methods` is a 402 `card_error`.
- **Why.** The request itself succeeded: the intent moved to a well-defined state the client must look at anyway. One response shape for every confirm outcome (succeeded, declined, processing) keeps client code simple and is easy to store for idempotent replay. Stripe returns 402 here; the trade-off is documented.

## D-018 Processor errors leave the intent in `processing` (Phase 3)

- **Decision.** If the processor call throws (test card `…0119`, a timeout, a crash), confirm returns 200 with `status: processing` and posts nothing. The recovery job (Phase 7) asks the processor what happened, using the saved reference.
- **Why.** After a timeout we do not know whether the card was charged. Marking it failed could lose a real charge; marking it succeeded could invent money. Only the processor knows, so we ask it.

## D-019 Fake processor lives in the same database, behind a service (Phase 3)

- **Decision.** `processor_cards` and `processor_charges` are tables the rest of the app never queries; only `FakeProcessorService` touches them, with its own statements (never inside our transactions).
- **Why.** It behaves like an external system (separate commits, idempotent API, latency) without running a second service. Swapping in a real HTTP client later changes one class.

## D-020 Idempotency claimed inside the business transaction (Phase 4)

- **Decision.** `INSERT ... ON CONFLICT DO NOTHING` on `(merchant_id, key)` runs in the same transaction as the business write, and the response is stored before COMMIT. For confirm (three transactions) the key is claimed in step 1 and completed in step 3.
- **Why.** Key and effect commit together, so there is no window where the payment happened but the key does not record it (or the reverse). A concurrent request with the same key blocks on the uncommitted key row and then sees the committed result, so it replays instead of running twice.
- **What is stored.** 2xx and business-rule 4xx (e.g. 409 wrong state, 404). Not 5xx (the client should retry) and not validation errors (the pipe rejects them before the key is touched, so the client can fix the body and reuse the key).
- **Business errors.** The business transaction rolls back together with the claim, so the error is written under the key in a second, short transaction.

## D-021 Abandoned in-progress keys are taken over after 60 s (Phase 4)

- **Context.** For confirm, the key is committed as `in_progress` in step 1. If the process dies before step 3, the key would answer 409 `request_in_progress` for 24 hours.
- **Decision.** A key still `in_progress` after 60 s, for the _same_ request hash, may be claimed again. Expired keys (24 h) may be reused for anything.
- **Why safe.** Re-running confirm is protected by the payment intent's own state machine and row lock: the intent is already `processing` or finished, so the re-run gets a clear 409 or the finished state instead of a second charge. The idempotency layer is a convenience on top of that, not the only guard.

## D-022 Query parameters with brackets kept flat (Phase 4)

- **Decision.** Express 5's simple query parser is kept; `created[gte]` is a flat key validated by the DTO.
- **Why.** The extended parser builds nested objects from query strings (`a[b][c]=1`), a known prototype-pollution and type-confusion surface, for one filter that does not need it.

## D-023 Payouts lock every account they will touch, in id order, before reading the balance (Phase 5)

- **Context.** Section 5.5 says "lock the merchant's merchant_payable row, check balance". But the posting also touches `platform_cash`. If a payout locked `merchant_payable` first and then `platform_cash`, while a capture locked them in id order (`platform_cash` first, if its id is lower), each could hold the row the other needs: a deadlock.
- **Decision.** `LedgerService.lockAccounts()` locks both accounts in ascending id order and returns the balance read under the lock. `post()` then locks again, which is a no-op for rows already held.
- **Why.** One global lock order for every code path. The mixed-load test (captures, refunds and payouts for one merchant, in parallel) finishes with no deadlock errors.

## D-024 Refund rules (Phase 5)

- Only `succeeded` payments are refundable (409 `payment_intent_not_refundable`); fully refunded → 409 `charge_already_refunded`; more than what is left → 400 `amount_too_large`.
- Fees are not returned (as with Stripe): the merchant bears the full refunded amount, so its balance can go negative. Payouts can never make it negative (422 `insufficient_balance`).
- Refunds are synchronous and always `succeeded` in test mode (the processor has no refund failure cases).

## D-025 Balance transactions are computed from ledger entries (Phase 5)

- **Decision.** `GET /v1/balance_transactions` is a query over the merchant's `merchant_payable` entries, with the running balance from a window function (`sum(...) OVER (ORDER BY entry id)`), computed before the page is cut. Ids are `bt_<entry id>`.
- **Why.** No second copy of the data that could drift from the ledger. Entry ids are a bigserial, so they are a natural, strictly increasing cursor.

## D-026 Webhooks: outbox rows via an emit hook (Phase 6)

- **Decision.** `EventsService.emit()` runs registered hooks inside the caller's transaction; the webhooks module registers one that inserts a `webhook_deliveries` row per subscribed, enabled endpoint. A unique `(event_id, endpoint_id)` stops duplicates.
- **Why.** The transactional outbox without a circular dependency between events and webhooks. If the payment rolls back, so do its event and deliveries (tested with a refused refund).

## D-027 SSRF: checked on save AND on every connection (Phase 6)

- **Decision.** On save: http/https only, no credentials, no localhost/`.local`, no private IP literals (unless `NODE_ENV=development`). On send: the HTTP client uses our own DNS lookup that refuses private, loopback, link-local, CGNAT and IPv4-mapped private addresses, so the address we connect to is the address we checked. Redirects are never followed.
- **Why.** Checking only at save time is defeated by DNS rebinding (the name resolves to a public IP when saved and to 169.254.169.254 later) and by redirects. Validating inside the connection's lookup closes the time-of-check/time-of-use gap.
- **Trade-off.** Endpoint secrets are stored in plain text because HMAC signing needs them; encrypting them with a key from a secrets manager is listed as future work.

## D-028 Webhook worker claims with SKIP LOCKED plus a lease (Phase 6)

- **Decision.** One short transaction selects due rows `FOR UPDATE OF d SKIP LOCKED`, sets `locked_until = now() + 60 s`, and commits; HTTP calls happen after, with no transaction open; results are written one row at a time.
- **Why.** Two workers skip each other's rows, so a delivery is never sent by both (tested with two concurrent passes over 30 deliveries). The lease covers the time between the claim and the result; if a worker dies mid-send, the lease expires and another worker retries — at-least-once delivery.

## D-029 Job scheduler: loops with advisory locks, embedded or separate (Phase 6)

- **Decision.** `JobScheduler` runs each job in its own loop (run, then sleep), so runs never overlap. Exclusive jobs take `pg_try_advisory_lock(hashtext('payledger:<job>'))` on a dedicated connection and skip the run if another worker holds it. `worker.ts` starts it; `main.ts` starts it too when `WORKER_MODE=embedded` (single free-tier instance).
- **Why.** No extra infrastructure (no Redis, no cron); the database we already have coordinates the workers. Moved from Phase 7 to Phase 6 because webhooks need a running loop.

## D-030 Recovery reuses confirm's step 3 (Phase 7)

- **Decision.** `RecoveryService` finds intents `processing` for more than 60 s, asks the processor for the saved attempt reference, and calls the same `applyProcessorResult()` (or `markUnseen()`) that confirm uses, inside a transaction that locks the intent.
- **Why.** One code path for "apply a processor result", so recovery cannot drift from the normal flow. Because it locks the intent and checks it is still `processing`, recovery racing a late step 3 (or another recovery) changes nothing the second time — tested with three concurrent recoveries → one capture.

## D-031 Reconciliation in one REPEATABLE READ snapshot (Phase 7)

- **Decision.** All seven checks run in one `REPEATABLE READ` transaction; each check is a query that returns the ids of wrong things (up to 5 kept as examples). Runs are stored in `reconciliation_runs` and exposed to admins.
- **Why.** Under READ COMMITTED each query would see a different moment; a payment committing between "sum debits" and "sum credits" would look like an error. A single snapshot makes the checks consistent with each other while payments continue.

## D-032 Metrics registry per app; route patterns as labels (Phase 7)

- **Decision.** `prom-client` with a registry owned by `MetricsService` (not the global one); HTTP histogram labelled by route pattern (`/v1/payment_intents/:id/confirm`), never by the real path. Payment outcomes are counted after COMMIT.
- **Why.** Several Nest apps in one test process would collide on the global registry. Real paths contain ids, which would create one time series per payment and overwhelm Prometheus (cardinality explosion).
- **Note.** `/metrics` has no auth and contains no merchant data; in production it should be reachable from the internal network only.

## D-033 The dashboard reads /v1 with its session token (Phase 8)

- **Decision.** `ApiAuthGuard` accepts either a secret key (`sk_test_…`) or a dashboard JWT. With a JWT the request is authenticated as that merchant (`via: 'dashboard'`), skips the API-key rate limit and is not written to API logs. Dashboard-only data (overview numbers, ledger lines of a payment, test payments) lives under `/dashboard/*`.
- **Why.** The dashboard shows exactly what the public API returns, with no second copy of the payments, refunds, webhooks or events logic. API logs stay a record of the merchant's own integration, not of clicks in the dashboard.

## D-034 Session token in sessionStorage; no refresh token (Phase 8)

- **Decision.** The 15-minute access token is kept in `sessionStorage`; a 401 from any call logs the user out. There is no refresh token.
- **Why.** `sessionStorage` is per tab and cleared when the tab closes, so a token does not outlive the session. XSS could still read it; httpOnly cookies would avoid that but need CSRF protection, which is more than a test-mode demo needs. Listed as a limitation in the README.

## D-035 "Create test payment" in the dashboard (Phase 8)

- **Decision.** `POST /dashboard/test-payment` takes an amount, a currency and one of the published test cards, then runs the normal tokenize → create → confirm services for the logged-in merchant. It takes no idempotency key: every click is meant to be a new payment.
- **Why.** A visitor can watch a payment move through the ledger, events and webhooks without writing code. It goes through the same services as the API, so the demo cannot show behaviour the API does not have.

## D-036 Dashboard routes never share a prefix with the API (Phase 8)

- **Decision.** The admin page is served at `/platform`, not `/admin`.
- **Why.** The dev server (and nginx in production) forwards `/v1`, `/auth`, `/me`, `/dashboard` and `/admin` to the API. A page at `/admin` worked when reached by clicking, but a reload sent the browser to the API and showed JSON. Found during the manual walkthrough.

## D-037 One API image for api, worker, migrate and seed; Node 24; nginx in front of the dashboard (Phase 9)

- **Decision.** `apps/api/Dockerfile` is multi-stage (all deps → compile → production deps → slim runtime as the `node` user) and the same image runs four ways: `node dist/main.js`, `node dist/worker.js`, `node dist/database/run-migrations.js` (one-shot, owner role) and `node dist/database/seed.js`. The dashboard image is Vite output served by `nginx-unprivileged`, which proxies the API paths to the `api` container, so the browser talks to one origin. Postgres roles are created by `docker/postgres/init-roles.sh` (the same roles as `db:setup`). Node 24 instead of the spec's Node 20.
- **Why.** One image means the code that migrates, serves and runs jobs is identical. Node 20 reached end of life in April 2026; 24 is the current LTS and what CI already used. Same-origin through nginx removes CORS setup in Docker.
- **Note.** The owner's machine has no Docker, so the images are built and the stack is smoke-tested in CI (`docker` job). Locally, each step was run without containers: a production-only `npm ci`, migrations from zero on a fresh database, `NODE_ENV=production node dist/main.js`, the seed, the web build with `--ignore-scripts`, and the init script's SQL expansion.

## D-038 Idempotent responses stored as `json`, not `jsonb` (Phase 9)

- **Decision.** Migration `IdempotencyExactReplay` changes `idempotency_keys.response_body` to `json`.
- **Why.** `jsonb` re-orders object keys, so a replay carried the same data in a different order. A client comparing or hashing raw responses would see a difference. `json` stores the text as written, so a replay is byte-for-byte the original; the integration test now compares `res.text`. Found by the load test's replay check.

## D-039 Load test in plain Node instead of k6 (Phase 9)

- **Decision.** `load/load-test.mjs` uses only Node's built-in `fetch`. Besides latency percentiles it checks money: balance = sum of nets, one winner in a 50-way confirm race, byte-identical replays, reconciliation passes. CI runs a 15-second version against the built server.
- **Why.** Anyone with Node can run it (k6 is not installed on the owner's machine), and a load test for a payments system should fail on wrong money, not only on slow responses.

## D-040 Demo data through the public API, all "now" (Phase 9)

- **Decision.** `seed.ts` is an HTTP client: it registers the demo merchant, creates a key, then uses `/v1` like a merchant's server. It does not backdate anything.
- **Why.** Every seeded row went through validation, the ledger, events and webhooks, so the demo cannot contain states the API could not produce. Backdating would mean editing timestamps on an append-only ledger, which the database refuses on purpose; the chart therefore starts with one bar on the day of seeding.

## D-041 Cross-cutting OpenAPI details in one file (Phase 9)

- **Decision.** `src/openapi.ts` builds the document: DTOs and controllers describe their own fields, and a post-processing step adds what is the same everywhere: the error schema and the errors each operation can return, the `Idempotency-Key` header (required on confirm, refunds and payouts), and a summary per operation. An integration test pins these.
- **Why.** Repeating six `@ApiResponse` decorators on ~40 handlers would bury the code and drift. One table is easy to review against the real behaviour, and the test fails if a new `/v1` route forgets the auth error.

## D-042 Proxy trust is a number of hops, off by default (Phase 9)

- **Decision.** `TRUST_PROXY_HOPS` (default 0) sets Express `trust proxy` to that number; Docker sets 1 (nginx).
- **Why.** Behind a proxy every request would come from the proxy's IP, so audit logs would be useless. `trust proxy = true` would let any client forge `X-Forwarded-For`; a hop count trusts only the proxies that are really there.

## D-043 Hosting: Render (API + static dashboard) and Neon, migrations run locally

- **Decision.** `render.yaml` deploys the API image as a free web service with `WORKER_MODE=embedded`, and the dashboard as a static site built with `VITE_API_URL` set to the API's public URL. The database is Neon's free Postgres on its direct (non-pooler) host. Render holds only the app role's URL; migrations run from the developer's machine as the owner.
- **Why.** Both are free without a card expiry, and a Blueprint makes the setup reviewable in the repo. A free plan has no background workers, so the jobs run in the API process (the advisory-lock scheduler already allows that). The pooler would break session advisory locks. Keeping the owner role off the server keeps the rule that the running API cannot update or delete ledger rows. For the same reason the app role is created with SQL: roles made in the Neon console join `neon_superuser`. The cost: a sleeping free service takes about a minute to wake, and the dashboard calls the API cross-origin, so CORS must allow exactly the dashboard's URL.
