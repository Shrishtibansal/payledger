import { Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ApiKeyGuard } from '../api-keys/api-key.guard';
import { Auth, AuthContext } from '../common/auth/auth-context';
import { IdParam } from '../common/id-param.pipe';
import {
  ConfirmPaymentIntentDto,
  CreatePaymentIntentDto,
  ListPaymentIntentsQuery,
} from './payment-intents.dto';
import { PaymentIntentsService } from './payment-intents.service';

@ApiTags('Payment intents')
@ApiBearerAuth('api-key')
@UseGuards(ApiKeyGuard)
@Controller('v1/payment_intents')
export class PaymentIntentsController {
  constructor(private readonly intents: PaymentIntentsService) {}

  @Post()
  create(@Auth() auth: AuthContext, @Body() body: CreatePaymentIntentDto) {
    return this.intents.create(auth, body);
  }

  @Get()
  list(@Auth() auth: AuthContext, @Query() query: ListPaymentIntentsQuery) {
    return this.intents.list(auth, query);
  }

  @Get(':id')
  get(@Auth() auth: AuthContext, @Param('id', new IdParam('payment_intent')) id: string) {
    return this.intents.get(auth, id);
  }

  @Post(':id/confirm')
  @HttpCode(200)
  confirm(
    @Auth() auth: AuthContext,
    @Param('id', new IdParam('payment_intent')) id: string,
    @Body() body: ConfirmPaymentIntentDto,
  ) {
    return this.intents.confirm(auth, id, body);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@Auth() auth: AuthContext, @Param('id', new IdParam('payment_intent')) id: string) {
    return this.intents.cancel(auth, id);
  }
}
