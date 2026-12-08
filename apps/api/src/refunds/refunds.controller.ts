import { Body, Controller, Get, Param, Post, Query, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { IsIn, IsInt, IsOptional, IsUUID, Min } from 'class-validator';
import { ApiAuthGuard } from '../api-keys/api-auth.guard';
import { Auth, AuthContext, Meta, RequestMeta } from '../common/auth/auth-context';
import { IdParam } from '../common/id-param.pipe';
import { ListQuery } from '../common/pagination';
import { Idempotent, send } from '../idempotency/idempotency-key.decorator';
import type { IdempotentRequest } from '../idempotency/idempotency.service';
import { REFUND_REASONS, RefundReason } from './refund.entity';
import { RefundsService } from './refunds.service';

class CreateRefundDto {
  @ApiProperty()
  @IsUUID()
  payment_intent!: string;

  @ApiPropertyOptional({ description: 'Minor units. Default: everything not yet refunded.' })
  @IsOptional()
  @IsInt()
  @Min(1)
  amount?: number;

  @ApiPropertyOptional({ enum: REFUND_REASONS })
  @IsOptional()
  @IsIn(REFUND_REASONS)
  reason?: RefundReason;
}

class ListRefundsQuery extends ListQuery {
  @IsOptional()
  @IsUUID()
  payment_intent?: string;
}

@ApiTags('Refunds')
@ApiBearerAuth('api-key')
@UseGuards(ApiAuthGuard)
@Controller('v1/refunds')
export class RefundsController {
  constructor(private readonly refunds: RefundsService) {}

  /** Idempotency-Key required: this moves money. */
  @Post()
  async create(
    @Auth() auth: AuthContext,
    @Body() body: CreateRefundDto,
    @Idempotent({ required: true }) idem: IdempotentRequest,
    @Meta() meta: RequestMeta,
    @Res({ passthrough: true }) res: Response,
  ) {
    return send(res, await this.refunds.create(auth, body, idem, meta));
  }

  @Get()
  list(@Auth() auth: AuthContext, @Query() query: ListRefundsQuery) {
    return this.refunds.list(auth, query);
  }

  @Get(':id')
  get(@Auth() auth: AuthContext, @Param('id', new IdParam('refund')) id: string) {
    return this.refunds.get(auth, id);
  }
}
