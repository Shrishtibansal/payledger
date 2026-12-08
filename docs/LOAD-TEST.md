# Load test report

> TEST MODE: no real money moves. Fake test cards only.

**Script:** [`load/load-test.mjs`](../load/load-test.mjs): plain Node, no dependencies. Each worker loops for the whole run: create a card, create a payment intent, confirm it with an `Idempotency-Key`. About 5% of checkouts use a declining card, and 10% replay their confirm with the same key, which must return the stored answer byte for byte (with `Idempotent-Replayed: true`). After the run, 50 confirms with _different_ keys race on one intent, and the script checks the money:

- the merchant's available balance must equal the sum of `net_amount` over every succeeded payment it saw;
- exactly one of the 50 racing confirms may win (the rest get 409);
- an admin reconciliation run (7 checks over the whole ledger) must pass.

**Setup:** the production build (`NODE_ENV=production`, production-only `node_modules`, `node dist/main.js` with the embedded worker), a fresh database migrated from zero, one Node process, PostgreSQL 18 on the same machine (Apple M1, 8 cores, 8 Dec 2026). The rate limit was raised for the test (`RATE_LIMIT_PER_MINUTE=1000000`).

## Run 1: realistic processor delay (300 ms), 20 workers

- Target: `http://localhost:3998`, 20 concurrent workers, 30 s
- Completed checkouts: **1840** (61.0 per second; each = 3 requests, plus replays)
- HTTP status counts: create card 201: 1841, create intent 201: 1841, confirm 200: 1840, confirm replay 200: 184, race confirm 409: 49, race confirm 200: 1, get intent 200: 1, balance 200: 1, reconciliation 200: 1

| Request        | Count |    p50 |    p95 |    p99 |    max |
| -------------- | ----: | -----: | -----: | -----: | -----: |
| create card    |  1841 |   2 ms |   4 ms |  20 ms |  73 ms |
| create intent  |  1841 |   2 ms |   4 ms |  19 ms |  34 ms |
| confirm        |  1840 | 319 ms | 337 ms | 365 ms | 476 ms |
| confirm replay |   184 |   2 ms |   4 ms |   5 ms |   5 ms |
| race confirm   |    50 |  35 ms |  39 ms | 325 ms | 325 ms |

| Money check                                 | Result | Detail                     |
| ------------------------------------------- | ------ | -------------------------- |
| Balance = sum of nets of succeeded payments | PASS   | 43160140 = 43160140        |
| Race: exactly one confirm won               | PASS   | 1 × 200, 49 × 409, 0 other |
| No unexpected responses                     | PASS   | none                       |
| Reconciliation                              | PASS   | passed (7/7 checks)        |

The confirm p50 of ~320 ms is the simulated 300 ms card network plus ~20 ms of our own work: the network call happens with **no database transaction open** (confirm step 2 of 3), so waiting on the processor does not hold locks. Throughput here is limited by the workers waiting on the processor, not by the server.

## Run 2: no processor delay, 50 workers (what the API and database can sustain)

- Target: `http://localhost:3998`, 50 concurrent workers, 30 s
- Completed checkouts: **6330** (209.9 per second; each = 3 requests, plus replays)
- HTTP status counts: create card 201: 6331, create intent 201: 6331, confirm 200: 6330, confirm replay 200: 633, race confirm 409: 49, race confirm 200: 1, get intent 200: 1, balance 200: 1, reconciliation 200: 1

| Request        | Count |    p50 |    p95 |    p99 |    max |
| -------------- | ----: | -----: | -----: | -----: | -----: |
| create card    |  6331 |  37 ms |  48 ms |  62 ms | 161 ms |
| create intent  |  6331 |  26 ms |  34 ms |  43 ms | 112 ms |
| confirm        |  6330 | 121 ms | 346 ms | 415 ms | 594 ms |
| confirm replay |   633 |  25 ms |  34 ms |  43 ms |  51 ms |
| race confirm   |    50 | 178 ms | 252 ms | 260 ms | 260 ms |

| Money check                                 | Result | Detail                     |
| ------------------------------------------- | ------ | -------------------------- |
| Balance = sum of nets of succeeded payments | PASS   | 148644231 = 148644231      |
| Race: exactly one confirm won               | PASS   | 1 × 200, 49 × 409, 0 other |
| No unexpected responses                     | PASS   | none                       |
| Reconciliation                              | PASS   | passed (7/7 checks)        |

About **210 checkouts per second (~700 requests per second)** from a single Node process, with every money check passing.

## What the numbers show

- **Money stays exact under load.** In both runs the balance equals the sum of the nets to the cent (minor unit), the racing confirms produce exactly one charge, and reconciliation passes on a ledger with thousands of new transactions.
- **The hot accounts are the bottleneck, by design.** Every capture for one merchant updates the same three ledger rows (that merchant's payable, platform cash and fee revenue), and `LedgerService` locks them in id order. With 50 workers on one merchant, captures queue on those row locks, which is why confirm's p95 grows to ~350 ms while card and intent creation stay fast. This trades throughput on a single hot merchant for simple, provably correct balances. Ways past it, if needed: shard the platform accounts (N cash accounts picked by hash, summed for reporting), or post entries without updating the cached balance and roll balances up asynchronously.
- **Replays are cheap.** A replayed confirm is one indexed read (~2 ms in run 1): no processor call, no ledger posting.

## Bugs this test found

1. **Replays were not byte-identical.** The stored response lived in a `jsonb` column, which re-orders object keys, so a replay had the same data in a different key order. Fixed by migration `IdempotencyExactReplay` (`json` keeps the text as written), and the idempotency integration test now compares the raw response text (D-038).
2. **A lost update in the load test itself.** `expectedNet += await checkout()` reads `expectedNet` before the `await`, so concurrent workers overwrote each other's additions and the balance check failed even though the ledger was right (reconciliation passed). Rewritten as `const net = await checkout(); expectedNet += net;`. The same read-then-write race is what row locks prevent in the ledger.

## Run it yourself

```bash
# API with a raised rate limit (and PROCESSOR_LATENCY_MS=0 to measure the server itself)
RATE_LIMIT_PER_MINUTE=1000000 WORKER_MODE=embedded npm run dev:api
API_URL=http://localhost:3000 DURATION=30 CONCURRENCY=20 \
  ADMIN_EMAIL=you@example.test ADMIN_PASSWORD=... node load/load-test.mjs
```

`ADMIN_*` is optional (make the account an admin with `npm run make-admin -w apps/api -- you@example.test`); without it the reconciliation step is skipped. The script exits with code 1 if any money check fails.
