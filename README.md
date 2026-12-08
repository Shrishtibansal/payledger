# PayLedger

> **TEST MODE: no real money moves.** Every card, customer and payment here is fake. The card network is a simulator, card numbers are the published test numbers, and nothing connects to a real payment provider.

**A Stripe-style payments API where money is a double-entry ledger, every money-moving request is idempotent, and 50 parallel confirms on one payment produce exactly one charge.**

**Live demo:** [dashboard](https://payledger-dashboard.onrender.com) (log in as `demo@payledger.test` / `demo-password-123`) · [API docs](https://payledger-api-9ri5.onrender.com/docs). It runs on free tiers, so the first request after 15 idle minutes takes about a minute while the API wakes up.

PayLedger is a payments platform built to show the hard backend problems of moving money: never losing or duplicating it, staying correct under concurrency, delivering webhooks reliably, and recovering safely from crashes. It has a public REST API (`/v1`), a background worker, and a React dashboard.

| Overview                                              | A payment and its ledger lines                                             |
| ----------------------------------------------------- | -------------------------------------------------------------------------- |
| ![Dashboard overview](docs/screenshots/overview.png)  | ![Payment detail with ledger entries](docs/screenshots/payment-ledger.png) |
| **Balance with running balance**                      | **Admin: trial balance and reconciliation**                                |
| ![Balance transactions](docs/screenshots/balance.png) | ![Reconciliation checks](docs/screenshots/admin-reconciliation.png)        |

## What makes it interesting

- **Money is a ledger, not a column.** Every capture, refund and payout is a balanced set of debit and credit entries. Balances are sums of entries. The database itself refuses an unbalanced transaction (a deferred constraint trigger checked at `COMMIT`), and refuses any `UPDATE` or `DELETE` on ledger rows (triggers, plus `REVOKE` for the application's database role).
- **Exactly-once charging.** Confirm runs in three steps so no database transaction is open while the card network is called; the idempotency key is claimed inside the business transaction; each attempt carries its own processor reference, so a retry after a crash can never charge twice.
- **Concurrency is tested, not hoped for.** 100 parallel confirms with one key → one charge; 100 with different keys → one charge and 99 × 409. 50 parallel refunds → never more than captured. 50 parallel payouts → balance never below zero. Accounts are locked in a global order, so there are no deadlocks.
- **Reliable webhooks.** Transactional outbox (an event and its deliveries commit with the change, or not at all), HMAC-signed with timestamps, retries with jittered backoff, `SKIP LOCKED` workers with a lease, and an SSRF guard checked both when a URL is saved and on every connection.
- **It checks itself.** A reconciliation job runs 7 independent checks over one database snapshot; a recovery job resolves payments stuck by a crash; a property-based test throws random sequences of captures, refunds and payouts at the API and compares against a model.

## Architecture

```mermaid
flowchart LR
  subgraph clients[Clients]
    M["Merchant server<br/>Bearer sk_test_..."]
    B["Browser<br/>React dashboard"]
  end
  B -->|same origin| N["nginx<br/>(web image)"]
  N -->|/v1 /auth /dashboard /admin| API
  M -->|/v1 + Idempotency-Key| API["API process<br/>NestJS"]
  API -->|"1 transaction: intent + ledger<br/>+ event + webhook rows"| DB[("PostgreSQL<br/>ledger · outbox · idempotency")]
  API -->|"no transaction open"| P["Fake card network<br/>(simulator)"]
  W["Worker process<br/>same image"] -->|"FOR UPDATE SKIP LOCKED"| DB
  W -->|"signed POST, retries"| H["Merchant webhook<br/>endpoint"]
  W -.->|"payouts · recovery ·<br/>reconciliation · cleanup"| DB
```

The API and the worker are the same image (`node dist/main.js` / `node dist/worker.js`); on a single small host the worker can run inside the API (`WORKER_MODE=embedded`). Jobs coordinate through Postgres advisory locks, so running two workers is safe. There is no Redis: the database is the queue, which is what makes "enqueue a webhook in the same transaction as the payment" possible.

### A payment, step by step

```mermaid
sequenceDiagram
  participant C as Merchant server
  participant A as API
  participant D as PostgreSQL
  participant P as Card network (simulated)
  C->>A: POST /v1/payment_intents/:id/confirm (Idempotency-Key)
  A->>D: tx 1: claim key · lock intent · status=processing · save attempt ref att_…
  A->>P: charge(att_…, token, amount)  [no transaction open]
  P-->>A: approved
  A->>D: tx 2: status=succeeded · ledger capture · event · webhook rows · store response
  A-->>C: 200 { status: "succeeded", fee_amount, net_amount }
  Note over A,D: crash between tx 1 and tx 2? The recovery job asks the network about att_… and finishes it with the same code.
```

A $100.00 capture posts three entries that must balance: **debit** `platform_cash` 10,000 · **credit** `merchant_payable` 9,680 · **credit** `platform_fee_revenue` 320 (fee = 2.9% + 30¢, rounded half up). A refund debits the merchant's payable and credits cash; a payout debits payable and credits cash when it is created.

## Quick start

### With Docker (everything)

```bash
docker compose up --build        # Postgres, migrations, API, worker, dashboard
docker compose run --rm seed     # optional: demo merchant with fake data
```

- Dashboard: <http://localhost:8080> (after seeding: `demo@payledger.test` / `demo-password-123`)
- API and Swagger: <http://localhost:3000/docs>
- Admin page (platform books, reconciliation): make the demo user an admin with
  `docker compose exec postgres psql -U postgres -d payledger -c "UPDATE merchants SET role = 'admin' WHERE email = 'demo@payledger.test'"`

`docker compose down -v` removes everything, including the database volume.

### Without Docker (Node 20+, PostgreSQL 16+)

```bash
npm install
cp apps/api/.env.example apps/api/.env      # then set JWT_SECRET (openssl rand -hex 32)
npm run db:setup -w apps/api                # roles payledger_owner / payledger_app, dev + test databases
npm run migration:run -w apps/api           # dev database
npm run migration:run -w apps/api -- --test # test database
WORKER_MODE=embedded npm run dev:api        # http://localhost:3000  (Swagger: /docs)
npm run dev:web                             # http://localhost:5173
npm run seed -w apps/api                    # optional demo data (API must be running)
npm run make-admin -w apps/api -- demo@payledger.test
```

### Hosting it (Render + Neon, free tiers)

[`render.yaml`](render.yaml) is a Render Blueprint for two services: the API image with the worker embedded, and the dashboard as a static site. The database is a Neon Postgres.

1. In Neon, create the role `payledger_owner` and the database `payledger` owned by it. Then, connected as the owner, create the app role **with SQL**, not in the console (console roles join `neon_superuser`, which would bypass the ledger's restrictions):
   `CREATE ROLE payledger_app LOGIN PASSWORD '…'; GRANT CONNECT ON DATABASE payledger TO payledger_app;`
   Use the **direct** connection host, not `-pooler`: the job scheduler takes session advisory locks, and a transaction pooler would share those sessions.
2. Run the migrations from your own machine as the owner. They grant the app role exactly what it needs:
   `DATABASE_OWNER_URL='postgres://payledger_owner:…@…neon.tech/payledger?sslmode=require' npm run migration:run -w apps/api`
3. In Render, choose **New → Blueprint**, pick this repository, and paste the app role's URL as `DATABASE_URL`. Render generates `JWT_SECRET` and connects the two services' URLs (CORS and `VITE_API_URL`).
4. Optional demo data: `SEED_API_URL=https://<api>.onrender.com npm run seed -w apps/api`.

The owner password never goes to Render, so the running API cannot alter or delete ledger rows. A free Render service sleeps after 15 idle minutes, so the first request after that takes about a minute.

## Using the API (curl walkthrough)

Create an account and a secret key (the dashboard does this for you under **Developers → API keys**):

```bash
TOKEN=$(curl -s localhost:3000/auth/register -H 'Content-Type: application/json' \
  -d '{"name":"My Test Shop","email":"me@example.test","password":"a-long-test-password"}' | jq -r .token)
SK=$(curl -s localhost:3000/dashboard/api-keys -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"name":"server"}' | jq -r .secret)   # sk_test_…, shown once
```

Tokenize a test card, create a payment intent and confirm it:

```bash
PM=$(curl -s localhost:3000/v1/payment_methods -H "Authorization: Bearer $SK" -H 'Content-Type: application/json' \
  -d '{"card":{"number":"4242424242424242","exp_month":12,"exp_year":2031,"cvc":"123"}}' | jq -r .id)

PI=$(curl -s localhost:3000/v1/payment_intents -H "Authorization: Bearer $SK" -H 'Content-Type: application/json' \
  -d "{\"amount\":10000,\"currency\":\"usd\",\"payment_method\":\"$PM\"}" | jq -r .id)

KEY=$(uuidgen)
curl -s localhost:3000/v1/payment_intents/$PI/confirm -X POST \
  -H "Authorization: Bearer $SK" -H "Idempotency-Key: $KEY"
```

```json
{
  "id": "3d19f79a-…",
  "object": "payment_intent",
  "amount": 10000,
  "currency": "usd",
  "status": "succeeded",
  "fee_amount": 320,
  "net_amount": 9680,
  "last_payment_error": null,
  "processor_reference": "att_e2740f89…",
  "created": 1796736992
}
```

Send the same request again (a client retry after a timeout): you get the **same bytes** back with `Idempotent-Replayed: true`, and no second charge. The same key with a different body is a `422`; a request while the first is still running is a `409` with `Retry-After`.

```bash
curl -s localhost:3000/v1/refunds -H "Authorization: Bearer $SK" -H "Idempotency-Key: $(uuidgen)" \
  -H 'Content-Type: application/json' -d "{\"payment_intent\":\"$PI\",\"amount\":2500}"
curl -s localhost:3000/v1/balance -H "Authorization: Bearer $SK"            # read from the ledger
curl -s "localhost:3000/v1/balance_transactions?limit=5" -H "Authorization: Bearer $SK"
curl -s localhost:3000/v1/payouts -H "Authorization: Bearer $SK" -H "Idempotency-Key: $(uuidgen)" \
  -H 'Content-Type: application/json' -d '{"amount":5000,"currency":"usd"}'
```

**Test cards** (any future expiry, any CVC): `4242 4242 4242 4242` and `5555 5555 5555 4444` approve; `4000 0000 0000 0002` is declined; `…9995` insufficient funds; `…0069` expired card; `…0119` makes the card network fail (the payment stays `processing` until the recovery job resolves it).

**Errors** always look like this, with the request id also in the `X-Request-Id` header:

```json
{
  "error": {
    "type": "invalid_request",
    "code": "amount_too_large",
    "message": "Refund amount (10000) is greater than the amount left to refund (7500).",
    "param": "amount",
    "request_id": "req_2143a888502d295e586d7e6c"
  }
}
```

Every endpoint, with examples and the errors it can return, is in Swagger at `/docs`.

## Verifying webhooks

Each delivery carries `PayLedger-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`. Verify it against the **raw** body, reject old timestamps, and compare in constant time:

```js
import { createHmac, timingSafeEqual } from 'node:crypto';
import express from 'express';

const app = express();
app.post('/webhooks', express.raw({ type: 'application/json' }), (req, res) => {
  const header = req.get('PayLedger-Signature') ?? '';
  const parts = Object.fromEntries(header.split(',').map((p) => p.split('=', 2)));
  const t = Number(parts.t);
  if (!t || Math.abs(Date.now() / 1000 - t) > 300) return res.sendStatus(400); // replay guard

  const expected = createHmac('sha256', process.env.PAYLEDGER_WEBHOOK_SECRET)
    .update(`${t}.${req.body}`) // req.body is the raw Buffer
    .digest();
  const given = Buffer.from(parts.v1 ?? '', 'hex');
  if (given.length !== expected.length || !timingSafeEqual(given, expected))
    return res.sendStatus(400);

  const event = JSON.parse(req.body);
  // Deliveries are at-least-once: use event.id to ignore duplicates.
  console.log(event.type, event.data.object.id);
  res.sendStatus(200);
});
```

[`apps/api/src/webhooks/signature.ts`](apps/api/src/webhooks/signature.ts) has no dependencies on the rest of the app and can be copied as-is. Failed deliveries retry with jittered backoff (10 s, 1 min, 5 min, 30 min, 2 h, 6 h, 24 h: 8 attempts in all) and can be resent from the dashboard.

## Key design decisions

The full list, with the reasoning, is in [docs/DECISIONS.md](docs/DECISIONS.md). The most important ones:

| Decision                                                              | Why                                                                                                                                       |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Integer minor units in `bigint`, a `Money` type                       | No floating-point money; mixing currencies throws                                                                                         |
| Two database roles; the app role cannot `UPDATE`/`DELETE` ledger rows | Even a bug in the app cannot rewrite money history (D-003)                                                                                |
| Balance checked by a deferred trigger at `COMMIT`                     | Entries can be inserted one by one, but an unbalanced transaction never commits (D-009)                                                   |
| Lock accounts in ascending id order                                   | Every money movement takes locks in the same order, so no deadlocks (D-010, D-023)                                                        |
| Three-step confirm; one processor reference per attempt               | Never hold a transaction open across the network; a retry after a decline is a new attempt, a retry after a crash is the same one (D-016) |
| Idempotency key claimed in the business transaction                   | The key and the effect commit together; there is no window where one exists without the other (D-020)                                     |
| Transactional outbox for events and webhooks                          | A notification exists if and only if the change committed (D-026)                                                                         |
| `SKIP LOCKED` + lease for webhook workers                             | Workers never send the same delivery twice at once; a dead worker's lease expires (D-028)                                                 |
| Reconciliation in one `REPEATABLE READ` snapshot                      | Checks agree with each other while payments keep arriving (D-031)                                                                         |

## Testing

| Layer                              | What                                                                                                                                                                                                                                                                                                  | Count        |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| Unit                               | Money and fee rounding, currency table, state machine (every status × action), Luhn and brands, webhook signing and verification, retry schedule, SSRF IP rules, canonical JSON                                                                                                                       | 127          |
| Integration (real PostgreSQL)      | Ledger triggers and grants, auth and tenant isolation, every endpoint, idempotency (replay byte for byte, 422, 409, takeover), webhooks against a real local HTTP server, recovery after simulated crashes, reconciliation catching each kind of tampering, the OpenAPI contract, plus the rows below | 125          |
| ↳ Concurrency                      | 100 parallel confirms with one key → 1 charge; 100 with different keys → 1 charge, 99 × 409; 50 parallel refunds; 50 parallel payouts; mixed load without deadlocks; two webhook workers on 30 deliveries                                                                                             |              |
| ↳ Property-based                   | fast-check: random sequences of captures, refunds and payouts vs a model; all 7 reconciliation checks pass                                                                                                                                                                                            |              |
| ↳ End-to-end                       | Sign-up → key → card → confirm → signed webhook verified → refund → payout settled → reconciliation                                                                                                                                                                                                   |              |
| Load ([report](docs/LOAD-TEST.md)) | ~210 checkouts/s on one Node process, with every money check passing                                                                                                                                                                                                                                  | CI smoke run |

**252 tests**, 93% line coverage overall and 91–100% on the money modules (ledger 95%, idempotency 97%, payment intents 98%, payouts 100%, reconciliation 100%).

```bash
npm run test:unit -w apps/api   # no database
npm run test:int  -w apps/api   # real PostgreSQL (payledger_test), run in band
npm run test:cov  -w apps/api   # both, with coverage
node load/load-test.mjs         # see docs/LOAD-TEST.md
```

CI (GitHub Actions) runs lint, typecheck, unit and integration tests against `postgres:16`, the build, a 15-second load test with money checks against the built server, then builds both Docker images and smoke-tests the whole `docker compose` stack.

## Limitations and future work

- **Test mode only, by design.** The card network is a simulator in the same database. A real integration would replace `FakeProcessorService` behind the same interface and add 3-D Secure, authorisation-then-capture, disputes and chargebacks.
- **Hot accounts.** All captures of one merchant lock the same three ledger rows, which caps throughput per merchant (see [the load test](docs/LOAD-TEST.md)). Sharded platform accounts or asynchronous balance roll-ups would lift that.
- **Rate limiting is per process** (in memory). Several API instances would need a shared counter (Postgres or Redis).
- **Dashboard sessions** are a 15-minute token in `sessionStorage`, with no refresh token, no 2FA and one user per merchant (D-034).
- **No FX:** each currency has its own balance and payouts.
- **Docker** is verified in CI; the author's machine has no Docker, so every step of the images was also run locally without containers (D-037).
- **Demo data** is created through the API at the moment of seeding, so history starts on that day: the ledger is append-only and the database refuses backdating (D-040).

## Repository layout

```
apps/api/            NestJS API + worker (one image)
  src/ledger/          double-entry posting, trial balance
  src/payment-intents/ state machine, three-step confirm
  src/idempotency/     claim / replay / takeover
  src/webhooks/        outbox, signing, dispatcher, SSRF guard
  src/reconciliation/  7 checks · src/recovery/ stuck payments
  src/database/        migrations, migration runner, seed
  test/                integration, concurrency, property and E2E tests
apps/web/            React 18 + Vite + Tailwind dashboard, nginx config
load/                load test (plain Node)
docker/ docker-compose.yml
docs/                SPEC, DECISIONS (43 records), LOAD-TEST, INTERVIEW, phase notes
```

## Documentation

- [Specification](docs/SPEC.md): the full build spec, sections 0–17
- [Architecture decisions](docs/DECISIONS.md)
- [Load test report](docs/LOAD-TEST.md)
- [Interview guide](docs/INTERVIEW.md): a 2-minute pitch, a whiteboard walkthrough of a payment, and the hardest questions with answers
- [Phase notes](docs/phase-notes/): what each phase built, how it was tested, likely questions

All data in this repository is fake and generated. No real card numbers, payment providers or customer data are used.
