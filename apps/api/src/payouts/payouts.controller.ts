import { Body, Controller, Get, Param, Post, Query, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiProperty, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { IsDefined } from 'class-validator';
import { ApiAuthGuard } from '../api-keys/api-auth.guard';
import { Auth, AuthContext, Meta, RequestMeta } from '../common/auth/auth-context';
import { IdParam } from '../common/id-param.pipe';
import { ListQuery } from '../common/pagination';
import { Idempotent, send } from '../idempotency/idempotency-key.decorator';
import type { IdempotentRequest } from '../idempotency/idempotency.service';
import { PayoutsService } from './payouts.service';

class CreatePayoutDto {
  @ApiProperty({ example: 5000, description: 'Minor units' })
  @IsDefined()
  amount!: unknown;

  @ApiProperty({ example: 'usd' })
  @IsDefined()
  currency!: unknown;
}

@ApiTags('Payouts')
@ApiBearerAuth('api-key')
@UseGuards(ApiAuthGuard)
@Controller('v1/payouts')
export class PayoutsController {
  constructor(private readonly payouts: PayoutsService) {}

  /** Idempotency-Key required: this moves money. */
  @Post()
  async create(
    @Auth() auth: AuthContext,
    @Body() body: CreatePayoutDto,
    @Idempotent({ required: true }) idem: IdempotentRequest,
    @Meta() meta: RequestMeta,
    @Res({ passthrough: true }) res: Response,
  ) {
    return send(res, await this.payouts.create(auth, body, idem, meta));
  }

  @Get()
  list(@Auth() auth: AuthContext, @Query() query: ListQuery) {
    return this.payouts.list(auth, query);
  }

  @Get(':id')
  get(@Auth() auth: AuthContext, @Param('id', new IdParam('payout')) id: string) {
    return this.payouts.get(auth, id);
  }
}
