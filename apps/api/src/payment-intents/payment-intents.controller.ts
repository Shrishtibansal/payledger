import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ApiAuthGuard } from '../api-keys/api-auth.guard';
import { Auth, AuthContext } from '../common/auth/auth-context';
import { IdParam } from '../common/id-param.pipe';
import { Idempotent, send } from '../idempotency/idempotency-key.decorator';
import type { IdempotentRequest } from '../idempotency/idempotency.service';
import {
  ConfirmPaymentIntentDto,
  CreatePaymentIntentDto,
  ListPaymentIntentsQuery,
} from './payment-intents.dto';
import { PaymentIntentsService } from './payment-intents.service';

@ApiTags('Payment intents')
@ApiBearerAuth('api-key')
@UseGuards(ApiAuthGuard)
@Controller('v1/payment_intents')
export class PaymentIntentsController {
  constructor(private readonly intents: PaymentIntentsService) {}

  @Post()
  async create(
    @Auth() auth: AuthContext,
    @Body() body: CreatePaymentIntentDto,
    @Idempotent() idem: IdempotentRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    return send(res, await this.intents.create(auth, body, idem));
  }

  @Get()
  list(@Auth() auth: AuthContext, @Query() query: ListPaymentIntentsQuery) {
    return this.intents.list(auth, query);
  }

  @Get(':id')
  get(@Auth() auth: AuthContext, @Param('id', new IdParam('payment_intent')) id: string) {
    return this.intents.get(auth, id);
  }

  /** Idempotency-Key required: this moves money. */
  @Post(':id/confirm')
  @HttpCode(200)
  async confirm(
    @Auth() auth: AuthContext,
    @Param('id', new IdParam('payment_intent')) id: string,
    @Body() body: ConfirmPaymentIntentDto,
    @Idempotent({ required: true }) idem: IdempotentRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    return send(res, await this.intents.confirm(auth, id, body, idem));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  async cancel(
    @Auth() auth: AuthContext,
    @Param('id', new IdParam('payment_intent')) id: string,
    @Idempotent() idem: IdempotentRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    return send(res, await this.intents.cancel(auth, id, idem));
  }
}
