# Phase 2: Merchants + auth

## What was built

- **Migration `MerchantsAuth`**: `merchants` (lower-case unique email, role merchant/admin, status), `api_keys` (prefix, last4, SHA-256 hash, last_used_at, revoked_at), `audit_log` (append-only: same trigger as the ledger, UPDATE/DELETE revoked from the app role), `api_request_logs`.
- **Dashboard auth** (`auth/`): `POST /auth/register`, `POST /auth/login`, `GET /me`. argon2id password hashes; HS256 JWT valid 15 minutes. Login takes the same time and returns the same message whether the email exists or not (a dummy hash is verified for unknown emails).
- **API keys** (`api-keys/`): `GET/POST/DELETE /dashboard/api-keys`. Keys are `sk_test_` + 32 random bytes in base62; the secret is returned once, only the hash is stored.
- **`ApiKeyGuard`** for `/v1`: hash lookup, revoked key → 401 `api_key_revoked`, disabled merchant → 401, per-key rate limit (fixed 60 s window, `X-RateLimit-Limit` / `X-RateLimit-Remaining`, 429 with `Retry-After`), `last_used_at` written at most once a minute.
- **`DashboardAuthGuard` + `AdminGuard`**, `@Auth()` and `@Meta()` parameter decorators.
- **Shared helpers**: cursor pagination (`limit`, `starting_after`, `{ object: 'list', data, has_more }`), `IdParam` (malformed id → 404).
- **Audit log** service; **API request log** middleware and `GET /dashboard/api-logs`.
- `GET /v1/account` and `scripts/make-admin.ts` (see D-014).

## Tests (all passing)

- Unit (+8): rate limiter windows, API key format/base62/hash, AdminGuard, bearer header parsing.
- Integration (+18): register/login/duplicate email/validation; same error for wrong password and unknown email; JWT required for `/me` and an API key is not a session; disabled merchant locked out with a still-valid token; key shown once and stored hashed; revoked key rejected; unknown key message shows only the last 4 characters; tenant isolation (foreign key id → 404, malformed id → 404, own keys/logs only, foreign cursor → 400); rate limit 429 + headers + per-key budgets; audit rows with request ids; audit log append-only for both roles; request logs never store the query string; pagination across pages without repeats.

## Likely interview questions

1. **Why are API keys hashed with SHA-256 but passwords with argon2?**
   Hashing defends against a database leak. A human password has little entropy, so the hash must be slow to make guessing expensive. An API key is 256 random bits — guessing is impossible either way — so a fast hash is enough, and it lets us look the key up by its hash on every request.
2. **How do you stop login from revealing which emails have accounts?**
   Same status and message for "no such email" and "wrong password", and the same work: for an unknown email we still verify against a dummy argon2 hash so the response time does not give it away. (Registration necessarily reveals a taken email; rate limiting sign-ups is listed as future work.)
3. **Why does another merchant's object return 404 and not 403?**
   403 says "it exists but you can't have it", which lets an attacker probe which ids exist. 404 reveals nothing. Every query includes `merchant_id`, so the row is simply not found.
4. **Why cursor pagination instead of page numbers (OFFSET)?**
   OFFSET gets slower the deeper you go (the database still reads the skipped rows), and if new rows arrive between requests the client sees duplicates or misses rows. A cursor (`created_at, id` of the last row seen) jumps straight to the right place in the index and is stable while data changes.
5. **What are the limits of your rate limiter?**
   It counts in memory, so it is per process: two API instances would each allow 100/min, and a restart resets counts. A fixed window also allows a burst of up to 2× at a window boundary. For several instances I'd move the counter to Redis (INCR + EXPIRE) or use a sliding window / token bucket.
