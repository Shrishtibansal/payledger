# Interview guide

> TEST MODE project: no real money moves. Everything below refers to this repository.

## The 2-minute version

"PayLedger is a Stripe-style payments API I built to work through the problems that make payments hard: not losing money, not duplicating it, and staying correct when requests race, retry or crash halfway.

Money lives in a **double-entry ledger** in PostgreSQL. A payment is never a number in a column; it is a set of debit and credit entries that must balance. The database enforces that itself: a deferred trigger rejects an unbalanced transaction at commit, and the application's database role is not even allowed to update or delete ledger rows.

The second idea is **exactly-once charging**. Confirming a payment is three steps: a short transaction that claims the idempotency key and marks the payment `processing`, then the call to the card network with no transaction open, then a second transaction that posts the ledger entries, the event and the webhook rows together. Each attempt has its own processor reference, so a retry after a crash asks the network 'did attempt X happen?' instead of charging again. A recovery job does exactly that for payments a crash left in `processing`.

Webhooks use a **transactional outbox**: the delivery rows are written in the same transaction as the payment, and workers claim them with `SKIP LOCKED`. And the system **checks itself**: a reconciliation job runs seven independent checks over one database snapshot, and a property-based test fires random sequences of operations at the API and compares against a model.

I tested the concurrency claims directly: 100 parallel confirms produce one charge; 50 parallel refunds never exceed the payment. A load test does about 210 checkouts a second on my laptop with the balance exact to the cent, and it found two real bugs, which are written up in the repo."

## Whiteboard: one payment, end to end

Draw four boxes: **merchant server**, **API**, **PostgreSQL**, **card network**, plus a **worker** under the database.

1. **Card.** `POST /v1/payment_methods` with a test number. The simulated network returns a token; we store only brand, last four and expiry. The number never touches our tables or logs.
2. **Intent.** `POST /v1/payment_intents` with amount `10000` (minor units) and currency `usd`. Status `requires_confirmation`.
3. **Confirm**, with an `Idempotency-Key` header.
   - _Transaction 1_ (milliseconds): insert the idempotency key (unique per merchant, so a concurrent duplicate waits on the row and then sees it); lock the intent `FOR UPDATE`; check the state machine allows `confirm`; set `processing`, a new attempt reference `att_…` and `version + 1`. Commit.
   - _Network call_, with **no transaction open**: `charge(att_…, token, 10000)`. The network is idempotent on the reference.
   - _Transaction 2_: lock the intent again and check it is still `processing` with that reference (a late duplicate or the recovery job may have finished it). Post the capture by locking the three accounts **in id order**: debit `platform_cash` 10,000; credit `merchant_payable` 9,680; credit `platform_fee_revenue` 320. Insert the event and one delivery row per matching webhook endpoint. Store the response on the idempotency key. Commit: all of it or none of it.
4. **Webhook.** A worker claims due deliveries with `FOR UPDATE SKIP LOCKED`, sets a 60-second lease, commits, then POSTs with `PayLedger-Signature: t=…,v1=HMAC(secret, "t.body")`. Failure → backoff from 10 s to 24 h.
5. **What if it crashes** between transaction 1 and 2? The intent sits in `processing` with `att_…` saved. After 60 s the recovery job asks the network about `att_…` and applies the answer with the same code as step 3.

Point at the ledger box and say: _the balance is just the sum of entries; the cached balance on the account row is checked against that sum every night._

## The hard questions

**1. Why not store a `balance` column and update it?**
Because then the balance is the only record, and any bug that writes the wrong number destroys history. With a ledger, every change is an immutable entry, the balance can be recomputed from entries, and an auditor can see why it is what it is. I do keep a cached balance on each account for fast reads and locking, but reconciliation verifies it against the entries.

**2. How do you guarantee a customer is charged only once?**
Three layers. The `Idempotency-Key` makes a client retry replay the stored response instead of running again. The intent's state machine plus a row lock means only one confirm can move it from `requires_confirmation` to `processing`; everyone else gets a 409. And the network call is idempotent on a per-attempt reference that we save _before_ calling, so even our own retry after a crash cannot create a second charge.

