import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { DataSource } from 'typeorm';
import { APP_CONFIG, AppConfig } from '../config/env';
import { cardBehavior, cardBrand, CardBehavior, DECLINE_MESSAGES } from './cards';

export type ChargeResult =
  | { status: 'approved'; chargeId: string }
  | { status: 'declined'; chargeId: string; declineCode: string; message: string };

/** The processor could not be reached or failed (like a 5xx or a timeout from a real one). */
export class ProcessorUnavailableError extends Error {
  override name = 'ProcessorUnavailableError';
}

/**
 * A stand-in for a card processor (Section 9). TEST MODE: no network, no real cards.
 *
 * It is written as if it were a separate company's system:
 *  - its own tables, which the rest of the app never queries;
 *  - charges are idempotent on `reference` (one per confirm attempt, chosen by us): asking twice
 *    returns the first result and never charges twice, which is what makes crash recovery safe;
 *  - optional artificial latency, to make the gap between "processing" and the result real.
 */
@Injectable()
export class FakeProcessorService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Exchanges card details for a token. The number itself is forgotten here. */
  async tokenize(card: {
    number: string;
  }): Promise<{ token: string; brand: string; last4: string }> {
    const token = `tok_${randomBytes(12).toString('hex')}`;
    const brand = cardBrand(card.number);
    const last4 = card.number.slice(-4);
    await this.dataSource.query(
      `INSERT INTO processor_cards (token, brand, last4, behavior) VALUES ($1, $2, $3, $4)`,
      [token, brand, last4, cardBehavior(card.number)],
    );
    return { token, brand, last4 };
  }

  /** Charges the card once per reference. Throws ProcessorUnavailableError for the 0119 card. */
  async charge(input: {
    reference: string;
    token: string;
    amount: bigint;
    currency: string;
  }): Promise<ChargeResult> {
    if (this.config.processorLatencyMs > 0) await sleep(this.config.processorLatencyMs);

    const previous = await this.getCharge(input.reference);
    if (previous) return previous;

    const [card]: { behavior: CardBehavior }[] = await this.dataSource.query(
      `SELECT behavior FROM processor_cards WHERE token = $1`,
      [input.token],
    );
    if (!card) throw new ProcessorUnavailableError(`Unknown card token`);
    // The processor "fails" before recording anything: it never saw this charge.
    if (card.behavior === 'processor_error') {
      throw new ProcessorUnavailableError('The processor did not respond.');
    }

    const declined = card.behavior !== 'approve';
    await this.dataSource.query(
      `INSERT INTO processor_charges (id, reference, token, amount, currency, status, decline_code)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT ON CONSTRAINT processor_charges_reference_unique DO NOTHING`,
      [
        `ch_${randomBytes(12).toString('hex')}`,
        input.reference,
        input.token,
        input.amount.toString(),
        input.currency,
        declined ? 'declined' : 'approved',
        declined ? card.behavior : null,
      ],
    );
    // Read back whatever won (ours, or a concurrent request with the same reference).
    return (await this.getCharge(input.reference))!;
  }

  /** What the processor knows about a reference; null if it never saw it. Used by recovery. */
  async getCharge(reference: string): Promise<ChargeResult | null> {
    const [row]: { id: string; status: 'approved' | 'declined'; decline_code: string | null }[] =
      await this.dataSource.query(
        `SELECT id, status, decline_code FROM processor_charges WHERE reference = $1`,
        [reference],
      );
    if (!row) return null;
    if (row.status === 'approved') return { status: 'approved', chargeId: row.id };
    const code = row.decline_code ?? 'card_declined';
    return {
      status: 'declined',
      chargeId: row.id,
      declineCode: code,
      message: DECLINE_MESSAGES[code] ?? 'Your card was declined.',
    };
  }
}
