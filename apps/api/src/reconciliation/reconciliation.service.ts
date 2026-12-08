import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { LedgerService } from '../ledger/ledger.service';
import { MetricsService } from '../metrics/metrics.service';

export interface CheckResult {
  name: string;
  description: string;
  passed: boolean;
  /** How many problems were found, and up to 5 example ids to investigate. */
  problems: number;
  examples: string[];
}

export interface ReconciliationRun {
  id: string;
  status: 'passed' | 'failed';
  checks: CheckResult[];
  triggered_by: string;
  started_at: string;
  finished_at: string;
}

const EXAMPLES = 5;

/**
 * Reconciliation (Section 9): independent checks that the books are right. Each check is a
 * query that returns the ids of things that are WRONG; zero rows = passed.
 *
 * It runs in one REPEATABLE READ transaction so every check sees the same snapshot, even while
 * payments keep arriving; otherwise a payment committing between two checks could make them
 * disagree and report a false failure.
 */
@Injectable()
export class ReconciliationService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly ledger: LedgerService,
    private readonly metrics: MetricsService,
  ) {}

  async run(triggeredBy: string): Promise<ReconciliationRun> {
    const startedAt = new Date();
    const checks = await this.dataSource.transaction('REPEATABLE READ', (m) => this.checks(m));
    const status = checks.every((c) => c.passed) ? 'passed' : 'failed';
    const [row]: { id: string }[] = await this.dataSource.query(
      `INSERT INTO reconciliation_runs (status, checks, triggered_by, started_at, finished_at)
       VALUES ($1, $2, $3, $4, now()) RETURNING id`,
      [status, JSON.stringify(checks), triggeredBy, startedAt],
    );
    this.metrics.reconciliationStatus.set(status === 'passed' ? 1 : 0);
    return (await this.get(row.id))!;
  }

  async list(limit = 20): Promise<ReconciliationRun[]> {
    return this.dataSource.query(
      `SELECT id, status, checks, triggered_by, started_at, finished_at
         FROM reconciliation_runs ORDER BY created_at DESC LIMIT $1`,
      [limit],
    );
  }

  async get(id: string): Promise<ReconciliationRun | null> {
    const [row]: ReconciliationRun[] = await this.dataSource.query(
      `SELECT id, status, checks, triggered_by, started_at, finished_at FROM reconciliation_runs WHERE id = $1`,
      [id],
    );
    return row ?? null;
  }

  private async checks(m: EntityManager): Promise<CheckResult[]> {
    const ids = async (sql: string): Promise<string[]> =>
      ((await m.query(sql)) as { id: string }[]).map((r) => String(r.id));
    const result = (name: string, description: string, problems: string[]): CheckResult => ({
      name,
      description,
      passed: problems.length === 0,
      problems: problems.length,
      examples: problems.slice(0, EXAMPLES),
    });

    const trial = await this.ledger.trialBalance(m);
    const wrongBalances = await this.ledger.accountsWithWrongBalance(m);

    return [
      result(
        'transactions_balanced',
        'Every ledger transaction has at least two entries and its debits equal its credits',
        await ids(`
          SELECT t.id FROM ledger_transactions t
            LEFT JOIN ledger_entries e ON e.transaction_id = t.id
           GROUP BY t.id
          HAVING count(e.id) < 2
              OR COALESCE(sum(e.amount) FILTER (WHERE e.direction = 'debit'), 0)
              <> COALESCE(sum(e.amount) FILTER (WHERE e.direction = 'credit'), 0)`),
      ),
      result(
        'debits_equal_credits',
        'Total debits equal total credits in every currency',
        trial.filter((t) => !t.debitsEqualCredits).map((t) => t.currency),
      ),
      result(
        'cached_balances_match',
        'Every cached account balance equals the balance recomputed from its entries',
        wrongBalances.map((w) => w.accountId),
      ),
      result(
        'accounting_equation',
        'Assets + expenses = liabilities + revenue + equity in every currency',
        trial.filter((t) => !t.equationHolds).map((t) => t.currency),
      ),
      result(
        'captures_match_payments',
        'Every succeeded payment has exactly one capture for its amount, and nothing else has one',
        await ids(`
          WITH captures AS (
            SELECT t.reference_id AS intent_id, count(DISTINCT t.id) AS n,
                   sum(e.amount) FILTER (WHERE e.direction = 'debit') AS amount
              FROM ledger_transactions t JOIN ledger_entries e ON e.transaction_id = t.id
             WHERE t.type = 'capture'
               AND NOT EXISTS (SELECT 1 FROM ledger_transactions r WHERE r.reverses_transaction_id = t.id)
             GROUP BY t.reference_id)
          SELECT pi.id FROM payment_intents pi LEFT JOIN captures c ON c.intent_id = pi.id
           WHERE pi.status = 'succeeded' AND (c.n IS DISTINCT FROM 1 OR c.amount <> pi.amount)
          UNION
          SELECT c.intent_id FROM captures c LEFT JOIN payment_intents pi ON pi.id = c.intent_id
           WHERE pi.id IS NULL OR pi.status <> 'succeeded'`),
      ),
      result(
        'refunds_within_capture',
        'Refunds of a payment never exceed it, and every refund has a ledger transaction of its amount',
        await ids(`
          SELECT pi.id FROM payment_intents pi JOIN refunds r ON r.payment_intent_id = pi.id
           GROUP BY pi.id, pi.amount HAVING sum(r.amount) > pi.amount
          UNION
          SELECT r.id FROM refunds r
           WHERE NOT EXISTS (
             SELECT 1 FROM ledger_transactions t JOIN ledger_entries e ON e.transaction_id = t.id
              WHERE t.type = 'refund' AND t.reference_id = r.id
              GROUP BY t.id HAVING sum(e.amount) FILTER (WHERE e.direction = 'debit') = r.amount)`),
      ),
      result(
        'payouts_posted',
        'Every payout has a ledger transaction of its amount',
        await ids(`
          SELECT p.id FROM payouts p
           WHERE NOT EXISTS (
             SELECT 1 FROM ledger_transactions t JOIN ledger_entries e ON e.transaction_id = t.id
              WHERE t.type = 'payout' AND t.reference_id = p.id
              GROUP BY t.id HAVING sum(e.amount) FILTER (WHERE e.direction = 'debit') = p.amount)`),
      ),
    ];
  }
}
