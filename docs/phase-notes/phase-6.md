# Phase 6: Webhooks

## What was built

- **Migration `Webhooks`**: `webhook_endpoints` (url, secret, enabled events, enabled/disabled, soft delete) and `webhook_deliveries` (status, attempts, next attempt, last response status/body ≤ 2 KB, last error, lease).
- **Endpoints API**: `POST/GET/PATCH/DELETE /v1/webhook_endpoints`, `POST /v1/webhook_endpoints/:id/test`, `GET /v1/webhook_endpoints/:id/deliveries`, `POST /v1/webhook_deliveries/:id/retry`. The `whsec_` secret is shown once. Audit rows for create/update/delete.
- **Outbox**: deliveries are inserted in the same transaction as the event.
- **`signature.ts`**: `PayLedger-Signature: t=<unix>,v1=<HMAC-SHA256(secret, "t.body")>`, and `verifyWebhookSignature()` for receivers (5-minute tolerance, `timingSafeEqual`, accepts several `v1` values for secret rotation).
- **`retry-schedule.ts`**: 10 s, 1 m, 5 m, 30 m, 2 h, 6 h, 24 h, ±20 % jitter, then `dead`.
- **`ssrf.ts` + `http-sender.ts`**: URL rules, private-range blocklist (incl. IPv6 and IPv4-mapped), SSRF-checked DNS lookup at connect time, 5 s timeout, no redirects.
- **`WebhookDispatcher.runOnce()`**: SKIP LOCKED claim + lease, parallel sends, result recording.
- **`JobScheduler`** + `worker.ts`: webhook delivery (1 s), payout settlement (10 s), idempotency cleanup (1 h), API-log cleanup (1 h, 7-day retention); advisory locks for exclusive jobs; graceful stop on SIGTERM.

## Tests (all passing)

- Unit (+46): signature round trip; changed body, wrong secret, malformed header, forged timestamp, old/future timestamps rejected; several `v1`s; retry delays and jitter bounds for every retry; 18 private addresses blocked and 6 public allowed; 9 unsafe URLs refused.
- Integration (+20) against a real local HTTP receiver: secret shown once; CRUD with audit; event-name validation; tenant isolation; payment → signed delivery verified with the helper, sent once; subscription/disabled filtering; rolled-back refund → no event, no delivery; 500 → retry in 10 s ±20 %, body ≤ 2 KB; 302 not followed; timeout; 8th failure → dead, Resend → succeeded; delete stops pending deliveries; test event to one endpoint; **two workers in parallel over 30 deliveries → each sent exactly once**; advisory lock makes a second worker skip; production rules refuse 6 unsafe URLs and a stored private URL is never contacted.
- Manual: `node dist/worker.js` starts the 4 jobs and stops cleanly on SIGTERM.

## Likely interview questions

1. **Why a transactional outbox instead of sending the webhook right after the payment?**
   If we send inside the transaction and it then rolls back, we announced a payment that never happened. If we send after commit and crash first, the notification is lost forever. Writing the delivery row in the same transaction gives "the event is delivered if and only if the payment committed", and a worker retries until it gets through.
2. **Is delivery exactly-once?**
   No — at-least-once. If the receiver processes the event and we crash before recording the 200, we send it again. Exactly-once across a network is not achievable without the receiver's cooperation, so every payload has an `id` and receivers de-duplicate on it. Deliveries can also arrive out of order; receivers should use `created` or re-fetch the object.
3. **How does the signature stop forgery and replay?**
   Only we and the merchant know the secret, so only we can compute the HMAC of the body. The timestamp is part of the signed string, so an attacker cannot re-send an old captured request with a new timestamp, and receivers reject anything older than 5 minutes. Comparison is constant-time so the signature cannot be guessed byte by byte from response timing.
4. **What is SSRF and how did you prevent it?**
   Server-side request forgery: the merchant chooses a URL and our server fetches it, so a URL pointing at `169.254.169.254` or `10.x` would let them reach our internal network. We allow only http/https, block private and link-local ranges, check again at connection time inside the DNS lookup (defeats DNS rebinding), and never follow redirects (defeats "public URL redirects to internal").
5. **How do several workers share the webhook queue safely?**
   `SELECT ... FOR UPDATE SKIP LOCKED` makes each worker take rows nobody else has locked, then a 60-second lease marks them taken while the HTTP call runs outside any transaction. If a worker dies, its lease expires and another worker picks the delivery up.
