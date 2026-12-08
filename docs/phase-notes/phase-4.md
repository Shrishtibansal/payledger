# Phase 4: Idempotency

## What was built

- **Migration `Idempotency`**: `idempotency_keys` unique on `(merchant_id, key)`, request method/path/hash, status, stored response, 24 h expiry; a CHECK that a completed key has a response.
- **`canonical-json.ts`**: sorts object keys at every level before SHA-256, so the same JSON with keys in another order is the same request.
- **`IdempotencyService`**:
  - `run()` — claim + business work + store response in **one** transaction (used by customers, payment intent create and cancel);
  - `claim()` / `complete()` — the building blocks used by the three-step confirm;
  - `storeBusinessError()`, `release()`, `deleteExpired()` (cleanup job; scheduled in Phase 7).
- **`@Idempotent()`** parameter decorator: reads and validates the header; `{ required: true }` on confirm (refunds and payouts in Phase 5). `send()` writes the stored status and `Idempotent-Replayed: true`.

## Behaviour

| Situation                             | Response                                             |
| ------------------------------------- | ---------------------------------------------------- |
| New key                               | runs, stores the response                            |
| Same key, same request, finished      | stored status and body + `Idempotent-Replayed: true` |
| Same key, different body or path      | 422 `idempotency_error` / `idempotency_key_reuse`    |
| Same key, first request still running | 409 `request_in_progress`, `Retry-After: 1`          |
| Same key, in progress for > 60 s      | taken over (the first process died)                  |
| Business 4xx (e.g. wrong state)       | stored and replayed                                  |
| Validation 400 or 5xx                 | not stored                                           |

## Tests (all passing)

- Unit (+3): canonical JSON (key order, types, undefined fields, arrays).
- Integration (+9): missing/invalid key; replay with header and one charge; reuse on another path or with another body → 422; key-order-insensitive bodies; in-progress → 409 + Retry-After; abandoned key taken over; business error replayed while a validation error is not stored; keys are per merchant; expired key reusable and cleanup; **100 parallel confirms with the same key → exactly one processor charge, one capture, balance 9,680**.

## Likely interview questions

1. **Why not just check "does this key exist?" before doing the work?**
   Check-then-act is a race: two requests both see "no key" and both charge. The unique constraint makes the database decide: exactly one INSERT wins, and the loser waits for the winner's transaction and then sees its result.
2. **Why store the response instead of re-running the request on retry?**
   Re-running could give a different answer (the state changed) or, worse, act again. A client retrying after a timeout needs the answer to the request it already sent — exactly the same status and body.
3. **What do you store, and why not 500s?**
   Successes and business-rule 4xx, so a retry sees the same decision. A 500 means we failed, not that the request was wrong; storing it would make the client's retry fail forever. Validation errors are rejected before the key is claimed so the client can fix the body.
4. **Why compare a hash of the body?**
   To catch bugs where a client reuses a key for a different request (e.g. a different amount). Replaying the old response would silently ignore the new request, so we answer 422 instead.
5. **What happens if the server crashes in the middle of a confirm?**
   If before step 1 commits: nothing happened, the key does not exist, the retry runs normally. If after step 1: the key is `in_progress` and the intent `processing`. Retries get 409 until the key is 60 s old, then they re-run, which the intent's state machine makes safe; meanwhile the recovery job resolves the intent with the processor.
