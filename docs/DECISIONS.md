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
