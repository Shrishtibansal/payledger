import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The double-entry ledger (Section 5.2).
 *
 * Safety is enforced by PostgreSQL itself, not only by application code:
 *  1. CHECK constraints: amounts are positive, directions are 'debit' or 'credit'.
 *  2. Row triggers that refuse any UPDATE or DELETE of entries and transactions (append-only).
 *  3. A DEFERRED constraint trigger that, at COMMIT, refuses a ledger transaction whose debits do
 *     not equal its credits, that has fewer than two entries, mixes currencies, or posts to an
 *     account of another currency.
 *  4. The application role loses UPDATE/DELETE privileges on the ledger tables entirely.
 */
export class Ledger1765200000002 implements MigrationInterface {
  name = 'Ledger1765200000002';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE ledger_accounts (
        id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        merchant_id uuid NULL,                       -- NULL = platform (system) account
        code        text NOT NULL,                   -- e.g. platform_cash, merchant_payable
        type        text NOT NULL CHECK (type IN ('asset', 'liability', 'revenue', 'expense', 'equity')),
        currency    text NOT NULL,
        balance     bigint NOT NULL DEFAULT 0,       -- signed, in the account's normal direction
        created_at  timestamptz NOT NULL DEFAULT now(),
        -- NULLS NOT DISTINCT: without it, two system accounts (merchant_id NULL) with the same
        -- code and currency would both be allowed, because NULL <> NULL in a normal unique index.
        CONSTRAINT ledger_accounts_owner_code_currency UNIQUE NULLS NOT DISTINCT (merchant_id, code, currency)
      )`);

    await q.query(`
      CREATE TABLE ledger_transactions (
        id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        type                    text NOT NULL CHECK (type IN ('capture', 'refund', 'payout', 'reversal')),
        reference_type          text NULL,           -- e.g. payment_intent, refund, payout
        reference_id            uuid NULL,
        description             text NULL,
        reverses_transaction_id uuid NULL REFERENCES ledger_transactions(id),
        effective_at            timestamptz NOT NULL DEFAULT now(),
        created_at              timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT ledger_transactions_reversal_type CHECK ((type = 'reversal') = (reverses_transaction_id IS NOT NULL))
      )`);
    // A transaction can be reversed at most once.
    await q.query(
      `CREATE UNIQUE INDEX ledger_transactions_reverses_once ON ledger_transactions (reverses_transaction_id) WHERE reverses_transaction_id IS NOT NULL`,
    );
    await q.query(
      `CREATE INDEX ledger_transactions_reference ON ledger_transactions (reference_type, reference_id)`,
    );

    await q.query(`
      CREATE TABLE ledger_entries (
        id             bigserial PRIMARY KEY,
        transaction_id uuid NOT NULL REFERENCES ledger_transactions(id),
        account_id     uuid NOT NULL REFERENCES ledger_accounts(id),
        direction      text NOT NULL CHECK (direction IN ('debit', 'credit')),
        amount         bigint NOT NULL CHECK (amount > 0),
        currency       text NOT NULL,
        created_at     timestamptz NOT NULL DEFAULT now()
      )`);
    await q.query(`CREATE INDEX ledger_entries_account ON ledger_entries (account_id)`);
    await q.query(`CREATE INDEX ledger_entries_transaction ON ledger_entries (transaction_id)`);

    // --- 2. Append-only: refuse UPDATE and DELETE for everyone (even the owner role). -------
    await q.query(`
      CREATE FUNCTION forbid_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION '% is append-only: % is not allowed. Post a reversing transaction instead.',
          TG_TABLE_NAME, TG_OP USING ERRCODE = 'P0001';
      END $$`);
    for (const table of ['ledger_entries', 'ledger_transactions']) {
      await q.query(`
        CREATE TRIGGER ${table}_append_only BEFORE UPDATE OR DELETE ON ${table}
        FOR EACH ROW EXECUTE FUNCTION forbid_mutation()`);
    }

    // --- 3. Balanced at COMMIT ------------------------------------------------------------
    // DEFERRABLE INITIALLY DEFERRED: the check waits until COMMIT, so entries can be inserted
    // one by one inside the transaction. If the final state is unbalanced the whole COMMIT fails
    // and nothing (entries, balances, the payment status) is saved.
    await q.query(`
      CREATE FUNCTION assert_ledger_transaction_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE
        tx_id        uuid;
        entry_count  int;
        debits       numeric;
        credits      numeric;
        currencies   int;
        wrong_ccy    int;
      BEGIN
        -- Shared by both triggers: an entry row points at its transaction; a transaction row is it.
        IF TG_TABLE_NAME = 'ledger_entries' THEN
          tx_id := NEW.transaction_id;
        ELSE
          tx_id := NEW.id;
        END IF;

        SELECT count(*),
               COALESCE(sum(amount) FILTER (WHERE direction = 'debit'), 0),
               COALESCE(sum(amount) FILTER (WHERE direction = 'credit'), 0),
               count(DISTINCT currency)
          INTO entry_count, debits, credits, currencies
          FROM ledger_entries WHERE transaction_id = tx_id;

        IF entry_count < 2 THEN
          RAISE EXCEPTION 'Ledger transaction % has % entries; at least 2 are required', tx_id, entry_count
            USING ERRCODE = 'P0001';
        END IF;
        IF debits <> credits THEN
          RAISE EXCEPTION 'Ledger transaction % is unbalanced: debits % <> credits %', tx_id, debits, credits
            USING ERRCODE = 'P0001';
        END IF;
        IF currencies <> 1 THEN
          RAISE EXCEPTION 'Ledger transaction % mixes currencies', tx_id USING ERRCODE = 'P0001';
        END IF;
        SELECT count(*) INTO wrong_ccy
          FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id
         WHERE e.transaction_id = tx_id AND a.currency <> e.currency;
        IF wrong_ccy > 0 THEN
          RAISE EXCEPTION 'Ledger transaction % posts to an account of another currency', tx_id
            USING ERRCODE = 'P0001';
        END IF;
        RETURN NULL;
      END $$`);
    await q.query(`
      CREATE CONSTRAINT TRIGGER ledger_entries_balanced
      AFTER INSERT ON ledger_entries DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW EXECUTE FUNCTION assert_ledger_transaction_balanced()`);
    // Also fires for a transaction row with no entries at all (an empty transaction is invalid).
    await q.query(`
      CREATE CONSTRAINT TRIGGER ledger_transactions_have_entries
      AFTER INSERT ON ledger_transactions DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW EXECUTE FUNCTION assert_ledger_transaction_balanced()`);

    // --- 4. Privileges: the app may only INSERT and SELECT ledger history. -------------------
    await q.query(
      `REVOKE UPDATE, DELETE, TRUNCATE ON ledger_entries, ledger_transactions FROM payledger_app`,
    );
    // Accounts: balances are updated (and rows locked FOR UPDATE, which needs UPDATE), never deleted.
    await q.query(`REVOKE DELETE, TRUNCATE ON ledger_accounts FROM payledger_app`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE ledger_entries`);
    await q.query(`DROP TABLE ledger_transactions`);
    await q.query(`DROP TABLE ledger_accounts`);
    await q.query(`DROP FUNCTION assert_ledger_transaction_balanced()`);
    await q.query(`DROP FUNCTION forbid_mutation()`);
  }
}