**3. Why is the idempotency key claimed inside the business transaction and not in middleware?**
If the key were saved in a separate transaction, a crash between saving the key and doing the work leaves a key with no effect (the client's retry is wrongly told "in progress" forever) or an effect with no key (a retry charges again). In the same transaction they commit together. Keys stuck `in_progress` from a dead process are taken over after 60 seconds.

**4. You call an external service. Why not inside the transaction?**
Holding row locks while waiting on the network means every other request on that merchant's accounts waits too; one slow network call becomes a pile-up and then timeouts. So: short transaction, release, call out, short transaction. The cost is an intermediate `processing` state that must be recoverable, which is what the attempt reference and the recovery job are for.

**5. How do you avoid deadlocks?**
Every transaction that touches several accounts locks them in ascending id order, through one function (`lockAccounts`). Two transactions can then never each hold a lock the other wants. Payouts also lock all the accounts they will touch _before_ reading the balance, so the check and the debit see the same value. There is a mixed-load test (captures, refunds, payouts in parallel) that would hang if this were wrong.

**6. What stops two refunds from refunding more than the payment?**
Each refund locks the payment intent row, sums existing refunds, and checks the new amount against what is left, all in one transaction. The second refund waits for the first to commit and then sees it. The test fires 50 partial refunds at once; the total never exceeds the capture.

**7. Why is the database enforcing rules the code already enforces?**
Defense in depth for the one thing that must never be wrong. The service builds balanced entries, but a deferred trigger checks the balance at commit, and the app's role has no `UPDATE`/`DELETE` grant on ledger tables. A future bug, a bad migration script or a manual query cannot silently break the books. A reconciliation test even disables the triggers as the owner, corrupts an entry, and checks that reconciliation catches it.

**8. Webhooks: what if the merchant's server is down, or we crash after sending?**
Deliveries are at-least-once. The row is created with the payment (outbox), so it cannot be lost; a worker sends it and records the result; if the worker dies mid-send the lease expires and another worker sends it again. So receivers must dedupe on the event id, which is documented. Retries back off up to 24 hours, then the delivery is marked failed and can be resent from the dashboard.

**9. What is SSRF and how do you prevent it here?**
A merchant could register `http://169.254.169.254/` or `http://localhost:5432` and make our worker probe our own network. URLs are checked on save, and the IP is checked again at connection time inside the DNS lookup, because a hostname can resolve to a public IP when saved and a private one later (DNS rebinding). Redirects are never followed.

**10. Why `REPEATABLE READ` for reconciliation?**
The checks run several queries. Under `READ COMMITTED` each query sees a newer moment, so a payment committing between "sum debits" and "sum credits" would look like an imbalance. One snapshot makes all seven checks describe the same instant while payments keep flowing.

**11. What did the load test find?**
Two things. Idempotent replays had the same data but a different key order, because the stored response was `jsonb`, which normalizes keys; I switched the column to `json` so replays are byte-identical. And the load script itself had a lost update: `total += await f()` reads `total` before the await, so concurrent workers overwrote each other. Reconciliation passed while the script's check failed, which is how I knew the bug was in the script. It is the same read-modify-write race that row locks prevent in the ledger.

**12. What is the bottleneck, and how would you scale it?**
Hot accounts. Every capture of one merchant locks that merchant's payable account and the platform's cash and fee accounts, so captures for one merchant serialize. At ~210 checkouts/s on a laptop that is fine. Beyond it: shard the platform accounts (N cash accounts, chosen by hash, summed for reporting), or append entries without touching the cached balance and roll balances up asynchronously, accepting that the balance check for payouts must then read the entries.

**13. How would this change with a real card network?**
Replace `FakeProcessorService` behind the same interface; the confirm flow, attempt references and recovery stay. Add authorisation and capture as separate steps, 3-D Secure (a `requires_action` state), disputes and chargebacks as new ledger transaction types, and PCI scope reduction: card data would go from the browser straight to the processor, never through our servers.

**14. What would you do differently?**
Rate limiting is in memory, so it only works with one API instance; I would move it to Postgres or Redis. The dashboard token lives in `sessionStorage`; for real users I would use httpOnly cookies with CSRF protection and refresh tokens. And I would add per-merchant webhook concurrency limits so one slow receiver cannot occupy every worker.
