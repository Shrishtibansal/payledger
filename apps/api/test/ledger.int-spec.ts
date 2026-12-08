import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { inTransaction } from '../src/common/db/transaction';
import { Money } from '../src/common/money/money';
import { LedgerService } from '../src/ledger/ledger.service';
import { openTestDataSources, resetDatabase } from './setup/db';

/**
 * The ledger against a real PostgreSQL, connected as the restricted application role.
 * These tests prove the database itself (triggers, constraints, privileges) protects the money,
 * not only our TypeScript.
 */
describe('Ledger (integration)', () => {
  let app: DataSource;
  let owner: DataSource;
  const ledger = new LedgerService();
  const usd = (n: number) => Money.of(BigInt(n), 'usd');

  beforeAll(async () => {
    ({ app, owner } = await openTestDataSources());
  });
  afterAll(async () => {
    await app.destroy();
    await owner.destroy();
  });
  beforeEach(() => resetDatabase(owner));

  const tx = <T>(work: (m: EntityManager) => Promise<T>) => inTransaction(app, work);

  async function balances(merchantId: string, currency = 'usd') {
    return tx(async (m) => ({
      cash: (await ledger.platformCash(m, currency)).balance,
      revenue: (await ledger.platformFeeRevenue(m, currency)).balance,
      payable: (await ledger.merchantPayable(m, merchantId, currency)).balance,
    }));
  }

  it('posts the worked capture example: 10,000 charge, 320 fee', async () => {
    const merchantId = randomUUID();
    const posted = await tx((m) =>
      ledger.postCapture(m, {
        merchantId,
        amount: usd(10_000),
        fee: usd(320),
        paymentIntentId: randomUUID(),
      }),
    );

    expect(posted.entries).toHaveLength(3);
    expect(await balances(merchantId)).toEqual({ cash: 10_000n, payable: 9_680n, revenue: 320n });
  });

  it('refund and payout move money out of the merchant balance', async () => {
    const merchantId = randomUUID();
    await tx((m) =>
      ledger.postCapture(m, {
        merchantId,
        amount: usd(10_000),
        fee: usd(320),
        paymentIntentId: randomUUID(),
      }),
    );
    await tx((m) =>
      ledger.postRefund(m, { merchantId, amount: usd(2_000), refundId: randomUUID() }),
    );
    await tx((m) =>
      ledger.postPayout(m, { merchantId, amount: usd(7_680), payoutId: randomUUID() }),
    );

    // The fee stays with the platform; the merchant is fully paid out.
    expect(await balances(merchantId)).toEqual({ cash: 320n, payable: 0n, revenue: 320n });
  });

  it('allows a merchant balance to go negative through a refund (the merchant owes the platform)', async () => {
    const merchantId = randomUUID();
    await tx((m) =>
      ledger.postCapture(m, {
        merchantId,
        amount: usd(1_000),
        fee: usd(59),
        paymentIntentId: randomUUID(),
      }),
    );
    await tx((m) =>
      ledger.postRefund(m, { merchantId, amount: usd(1_000), refundId: randomUUID() }),
    );

    expect((await balances(merchantId)).payable).toBe(-59n);
  });

  describe('the database refuses bad postings at COMMIT', () => {
    async function twoAccounts(m: EntityManager) {
      const merchantId = randomUUID();
      return {
        cash: await ledger.platformCash(m, 'usd'),
        payable: await ledger.merchantPayable(m, merchantId, 'usd'),
      };
    }

    it('rejects an unbalanced transaction written with raw SQL (bypassing the service)', async () => {
      const work = tx(async (m) => {
        const { cash, payable } = await twoAccounts(m);
        const [{ id }] = await m.query(
          `INSERT INTO ledger_transactions (type) VALUES ('capture') RETURNING id`,
        );
        await m.query(
          `INSERT INTO ledger_entries (transaction_id, account_id, direction, amount, currency)
           VALUES ($1, $2, 'debit', 100, 'usd'), ($1, $3, 'credit', 99, 'usd')`,
          [id, cash.id, payable.id],
        );
      });

      await expect(work).rejects.toThrow(/unbalanced/);
      const [{ count }] = await app.query(`SELECT count(*)::int AS count FROM ledger_entries`);
      expect(count).toBe(0); // nothing was saved
    });

    it('rejects a transaction with no entries', async () => {
      const work = tx((m) => m.query(`INSERT INTO ledger_transactions (type) VALUES ('payout')`));
      await expect(work).rejects.toThrow(/0 entries/);
    });

    it('rejects mixed currencies inside one transaction', async () => {
      const work = tx(async (m) => {
        const cashUsd = await ledger.platformCash(m, 'usd');
        const cashInr = await ledger.platformCash(m, 'inr');
        const [{ id }] = await m.query(
          `INSERT INTO ledger_transactions (type) VALUES ('capture') RETURNING id`,
        );
        await m.query(
          `INSERT INTO ledger_entries (transaction_id, account_id, direction, amount, currency)
           VALUES ($1, $2, 'debit', 100, 'usd'), ($1, $3, 'credit', 100, 'inr')`,
          [id, cashUsd.id, cashInr.id],
        );
      });
      await expect(work).rejects.toThrow(/mixes currencies/);
    });

    it('rejects an entry whose currency differs from its account', async () => {
      const work = tx(async (m) => {
        const { cash, payable } = await twoAccounts(m);
        const [{ id }] = await m.query(
          `INSERT INTO ledger_transactions (type) VALUES ('capture') RETURNING id`,
        );
        await m.query(
          `INSERT INTO ledger_entries (transaction_id, account_id, direction, amount, currency)
           VALUES ($1, $2, 'debit', 100, 'inr'), ($1, $3, 'credit', 100, 'inr')`,
          [id, cash.id, payable.id],
        );
      });
      await expect(work).rejects.toThrow(/another currency/);
    });

    it('the service refuses an unbalanced posting before touching the database', async () => {
      const work = tx(async (m) => {
        const { cash, payable } = await twoAccounts(m);
        return ledger.post(m, {
          type: 'capture',
          currency: 'usd',
          entries: [
            { accountId: cash.id, direction: 'debit', amount: 100n },
            { accountId: payable.id, direction: 'credit', amount: 1n },
          ],
        });
      });
      await expect(work).rejects.toThrow(/Unbalanced posting/);
    });
  });

  describe('append-only history', () => {
    beforeEach(() =>
      tx((m) =>
        ledger.postCapture(m, {
          merchantId: randomUUID(),
          amount: usd(500),
          fee: usd(45),
          paymentIntentId: randomUUID(),
        }),
      ),
    );

    it('the application role has no UPDATE or DELETE privilege on ledger rows', async () => {
      await expect(app.query(`UPDATE ledger_entries SET amount = 1`)).rejects.toThrow(
        /permission denied/,
      );
      await expect(app.query(`DELETE FROM ledger_entries`)).rejects.toThrow(/permission denied/);
      await expect(app.query(`DELETE FROM ledger_transactions`)).rejects.toThrow(
        /permission denied/,
      );
    });

    it('even the owner role is stopped by the append-only trigger', async () => {
      await expect(owner.query(`UPDATE ledger_entries SET amount = 1`)).rejects.toThrow(
        /append-only/,
      );
      await expect(owner.query(`DELETE FROM ledger_transactions`)).rejects.toThrow(/append-only/);
    });
  });

  it('reverses a transaction exactly once', async () => {
    const merchantId = randomUUID();
    const capture = await tx((m) =>
      ledger.postCapture(m, {
        merchantId,
        amount: usd(10_000),
        fee: usd(320),
        paymentIntentId: randomUUID(),
      }),
    );

    await tx((m) => ledger.reverse(m, capture.id));
    expect(await balances(merchantId)).toEqual({ cash: 0n, payable: 0n, revenue: 0n });

    await expect(tx((m) => ledger.reverse(m, capture.id))).rejects.toThrow(/reverses_once/);
    // The original entries are still there: 3 original + 3 reversal.
    const [{ count }] = await app.query(`SELECT count(*)::int AS count FROM ledger_entries`);
    expect(count).toBe(6);
  });

  it('keeps cached balances equal to the entries and the trial balance holding', async () => {
    const merchants = [randomUUID(), randomUUID()];
    for (const [i, merchantId] of merchants.entries()) {
      await tx((m) =>
        ledger.postCapture(m, {
          merchantId,
          amount: usd(1_000 * (i + 1)),
          fee: usd(59 + i),
          paymentIntentId: randomUUID(),
        }),
      );
    }
    await tx((m) =>
      ledger.postCapture(m, {
        merchantId: merchants[0],
        amount: Money.of(50_000n, 'inr'),
        fee: Money.of(1_650n, 'inr'),
        paymentIntentId: randomUUID(),
      }),
    );
    await tx((m) =>
      ledger.postRefund(m, { merchantId: merchants[1], amount: usd(300), refundId: randomUUID() }),
    );

    const trial = await tx((m) => ledger.trialBalance(m));
    expect(trial.map((t) => t.currency)).toEqual(['inr', 'usd']);
    for (const t of trial) {
      expect(t.debitsEqualCredits).toBe(true);
      expect(t.equationHolds).toBe(true);
    }
    expect(await tx((m) => ledger.accountsWithWrongBalance(m))).toEqual([]);
  });

  it('creates each system account once even when many transactions race to create it', async () => {
    await Promise.all(Array.from({ length: 10 }, () => tx((m) => ledger.platformCash(m, 'jpy'))));
    const [{ count }] = await app.query(
      `SELECT count(*)::int AS count FROM ledger_accounts WHERE code = 'platform_cash' AND currency = 'jpy'`,
    );
    expect(count).toBe(1);
  });

  it('parallel postings over the same accounts never deadlock and never lose an update', async () => {
    const [m1, m2] = [randomUUID(), randomUUID()];
    // Create the accounts first so every posting below contends for the same rows.
    await balances(m1);
    await balances(m2);

    // Half the postings list the accounts in one order, half in the reverse order. Without
    // sorted locking, two of these would wait for each other forever (a deadlock).
    const ids = await tx(async (m) => ({
      p1: (await ledger.merchantPayable(m, m1, 'usd')).id,
      p2: (await ledger.merchantPayable(m, m2, 'usd')).id,
    }));
    const transfers = Array.from({ length: 40 }, (_, i) =>
      tx((m) =>
        ledger.post(m, {
          type: 'payout',
          currency: 'usd',
          entries:
            i % 2 === 0
              ? [
                  { accountId: ids.p1, direction: 'debit', amount: 10n },
                  { accountId: ids.p2, direction: 'credit', amount: 10n },
                ]
              : [
                  { accountId: ids.p2, direction: 'credit', amount: 10n },
                  { accountId: ids.p1, direction: 'debit', amount: 10n },
                ],
        }),
      ),
    );
    await Promise.all(transfers);

    expect((await balances(m1)).payable).toBe(-400n);
    expect((await balances(m2)).payable).toBe(400n);
    expect(await tx((m) => ledger.accountsWithWrongBalance(m))).toEqual([]);
  });
});
