# Phase 3: Payments

## What was built

- **Migration `Payments`**: `customers`, `payment_methods`, `payment_intents` (with `version`, `fee_amount`/`net_amount` and a CHECK that a succeeded intent's fee + net = amount), the fake processor's `processor_cards` / `processor_charges`, and `events` (append-only).
- **Customers**: `POST/GET /v1/customers`, `GET /v1/customers/:id`, `customer.created` event.
- **Fake processor** (`processor/`): Luhn, brand detection, deterministic test cards (Section 9), tokenization, charges idempotent on a reference, optional latency.
- **Payment methods**: `POST /v1/payment_methods` — Luhn and expiry checked (402 `card_error`), tokenized; only brand, last 4 and expiry are stored.
- **Payment intents**: create / get / list (status, customer, `created[gte]`, `created[lte]`, cursor) / confirm / cancel.
  - `state-machine.ts`: one transition table; anything else is a 409 `payment_intent_unexpected_state`.
  - Three-step confirm: lock + `processing` → processor call with no transaction open → lock again, apply result, post the ledger capture and the event in the same transaction.
  - `version` column checked on every update (optimistic lock on top of the row lock).
- **Events**: written inside the business transaction (outbox), `GET /v1/events`, `GET /v1/events/:id`.

## Tests (all passing)

- Unit (+38): the full state machine matrix (5 statuses × 6 actions), Luhn, brands, expiry, test-card behaviour, log redaction of card number / CVC / passwords / secrets / auth headers.
- Integration (+26): customers and events; metadata limits and unknown fields; card tokenization; **a scan of every table proving the full card number and CVC are stored nowhere**; Luhn/expiry/CVC errors that never echo the number; amount validation per currency; capture posts exactly the Section 5.2 entries; each decline card → `requires_payment_method` with the right code, nothing posted, retry with a good card succeeds; processor error → stays `processing`, nothing charged; illegal transitions → 409; cancel; version increments; tenant isolation for intents, cards and events; list filters and pagination; **20 parallel confirms of one intent → exactly one charge, 19 × 409**.
- Smoke: the built server (`node dist/main.js`) against the dev database: register → key → card → intent → confirm → `succeeded`, fee 320, net 9,680.

## Likely interview questions

1. **Why split confirm into three steps instead of one transaction?**
   A network call inside a database transaction holds row locks (and a pooled connection) for as long as the processor takes — seconds under load — blocking every other request on that intent and exhausting the pool. Splitting it means locks are held for milliseconds. The price is a window where the intent is `processing` and we might crash; recovery covers that window.
2. **Two confirm requests arrive at the same time. What happens?**
   Both try to `SELECT ... FOR UPDATE` the intent. One gets the lock, moves it to `processing` and commits. The other then reads `processing`, and the state machine has no `confirm` from `processing`, so it gets a 409. Only one processor call is ever made. The test fires 20 at once and checks one charge and one ledger capture.
3. **Why is the processor idempotent on a reference, and why a new reference per attempt?**
   If our process dies after the processor charged the card but before we saved the result, recovery asks again with the same reference and gets the same answer instead of charging twice. But a decline followed by a new card is a genuinely new attempt, so it needs a new reference — otherwise the processor would replay the old decline (a bug the tests caught; see D-016).
4. **How do you make sure card numbers never leak?**
   The number exists only in the request body: it is validated, passed to the processor, and dropped. We store brand, last 4 and expiry; the processor stores only the test behaviour. Logs redact `card.number`/`card.cvc`; request logs store no bodies; error messages never repeat the number. A test scans every row of every table for the number.
5. **What is the `version` column for if you already lock the row?**
   Defence in depth. Every update says `WHERE id = ? AND version = ?`. If some future code path forgets the `FOR UPDATE`, or updates the intent outside the service, the version mismatch turns a silent lost update into a visible 409.
