import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { InjectDataSource } from '@nestjs/typeorm';
import { IsIn, IsOptional } from 'class-validator';
import { DataSource } from 'typeorm';
import { ApiAuthGuard } from '../api-keys/api-auth.guard';
import { Auth, AuthContext } from '../common/auth/auth-context';
import { ApiError } from '../common/errors/api-error';
import { IdParam } from '../common/id-param.pipe';
import { ListQuery, paginate, toList } from '../common/pagination';
import { EVENT_TYPES, EventRow, EventType } from './event.entity';

class ListEventsQuery extends ListQuery {
  @ApiPropertyOptional({ enum: EVENT_TYPES })
  @IsOptional()
  @IsIn(EVENT_TYPES)
  type?: EventType;
}

@ApiTags('Events')
@ApiBearerAuth('api-key')
@UseGuards(ApiAuthGuard)
@Controller('v1/events')
export class EventsController {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  @Get()
  async list(@Auth() auth: AuthContext, @Query() query: ListEventsQuery) {
    const qb = this.dataSource
      .getRepository(EventRow)
      .createQueryBuilder('e')
      .where('e.merchant_id = :merchantId', { merchantId: auth.merchantId });
    if (query.type) qb.andWhere('e.type = :type', { type: query.type });
    const { rows, hasMore } = await paginate(qb, query, auth);
    return toList(
      rows.map((r) => r.payload),
      hasMore,
    );
  }

  @Get(':id')
  async get(@Auth() auth: AuthContext, @Param('id', new IdParam('event')) id: string) {
    const row = await this.dataSource
      .getRepository(EventRow)
      .findOneBy({ id, merchantId: auth.merchantId });
    if (!row) throw ApiError.notFound('event', id);
    return row.payload;
  }
}
