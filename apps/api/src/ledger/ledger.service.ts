import { Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { Money } from '../common/money/money';
import { LedgerAccount } from './ledger-account.entity';
import {
  ACCOUNT_CODES,
  AccountType,
  balanceDelta,
  Direction,
  LedgerTransactionType,
} from './ledger.types';

export interface EntryInput {
  accountId: string;
  direction: Direction;
  amount: bigint;
}

export interface PostInput {
  type: LedgerTransactionType;
  currency: string;
  entries: EntryInput[];
  referenceType?: string;
  referenceId?: string;
  description?: string;
  reversesTransactionId?: string;
}

export interface PostedTransaction {
  id: string;
  type: LedgerTransactionType;
  currency: string;
  entries: EntryInput[];
}

/** A bug in OUR code (never a client mistake): the caller asked for an impossible posting. */
export class LedgerInvariantError extends Error {
  override name = 'LedgerInvariantError';
}

export interface LockedAccount {
  id: string;
  type: AccountType;
  currency: string;
  balance: bigint;
}

/**
 * The only code that writes to the ledger.
 *
 * Every method takes an EntityManager that is ALREADY inside a database transaction: the ledger
 * posting must commit or roll back together with the business change that caused it (e.g. the
 * payment becoming "succeeded"). The service never opens its own transaction.
 */
@Injectable()
export class LedgerService {
  /**
   * Returns the account, creating it on first use ("lazily", Section 5.2).
   * INSERT ... ON CONFLICT DO NOTHING makes two concurrent first uses safe: one inserts, the
   * other sees the conflict and simply reads the row.
   */
  async account(
    manager: EntityManager,
    params: { merchantId: string | null; code: string; type: AccountType; currency: string },
  ): Promise<LedgerAccount> {
    const { merchantId, code, type, currency } = params;
    await manager.query(
      `INSERT INTO ledger_accounts (merchant_id, code, type, currency)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT ON CONSTRAINT ledger_accounts_owner_code_currency DO NOTHING`,
      [merchantId, code, type, currency],
    );
    // IS NOT DISTINCT FROM treats NULL = NULL as true, so the same query finds system accounts
    // (merchant_id NULL) and merchant accounts.
    const rows: LedgerAccount[] = await manager
      .getRepository(LedgerAccount)
      .createQueryBuilder('a')
      .where('a.merchant_id IS NOT DISTINCT FROM :merchantId', { merchantId })
      .andWhere('a.code = :code AND a.currency = :currency', { code, currency })
      .getMany();
    if (rows.length !== 1) {
      throw new LedgerInvariantError(
        `Expected one ${code}/${currency} account, found ${rows.length}`,
      );
    }
    const account = rows[0];
    if (account.type !== type) {
      throw new LedgerInvariantError(
        `Account ${code} exists with type ${account.type}, not ${type}`,
      );
    }
    return account;
  }

  platformCash(manager: EntityManager, currency: string): Promise<LedgerAccount> {
    return this.account(manager, {
      merchantId: null,
      code: ACCOUNT_CODES.platformCash,
      type: 'asset',
      currency,
    });
  }

  platformFeeRevenue(manager: EntityManager, currency: string): Promise<LedgerAccount> {
    return this.account(manager, {
      merchantId: null,
      code: ACCOUNT_CODES.platformFeeRevenue,
      type: 'revenue',
      currency,
    });
  }

  merchantPayable(
    manager: EntityManager,
    merchantId: string,
    currency: string,
  ): Promise<LedgerAccount> {
    return this.account(manager, {
      merchantId,
      code: ACCOUNT_CODES.merchantPayable,
      type: 'liability',
      currency,
    });
  }

  /**
   * Posts one balanced ledger transaction and updates the cached account balances.
   *
   * Steps:
   *  1. Check the entries in code first (clear error messages for our own bugs).
   *  2. Lock every touched account row, in ascending id order (Section 5.5). Two postings that
   *     touch the same accounts always lock them in the same order, so they can wait for each
   *     other but can never deadlock.
   *  3. Insert the transaction and its entries.
   *  4. Update each account's balance by the net effect of its entries.
   * The database re-checks the balance at COMMIT with a deferred constraint trigger.
   */
  async post(manager: EntityManager, input: PostInput): Promise<PostedTransaction> {
    assertBalanced(input.entries);

    const accountIds = [...new Set(input.entries.map((e) => e.accountId))].sort();
    const locked = await this.lockAccounts(manager, accountIds);
    if (locked.length !== accountIds.length) {
      throw new LedgerInvariantError('Posting refers to an account that does not exist');
    }
    for (const account of locked) {
      if (account.currency !== input.currency) {
        throw new LedgerInvariantError(
          `Account ${account.id} is ${account.currency}, posting is ${input.currency}`,
        );
      }
    }

    const [{ id }]: { id: string }[] = await manager.query(
      `INSERT INTO ledger_transactions (type, reference_type, reference_id, description, reverses_transaction_id)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [
        input.type,
        input.referenceType ?? null,
        input.referenceId ?? null,
        input.description ?? null,
        input.reversesTransactionId ?? null,
      ],
    );

    for (const entry of input.entries) {
      await manager.query(
        `INSERT INTO ledger_entries (transaction_id, account_id, direction, amount, currency)
         VALUES ($1, $2, $3, $4, $5)`,
        [id, entry.accountId, entry.direction, entry.amount.toString(), input.currency],
      );
    }

    const typeById = new Map(locked.map((a) => [a.id, a.type]));
    const deltaById = new Map<string, bigint>();
    for (const entry of input.entries) {
      const delta = balanceDelta(typeById.get(entry.accountId)!, entry.direction, entry.amount);
      deltaById.set(entry.accountId, (deltaById.get(entry.accountId) ?? 0n) + delta);
    }
    for (const accountId of accountIds) {
      await manager.query(`UPDATE ledger_accounts SET balance = balance + $2 WHERE id = $1`, [
        accountId,
        deltaById.get(accountId)!.toString(),
      ]);
    }

    return { id, type: input.type, currency: input.currency, entries: input.entries };
  }

  /**
   * Locks accounts (FOR UPDATE) in ascending id order and returns their current state.
   * Callers that must read a balance before posting (payouts) lock through here, with EVERY
   * account the posting will touch, so all code paths take locks in the same global order.
   * Locking a row this transaction already holds is a no-op, so post() can lock again.
   */
  async lockAccounts(manager: EntityManager, ids: string[]): Promise<LockedAccount[]> {
    const rows: (Omit<LockedAccount, 'balance'> & { balance: string })[] = await manager.query(
      `SELECT id, type, currency, balance::text AS balance FROM ledger_accounts
        WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
      [[...new Set(ids)].sort()],
    );
    return rows.map((r) => ({ ...r, balance: BigInt(r.balance) }));
  }

  /**
   * Fixes a mistake the only way an append-only ledger allows: a new transaction with every
   * entry flipped (debit <-> credit). The original stays visible forever. A unique index makes
   * a second reversal of the same transaction impossible.
   */
  async reverse(
    manager: EntityManager,
    transactionId: string,
    description?: string,
  ): Promise<PostedTransaction> {
    const entries: {
      account_id: string;
      direction: Direction;
      amount: string;
      currency: string;
    }[] = await manager.query(
      `SELECT account_id, direction, amount, currency FROM ledger_entries WHERE transaction_id = $1 ORDER BY id`,
      [transactionId],
    );
    if (entries.length === 0)
      throw new LedgerInvariantError(`No ledger transaction ${transactionId}`);
    return this.post(manager, {
      type: 'reversal',
      currency: entries[0].currency,
      reversesTransactionId: transactionId,
      description: description ?? `Reversal of ${transactionId}`,
      entries: entries.map((e) => ({
        accountId: e.account_id,
        direction: e.direction === 'debit' ? 'credit' : 'debit',
        amount: BigInt(e.amount),
      })),
    });
  }

  // ---- The three money movements of Section 5.2 ------------------------------------------

  /**
   * A successful charge. Example, 10,000 usd with a 320 fee:
   *   debit  platform_cash          10,000   (the platform received the money)
   *   credit merchant_payable        9,680   (it now owes the merchant the net)
   *   credit platform_fee_revenue      320   (and earned its fee)
   */
  async postCapture(
    manager: EntityManager,
    p: { merchantId: string; amount: Money; fee: Money; paymentIntentId: string },
  ): Promise<PostedTransaction> {
    const net = p.amount.subtract(p.fee);
    if (net.isNegative()) throw new LedgerInvariantError('Fee is larger than the charge');
    const currency = p.amount.currency;
    const cash = await this.platformCash(manager, currency);
    const payable = await this.merchantPayable(manager, p.merchantId, currency);
    const revenue = await this.platformFeeRevenue(manager, currency);
    const entries: EntryInput[] = [
      { accountId: cash.id, direction: 'debit', amount: p.amount.amount },
      { accountId: payable.id, direction: 'credit', amount: net.amount },
      { accountId: revenue.id, direction: 'credit', amount: p.fee.amount },
    ].filter((e) => e.amount > 0n) as EntryInput[];
    return this.post(manager, {
      type: 'capture',
      currency,
      referenceType: 'payment_intent',
      referenceId: p.paymentIntentId,
      description: `Capture of payment ${p.paymentIntentId}`,
      entries,
    });
  }

  /**
   * A refund. Fees are not returned (as with Stripe), so the merchant bears the full amount:
   *   debit merchant_payable / credit platform_cash
   */
  async postRefund(
    manager: EntityManager,
    p: { merchantId: string; amount: Money; refundId: string },
  ): Promise<PostedTransaction> {
    return this.postMerchantOutflow(
      manager,
      'refund',
      'refund',
      p.merchantId,
      p.amount,
      p.refundId,
    );
  }

  /** A payout to the merchant's bank: debit merchant_payable / credit platform_cash. */
  async postPayout(
    manager: EntityManager,
    p: { merchantId: string; amount: Money; payoutId: string },
  ): Promise<PostedTransaction> {
    return this.postMerchantOutflow(
      manager,
      'payout',
      'payout',
      p.merchantId,
      p.amount,
      p.payoutId,
    );
  }

  private async postMerchantOutflow(
    manager: EntityManager,
    type: 'refund' | 'payout',
    referenceType: string,
    merchantId: string,
    amount: Money,
    referenceId: string,
  ): Promise<PostedTransaction> {
    const payable = await this.merchantPayable(manager, merchantId, amount.currency);
    const cash = await this.platformCash(manager, amount.currency);
    return this.post(manager, {
      type,
      currency: amount.currency,
      referenceType,
      referenceId,
      description: `${type === 'refund' ? 'Refund' : 'Payout'} ${referenceId}`,
      entries: [
        { accountId: payable.id, direction: 'debit', amount: amount.amount },
        { accountId: cash.id, direction: 'credit', amount: amount.amount },
      ],
    });
  }

  // ---- Reading the ledger ------------------------------------------------------------------

  /**
   * Trial balance per currency: total debits vs total credits over all entries, and the
   * accounting equation  assets + expenses = liabilities + revenue + equity  over the cached
   * account balances. Both must hold at all times.
   */
  async trialBalance(manager: EntityManager): Promise<TrialBalance[]> {
    const totals: { currency: string; debits: string; credits: string }[] = await manager.query(
      `SELECT currency,
              COALESCE(sum(amount) FILTER (WHERE direction = 'debit'), 0)::text  AS debits,
              COALESCE(sum(amount) FILTER (WHERE direction = 'credit'), 0)::text AS credits
         FROM ledger_entries GROUP BY currency`,
    );
    const byType: { currency: string; type: AccountType; total: string }[] = await manager.query(
      `SELECT currency, type, sum(balance)::text AS total FROM ledger_accounts GROUP BY currency, type`,
    );

    const currencies = [
      ...new Set([...totals.map((t) => t.currency), ...byType.map((t) => t.currency)]),
    ].sort();
    return currencies.map((currency) => {
      const t = totals.find((x) => x.currency === currency);
      const sum = (type: AccountType) =>
        BigInt(byType.find((x) => x.currency === currency && x.type === type)?.total ?? '0');
      const balances = {
        asset: sum('asset'),
        liability: sum('liability'),
        revenue: sum('revenue'),
        expense: sum('expense'),
        equity: sum('equity'),
      };
      const debits = BigInt(t?.debits ?? '0');
      const credits = BigInt(t?.credits ?? '0');
      return {
        currency,
        debits,
        credits,
        balances,
        debitsEqualCredits: debits === credits,
        equationHolds:
          balances.asset + balances.expense ===
          balances.liability + balances.revenue + balances.equity,
      };
    });
  }

  /** Accounts whose cached balance differs from the balance recomputed from their entries. */
  async accountsWithWrongBalance(
    manager: EntityManager,
  ): Promise<{ accountId: string; cached: bigint; recomputed: bigint }[]> {
    const rows: { id: string; cached: string; recomputed: string }[] = await manager.query(
      `SELECT a.id, a.balance::text AS cached,
              COALESCE(sum(CASE WHEN e.direction = (CASE WHEN a.type IN ('asset','expense') THEN 'debit' ELSE 'credit' END)
                                THEN e.amount ELSE -e.amount END), 0)::text AS recomputed
         FROM ledger_accounts a LEFT JOIN ledger_entries e ON e.account_id = a.id
        GROUP BY a.id, a.balance
       HAVING a.balance <> COALESCE(sum(CASE WHEN e.direction = (CASE WHEN a.type IN ('asset','expense') THEN 'debit' ELSE 'credit' END)
                                THEN e.amount ELSE -e.amount END), 0)`,
    );
    return rows.map((r) => ({
      accountId: r.id,
      cached: BigInt(r.cached),
      recomputed: BigInt(r.recomputed),
    }));
  }
}

export interface TrialBalance {
  currency: string;
  debits: bigint;
  credits: bigint;
  balances: Record<AccountType, bigint>;
  debitsEqualCredits: boolean;
  equationHolds: boolean;
}

/** Pure check used before touching the database; exported for unit tests. */
export function assertBalanced(entries: EntryInput[]): void {
  if (entries.length < 2)
    throw new LedgerInvariantError('A ledger transaction needs at least two entries');
  let debits = 0n;
  let credits = 0n;
  for (const entry of entries) {
    if (typeof entry.amount !== 'bigint' || entry.amount <= 0n) {
      throw new LedgerInvariantError('Entry amounts must be positive bigints');
    }
    if (entry.direction === 'debit') debits += entry.amount;
    else if (entry.direction === 'credit') credits += entry.amount;
    else throw new LedgerInvariantError(`Unknown direction ${String(entry.direction)}`);
  }
  if (debits !== credits) {
    throw new LedgerInvariantError(`Unbalanced posting: debits ${debits} <> credits ${credits}`);
  }
}
