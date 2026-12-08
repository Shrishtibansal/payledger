# Phase 1: Money + ledger

## What was built

- **Money** (`common/money/`) — amounts are `bigint` minor units (cents, paise, yen), never floats. `Money` refuses to add different currencies. `platformFee` = 2.9% rounded half-up + a flat fee per currency (usd 30, inr 200, jpy 30). `checkAmount` validates client input (integer, ≥ minimum, ≤ 99,999,999, supported currency).
- **Ledger tables** (migration `Ledger`): `ledger_accounts`, `ledger_transactions`, `ledger_entries`.
- **Database-enforced rules**
  - CHECK: amounts > 0, direction is debit/credit, a reversal must point at the transaction it reverses.
  - Append-only triggers: any UPDATE or DELETE of entries/transactions raises an error, even for the owner role.
  - Deferred balance trigger: at COMMIT, every ledger transaction must have ≥2 entries, equal debits and credits, one currency, matching account currencies.
  - Privileges: the app role can only INSERT/SELECT ledger history.
  - A unique partial index: a transaction can be reversed at most once.
- **`LedgerService`** — the only writer: lazy account creation, `post()` with sorted row locks, `reverse()`, the three money movements (capture, refund, payout), `trialBalance()` and `accountsWithWrongBalance()`.

## The worked example (Section 5.2)

A 100.00 usd charge with a 3.20 fee:

| Account              | Type      | Debit  | Credit | Balance after |
| -------------------- | --------- | ------ | ------ | ------------- |
| platform_cash        | asset     | 10,000 |        | 10,000        |
| merchant_payable     | liability |        | 9,680  | 9,680         |
| platform_fee_revenue | revenue   |        | 320    | 320           |

Assets (10,000) = liabilities (9,680) + revenue (320). The integration test checks exactly these numbers.

## Tests (all passing)

- Unit (+21): money arithmetic and fee rounding, a loop comparing the fee with exact math, amount validation boundaries, `assertBalanced`, normal-balance rules.
- Integration (+14, real Postgres, as the restricted app role): worked capture example; refund + payout; negative merchant balance; raw-SQL unbalanced / empty / mixed-currency / wrong-account-currency transactions rejected at COMMIT with nothing saved; app role gets `permission denied` on UPDATE/DELETE; owner role stopped by the append-only trigger; reversal posts flipped entries and a second reversal fails; trial balance and recomputed balances hold across two currencies; ten racing creations make one system account; 40 parallel opposite-order postings finish without deadlock or lost updates.

## Likely interview questions

1. **Why bigint minor units and not decimals or floats?**
   Floats cannot represent 0.10 exactly, so sums drift. Integer minor units make every amount exact and every comparison trivial. `bigint` in both Postgres and TypeScript avoids JavaScript's 2^53 limit; the API still sends JSON numbers because the maximum amount (99,999,999) is far below that limit.
2. **What is double-entry and why use it for a payments API?**
   Every movement is recorded twice, as a debit on one account and an equal credit on another, so money is never created or destroyed by a bug — it can only move. The trial balance (total debits = total credits) and the accounting equation are cheap global checks that the books are consistent.
3. **How do you stop someone editing a ledger row?**
   Three layers: the service never issues UPDATE/DELETE; the app's database role has no UPDATE/DELETE privilege on those tables; and a trigger refuses UPDATE/DELETE for everyone, even the owner. Mistakes are fixed with a reversing transaction, so the history of what happened is never lost.
4. **Why is the balance check a deferred trigger and not a CHECK constraint?**
   A CHECK sees one row; balance is a property of all entries of a transaction. The entries are inserted one by one, so the check must wait until the transaction is complete — `DEFERRABLE INITIALLY DEFERRED` runs it at COMMIT, and a failure rolls back everything, including the payment status change.
5. **How do you avoid deadlocks when two payments touch the same accounts?**
   Lock every account the posting touches in one statement, sorted by id. Deadlocks need a cycle (A waits for B while B waits for A); a single global order makes cycles impossible, so concurrent postings just queue. The test proves it with 40 parallel postings, half in reverse order.
