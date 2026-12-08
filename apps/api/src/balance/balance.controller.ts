import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { InjectDataSource } from '@nestjs/typeorm';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Matches, Max, Min } from 'class-validator';
import { DataSource } from 'typeorm';
import { ApiAuthGuard } from '../api-keys/api-auth.guard';
import { Auth, AuthContext } from '../common/auth/auth-context';
import { CURRENCY_CODES } from '../common/money/currency';
import { toList } from '../common/pagination';
import { ACCOUNT_CODES } from '../ledger/ledger.types';

class BalanceTransactionsQuery {
  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 10 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  /** Balance transaction ids are ledger entry ids: `bt_<number>`. */
  @ApiPropertyOptional({ example: 'bt_1042', description: 'Cursor: id of the last item seen' })
  @IsOptional()
  @Matches(/^bt_[0-9]{1,18}$/, {
    message: 'starting_after must be a balance transaction id (bt_...)',
  })
  starting_after?: string;

  @ApiPropertyOptional({ enum: CURRENCY_CODES })
  @IsOptional()
  @IsIn(CURRENCY_CODES)
  currency?: string;
}

interface Row {
  id: string;
  currency: string;
  type: 'capture' | 'refund' | 'payout' | 'reversal';
  reference_id: string | null;
  net: string;
  running_balance: string;
  fee_amount: string | null;
  created_at: Date;
}

const TYPE_NAMES = {
  capture: 'charge',
  refund: 'refund',
  payout: 'payout',
  reversal: 'adjustment',
};

/**
 * The merchant's view of the ledger: their `merchant_payable` account per currency.
 * Nothing here is stored separately; it is all read from ledger entries, so it cannot disagree
 * with the books.
 */
@ApiTags('Balance')
@ApiBearerAuth('api-key')
@UseGuards(ApiAuthGuard)
@Controller('v1')
export class BalanceController {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  @Get('balance')
  async balance(@Auth() auth: AuthContext) {
    const rows: { currency: string; balance: string }[] = await this.dataSource.query(
      `SELECT currency, balance::text AS balance FROM ledger_accounts
        WHERE merchant_id = $1 AND code = $2 ORDER BY currency`,
      [auth.merchantId, ACCOUNT_CODES.merchantPayable],
    );
    return {
      object: 'balance' as const,
      available: rows.map((r) => ({ amount: Number(r.balance), currency: r.currency })),
    };
  }

  /**
   * Every change to the balance, newest first, with the running balance after it.
   * The running balance is a window function over ALL of the account's entries (in id order),
   * computed before the page is cut, so every page shows correct running totals.
   */
  @Get('balance_transactions')
  async transactions(@Auth() auth: AuthContext, @Query() query: BalanceTransactionsQuery) {
    const limit = query.limit ?? 10;
    const cursor = query.starting_after ? query.starting_after.slice(3) : null;
    const rows: Row[] = await this.dataSource.query(
      `WITH bt AS (
         SELECT e.id, e.currency, t.type, t.reference_id, e.created_at,
                CASE WHEN e.direction = 'credit' THEN e.amount ELSE -e.amount END AS net,
                sum(CASE WHEN e.direction = 'credit' THEN e.amount ELSE -e.amount END)
                  OVER (PARTITION BY e.account_id ORDER BY e.id) AS running_balance
           FROM ledger_entries e
           JOIN ledger_accounts a ON a.id = e.account_id
           JOIN ledger_transactions t ON t.id = e.transaction_id
          WHERE a.merchant_id = $1 AND a.code = $2
       )
       SELECT bt.id::text, bt.currency, bt.type, bt.reference_id, bt.net::text,
              bt.running_balance::text, pi.fee_amount::text, bt.created_at
         FROM bt
         LEFT JOIN payment_intents pi ON bt.type = 'capture' AND pi.id = bt.reference_id
        WHERE ($3::bigint IS NULL OR bt.id < $3::bigint)
          AND ($4::text IS NULL OR bt.currency = $4::text)
        ORDER BY bt.id DESC
        LIMIT $5`,
      [auth.merchantId, ACCOUNT_CODES.merchantPayable, cursor, query.currency ?? null, limit + 1],
    );
    const data = rows.slice(0, limit).map((r) => {
      const net = Number(r.net);
      const fee = r.type === 'capture' ? Number(r.fee_amount ?? 0) : 0;
      return {
        id: `bt_${r.id}`,
        object: 'balance_transaction' as const,
        type: TYPE_NAMES[r.type],
        amount: net + fee,
        fee,
        net,
        balance: Number(r.running_balance),
        currency: r.currency,
        source: r.reference_id,
        created: Math.floor(new Date(r.created_at).getTime() / 1000),
      };
    });
    return toList(data, rows.length > limit);
  }
}
