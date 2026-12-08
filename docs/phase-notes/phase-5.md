# Phase 5: Refunds, payouts and balance

## What was built

- **Migration `RefundsPayouts`**: `refunds` (amount > 0, reason enum) and `payouts` (pending/paid, a CHECK that `paid_at` is set exactly when paid).
- **Refunds** — `POST /v1/refunds` (Idempotency-Key required), `GET /v1/refunds`, `GET /v1/refunds/:id`. Full by default, partial allowed; locks the payment intent so refunds of one payment run one at a time; ledger `debit merchant_payable / credit platform_cash`; `refund.created` event and audit row.
- **Payouts** — `POST /v1/payouts` (Idempotency-Key required), list, get. Locks the accounts, checks the balance under the lock, 422 `insufficient_balance`. `settleDue()` job marks payouts paid after `PAYOUT_DELAY_SECONDS` (30) with `FOR UPDATE SKIP LOCKED`, emits `payout.paid`.
- **Balance** — `GET /v1/balance` (available per currency) and `GET /v1/balance_transactions` (charge/refund/payout/adjustment with amount, fee, net, running balance, source, cursor `bt_<id>`).
- `LedgerService.lockAccounts()` (see D-023).

## Worked example (all numbers checked by a test)

| Step          | Amount | Fee | Net    | Balance after |
| ------------- | ------ | --- | ------ | ------------- |
| charge 100.00 | 10,000 | 320 | 9,680  | 9,680         |
| charge 20.00  | 2,000  | 88  | 1,912  | 11,592        |
| refund 10.00  | −1,000 | 0   | −1,000 | 10,592        |
| payout 50.00  | −5,000 | 0   | −5,000 | 5,592         |

## Tests (all passing)

Integration (+12): default full refund and fee not returned (balance −320); partial refunds up to the total, then 400/409; key required, unpaid intent 409, another merchant's payment 400; event and audit with the API key as actor; **50 parallel refunds of 300 on 10,000 → exactly 33 succeed (9,900)**; payout and 422 insufficient balance (also for a currency with no balance); settlement job pays only due payouts and emits `payout.paid`; payout validation; **50 parallel payouts of 500 on 9,680 → exactly 19 succeed, balance 180**; negative balance only through refunds; balance transactions with correct running balance across pages; currencies kept apart; **mixed parallel load with no deadlocks, trial balance and recomputed balances exact**.

## Likely interview questions

1. **How do you stop two refunds from together exceeding the payment?**
   Both lock the payment intent row (`FOR UPDATE`) before summing previous refunds. The second waits until the first commits, then its sum includes the first refund. Without the lock, both would read "nothing refunded yet" and both succeed. The test fires 50 at once and gets exactly 33.
2. **Why lock before reading the balance for a payout?**
   "Read balance, then pay out" is check-then-act. Without a lock, two payouts both see 9,680 and both pay 9,000. Locking the account row first makes the second payout wait and then see the reduced balance.
3. **How do you avoid deadlocks when payouts, refunds and captures touch the same accounts?**
   A global lock order: payment intent first (if any), then ledger accounts by ascending id, always all of them up front. Deadlocks need two transactions to wait on each other in a cycle; a single order makes a cycle impossible. A mixed-load test checks it.
4. **Why may the balance go negative?**
   A refund must be honoured even if the money has already been paid out — the customer is owed it. So refunds may take the merchant negative (the merchant now owes the platform), but a payout never may. Real processors work this way and recover the debt from future charges.
5. **Where does the running balance come from?**
   It is not stored; a window function sums the merchant's ledger entries in order. Because it is derived from the ledger, it can never disagree with it, and computing it before pagination keeps every page correct.
