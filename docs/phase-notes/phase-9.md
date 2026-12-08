# Phase 9: Ship

## What was built

- **Docker** (D-037): `apps/api/Dockerfile` (multi-stage, production dependencies only, runs as `node`, healthcheck on `/health/live`); one image runs the API, the worker, migrations and the seed. `apps/web/Dockerfile` builds the dashboard and serves it with `nginx-unprivileged`; `nginx.conf.template` proxies the API paths to `API_UPSTREAM`, keeps `/metrics` internal and repeats the security headers in every location. `docker-compose.yml`: `postgres` (roles from `docker/postgres/init-roles.sh`, TCP healthcheck so it is not "ready" before the init script ran), one-shot `migrate`, `api`, `worker` (image healthcheck disabled: no HTTP server), `web`, and `seed` behind the `tools` profile.
- **Seed** (`src/database/seed.ts`, D-040): the demo merchant through the public API: 8 customers, 16 payments in usd/inr/jpy (3 declined), a decline retried with a second card, a canceled and an unconfirmed intent, 3 refunds and a payout. Running it twice does nothing the second time.
- **Load test** (`load/load-test.mjs`, D-039) and [report](../LOAD-TEST.md): latency percentiles plus money checks.
- **API fixes found while shipping:** idempotent replays are now byte-identical (`json` column, D-038); `TRUST_PROXY_HOPS` so audit logs keep the client IP behind nginx (D-042); confirm and cancel documented as 200.
- **OpenAPI** (`src/openapi.ts`, D-041): summaries, error responses with the real error codes, the `Idempotency-Key` header, pagination and filter parameters.
- **E2E test** (`test/e2e.int-spec.ts`): sign-up → key → webhook endpoint → customer → card → confirm → webhook verified with the published helper (and a tampered body rejected) → refund → payout settled → all events delivered and signed → reconciliation passes.
- **CI**: coverage on unit tests, migrations for test and dev databases, a 15-second load test with money checks against the built server (report in the job summary), and a `docker` job that builds both images, starts the stack, smoke-tests it through nginx (health, SPA deep link, 401 shape, no `/metrics`, security headers), seeds it and checks the containers are not root.
- **Docs**: README (screenshots, Mermaid architecture and payment sequence, quick start with and without Docker, curl walkthrough, webhook verification code, decisions, testing, limitations), `INTERVIEW.md`, this note, D-037 to D-042.
- The "100 parallel confirms with different keys" test (spec §13) was 20; now 100.

## How it was verified (8 Dec, no Docker on this machine)

- Production install like the image: `npm ci --workspace apps/api --omit=dev --ignore-scripts` into an empty folder, compiled `dist` copied in, migrations run from zero on a fresh database created with the init script's statements, `NODE_ENV=production node dist/main.js`: `/health/ready` ok, `/docs` 200.
- Seed against that server: 14 succeeded / 3 declined payments, refunds, payout `paid` via the embedded worker; a second run is a no-op; reconciliation passes; the audit log records the `X-Forwarded-For` client IP with `TRUST_PROXY_HOPS=1`.
- Web image build stage in an empty folder with `--ignore-scripts`: builds.
- `init-roles.sh` run with a stub `psql` to check the SQL it produces.
- Load test: 1,840 checkouts in 30 s with a 300 ms simulated network; 6,330 checkouts (~210/s) with no network delay and 50 workers; all money checks pass.
- Full suite: 127 unit + 125 integration = **252 tests** pass; 93% line coverage.
- **Not verified here:** `docker build` / `docker compose up` themselves and the nginx config under real nginx. The CI `docker` job covers them on the first push.

## Likely interview questions

1. **Why does the migration run as a separate one-shot container?**
   Migrations need the owner role (DDL and the ledger grants); the API runs as the restricted app role and never gets the owner password. A one-shot container runs them once, and `depends_on: service_completed_successfully` keeps the API and worker from starting against an old schema. With several API replicas, nobody races to migrate.
2. **How do you keep the Docker image small and safe?**
   Multi-stage: compile with all dependencies, then copy only `dist` and a production-only `node_modules` into a slim base, run as the unprivileged `node` user, and keep secrets out of the build context with `.dockerignore`. The same image serves four roles, so what was tested is what runs.
3. **What does your load test prove that a normal benchmark does not?**
   That money stays exact under load: the balance equals the sum of the payments' nets, 50 racing confirms produce one charge, replays are byte-identical, and the whole-ledger reconciliation passes afterwards. A fast system that loses a cent fails the run, with exit code 1 in CI.
4. **Why `json` and not `jsonb` for stored responses?**
   `jsonb` is a parsed binary format that re-orders keys; it is right for querying, wrong for "return exactly what you returned before". Nothing queries inside stored responses, so `json`, which keeps the original text, is the better fit.
5. **How would you deploy this for real?**
   Managed Postgres (with the two roles created once by `db:setup` using an admin URL), the API image with `WORKER_MODE=embedded` on a small free-tier host or as two services (API and worker) on a bigger one, the migrate command as a release step, the dashboard on a static host with `VITE_API_URL` pointing at the API, and `TRUST_PROXY_HOPS` set to the platform's router count. Deploying needs the owner's approval, so it is not done yet.
