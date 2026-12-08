# Phase 7: Reliability

## What was built

- **Stuck-payment recovery** (`recovery/`): every 30 s, intents `processing` for > 60 s are resolved by asking the processor about the saved attempt reference — approved → succeeded + capture; declined → requires_payment_method with the decline code; never seen → requires_payment_method / `processing_error`.
- **Reconciliation** (`reconciliation/`): 7 checks in one snapshot — transactions balanced; debits = credits per currency; cached balances = recomputed; accounting equation; captures match succeeded payments (exactly one, right amount, none for others); refunds within capture and each posted; payouts posted. Stored in `reconciliation_runs` (migration `Reconciliation`); daily job + on demand.
- **Admin endpoints** (role admin): `GET /admin/trial-balance`, `POST /admin/reconciliation/run` (audited), `GET /admin/reconciliation/runs`.
- **Metrics** at `/metrics`: request duration histogram by route pattern and status, `payledger_payments_total{status}`, `payledger_webhook_deliveries_total{result}`, `payledger_reconciliation_last_status`, default Node metrics.
- Jobs registered: stuck-payment-recovery (30 s), reconciliation (24 h), both advisory-locked.
- **Property-based test** with fast-check.

## Tests (all passing)

Integration (+13):

- crash after the processor approved → recovered to succeeded with the capture and the event, reconciliation passes;
- crash after a decline → decline applied;
- processor never saw it → `processing_error`, nothing posted;
- the 0119 card is left alone while recent and recovered once old;
- **three concurrent recoveries → exactly one capture**;
- reconciliation **passes on a busy ledger** (two merchants, two currencies, refund, payout) and **fails on each kind of tampering**: an edited cached balance, a payment marked succeeded without a capture, a refund or payout without a ledger transaction, and an entry changed with the triggers disabled;
- admin routes: 401 / 403 for merchants, working for admins, audited;
- metrics use route patterns, no ids, counters move by exactly one per payment;
- **property test**: 15 random sequences of up to 10 captures/refunds/payouts — every API answer matches a small model of the rules, the balance matches the model, and all 7 reconciliation checks pass.

## Likely interview questions

1. **Your server crashes right after the processor charged the card. What happens?**
   The intent stays `processing` with the attempt reference we saved before calling the processor. After 60 s the recovery job asks the processor about that reference, gets "approved", and applies it with the same code as a normal confirm: succeeded, ledger capture, event, all in one transaction. The customer is charged once and the merchant is credited once.
2. **Why wait 60 seconds before recovering?**
   A confirm that is merely slow is still legitimately in flight; recovering it early would race it. The race is harmless (both paths lock the intent and check it is still `processing`), but waiting avoids needless work and confusing logs.
3. **What does reconciliation catch that the database constraints don't?**
   Constraints guard single statements and transactions. Reconciliation checks relationships across tables: a payment marked succeeded with no capture, a refund row with no ledger posting, a cached balance edited by hand. It is the audit that proves the whole system agrees with itself, and it alerts (metric = 0) if it doesn't.
4. **What is property-based testing and what did it give you here?**
   Instead of hand-picking examples, you state a rule that must hold for all inputs and the library generates hundreds of random inputs, shrinking any failure to the smallest one. Here: for any sequence of captures, refunds and payouts, the API agrees with a tiny model and the books reconcile. It explores orderings I would never write by hand (refund after payout to zero, refunds of the last cent).
5. **Why must metric labels not contain ids?**
   Each distinct label combination is a separate time series stored by Prometheus. Payment ids would create millions of series and exhaust its memory. Labels must have a small fixed set of values — route patterns, statuses, results.
