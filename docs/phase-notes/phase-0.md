# Phase 0: Scaffold

## What was built

- **Monorepo** with npm workspaces: `apps/api` (NestJS) and `apps/web` (React + Vite + Tailwind). One `npm install` at the root installs both.
- **API skeleton**
  - `config/env.ts` — reads and validates every setting once at start-up. A missing `DATABASE_URL` or a short production `JWT_SECRET` stops the app immediately instead of failing later in a request.
  - `common/request-id.ts` — every request gets an id (`X-Request-Id`), echoed in the response, in every log line and in every error body.
  - `common/errors/` — one error shape for the whole API: `{ error: { type, code, message, param, request_id } }`. Unexpected errors become a 500 `api_error` whose message never leaks internals.
  - `common/validation.ts` — rejects unknown fields (`ammount` is a 400, not ignored), never converts `"100"` into `100`, and reports nested fields as `card.number`.
  - `common/json-body.ts` — 100 KB body limit; broken JSON gives `invalid_json`.
  - `common/logging.ts` — pino structured logs with card numbers, CVCs, passwords and auth headers redacted.
  - `health/` — `/health/live` (process up) and `/health/ready` (database answers).
  - `bootstrap.ts` — the one function that configures the HTTP pipeline, used by both the real server and the tests, so tests exercise exactly what production runs.
  - Swagger at `/docs`; `worker.ts` entry point (jobs arrive from Phase 4).
- **Database**: two roles (`payledger_owner` runs migrations, `payledger_app` runs the API), two databases (dev, test), a baseline migration with default privileges, and a migration runner that uses the owner role.
- **Web**: placeholder page with the permanent **TEST MODE: no real money moves** banner.
- **Tooling**: ESLint (flat config, `no-explicit-any` as an error), Prettier, Husky pre-commit (lint-staged + typecheck), GitHub Actions CI with a real `postgres:16` service.

## Tests (all passing)

- Unit (11): config validation, error mapping (including "never leak internal messages"), validation pipe (unknown field, nested path, no type coercion, missing field).
- Integration (8, real Postgres): live/ready, generated and echoed request ids, unsafe request id replaced, 404 error shape, malformed JSON → 400 `invalid_json`, body over 100 KB → 413.

## Why the non-obvious choices

- **Why validate config at start-up?** Fail fast: a misconfigured deployment should crash on boot, where it is obvious, not on the first payment.
- **Why two database roles?** So the database itself, not just our code, can forbid rewriting ledger rows (Phase 1 revokes UPDATE/DELETE from the app role).
- **Why no Testcontainers locally?** No Docker on this machine. Tests still use a real Postgres (a dedicated test database); CI runs a Postgres container. See DECISIONS D-002.
- **Why NestJS 11 and not 12?** 12 is ESM-only, which makes Jest and ts-node awkward; 11 is the stable, widely known line. See D-001.

## Likely interview questions

1. **Why does every error have the same shape with a `type` and a `code`?**
   Clients write one error handler. `type` is the broad category they branch on (retry on `api_error`, show a message on `card_error`); `code` is the precise reason for logs and support. The `request_id` lets support find the exact log lines.
2. **What does `forbidNonWhitelisted` protect against in a payments API?**
   Silent typos. If `ammount` were dropped instead of rejected, the request might still succeed with a default or missing value. Rejecting unknown fields turns a silent money bug into an immediate 400.
3. **Why not trust any `X-Request-Id` the client sends?**
   It ends up in logs. An attacker could inject newlines to forge log entries or send megabytes. We accept only short `[A-Za-z0-9_-]` ids and generate our own otherwise.
4. **Why is the HTTP setup in a `configureApp` function?**
   So integration tests boot the app with the exact same filters, pipes, body limits and headers as production. A test that sets up the app differently can pass while production fails.
5. **What is the difference between liveness and readiness?**
   Liveness says "the process is alive" — if it fails, restart the container. Readiness says "I can serve traffic" — here, the database answers; if it fails, the load balancer stops sending requests but does not kill the process (the database may just be restarting).
