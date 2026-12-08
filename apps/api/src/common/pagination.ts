import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { ObjectLiteral, SelectQueryBuilder } from 'typeorm';
import { ApiError } from './errors/api-error';

/** Query parameters shared by every list endpoint (Section 7). */
export class ListQuery {
  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 10, description: 'Page size' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Cursor: the id of the last object of the previous page (results are newest first)',
  })
  @IsOptional()
  @IsUUID()
  starting_after?: string;
}

export interface ListResponse<T> {
  object: 'list';
  data: T[];
  has_more: boolean;
}

/**
 * Cursor (keyset) pagination, newest first.
 *
 * The cursor is the id of the last object the client saw. We continue from rows strictly
 * "older" than it by (created_at, id): created_at alone can tie, id breaks the tie. Unlike
 * OFFSET, this stays fast on deep pages and never skips or repeats rows when new ones arrive.
 *
 * The query builder must already be scoped to the merchant (`merchant_id = :merchantId`).
 */
export async function paginate<E extends ObjectLiteral>(
  qb: SelectQueryBuilder<E>,
  query: ListQuery,
  scope: { merchantId: string },
): Promise<{ rows: E[]; hasMore: boolean }> {
  const alias = qb.alias;
  const table = qb.expressionMap.mainAlias!.metadata.tableName;
  const limit = query.limit ?? 10;

  if (query.starting_after) {
    // The cursor must be one of the caller's own objects; anything else is a 400, so ids of
    // other merchants cannot be probed.
    const [cursor]: unknown[] = await qb.connection.query(
      `SELECT 1 FROM "${table}" WHERE id = $1 AND merchant_id = $2`,
      [query.starting_after, scope.merchantId],
    );
    if (!cursor) {
      throw ApiError.invalid(
        'resource_missing',
        `No such object for starting_after: '${query.starting_after}'`,
        'starting_after',
      );
    }
    // Compare in SQL (microsecond timestamps), never via a JavaScript Date (milliseconds).
    qb.andWhere(
      `(${alias}.created_at, ${alias}.id) < (SELECT c.created_at, c.id FROM "${table}" c WHERE c.id = :cursorId)`,
      { cursorId: query.starting_after },
    );
  }

  const rows = await qb
    .orderBy(`${alias}.created_at`, 'DESC')
    .addOrderBy(`${alias}.id`, 'DESC')
    .take(undefined)
    .limit(limit + 1) // one extra row tells us whether another page exists
    .getMany();
  return { rows: rows.slice(0, limit), hasMore: rows.length > limit };
}

export function toList<T>(data: T[], hasMore: boolean): ListResponse<T> {
  return { object: 'list', data, has_more: hasMore };
}

/** Timestamps in responses are unix seconds, like Stripe. */
export function unixSeconds(date: Date | null | undefined): number | null {
  return date ? Math.floor(date.getTime() / 1000) : null;
}
