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
