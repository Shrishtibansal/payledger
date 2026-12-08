import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { InjectDataSource } from '@nestjs/typeorm';
import { Type } from 'class-transformer';
import {
  IsDefined,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { DataSource } from 'typeorm';
import { ApiAuthGuard } from '../api-keys/api-auth.guard';
import { Auth, AuthContext } from '../common/auth/auth-context';
import { ApiError } from '../common/errors/api-error';
import { Customer } from '../customers/customer.entity';
import { isExpired, luhnValid } from '../processor/cards';
import { FakeProcessorService } from '../processor/fake-processor.service';
import { PaymentMethod, presentPaymentMethod } from './payment-method.entity';

class CardDto {
  @ApiProperty({ example: '4242424242424242', description: 'TEST card numbers only' })
  @IsString()
  @Matches(/^[0-9 ]{12,23}$/, { message: 'card.number must contain 12 to 19 digits' })
  number!: string;

  @ApiProperty({ example: 12 })
  @IsInt()
  @Min(1)
  @Max(12)
  exp_month!: number;

  @ApiProperty({ example: 2030 })
  @IsInt()
  @Min(2000)
  @Max(2100)
  exp_year!: number;

  @ApiProperty({ example: '123' })
  @IsString()
  @Matches(/^[0-9]{3,4}$/, { message: 'card.cvc must be 3 or 4 digits' })
  cvc!: string;
}

class CreatePaymentMethodDto {
  @ApiProperty({ type: CardDto })
  @IsDefined()
  @ValidateNested()
  @Type(() => CardDto)
  card!: CardDto;

  @ApiPropertyOptional({ description: 'Customer id to attach the card to' })
  @IsOptional()
  @IsUUID()
  customer?: string;
}

const cardError = (code: string, message: string, param: string) =>
  new ApiError(402, 'card_error', code, message, { param });

@ApiTags('Payment methods')
@ApiBearerAuth('api-key')
@UseGuards(ApiAuthGuard)
@Controller('v1/payment_methods')
export class PaymentMethodsController {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly processor: FakeProcessorService,
  ) {}

  /**
   * Tokenizes a TEST card. The number and CVC exist only in this request's memory: they are
   * handed to the processor (which also keeps only brand/last4/behaviour) and never stored or
   * logged by us. Error messages never repeat the number.
   */
  @Post()
  async create(@Auth() auth: AuthContext, @Body() body: CreatePaymentMethodDto) {
    const number = body.card.number.replace(/ /g, '');
    if (!luhnValid(number)) {
      throw cardError('incorrect_number', 'Your card number is incorrect.', 'card.number');
    }
    if (isExpired(body.card.exp_month, body.card.exp_year)) {
      throw cardError(
        'invalid_expiry_year',
        "Your card's expiration date is in the past.",
        'card.exp_year',
      );
    }
    if (body.customer) {
      const owned = await this.dataSource
        .getRepository(Customer)
        .existsBy({ id: body.customer, merchantId: auth.merchantId });
      if (!owned) {
        throw ApiError.invalid(
          'resource_missing',
          `No such customer: '${body.customer}'`,
          'customer',
        );
      }
    }

    const { token, brand, last4 } = await this.processor.tokenize({ number });
    const repo = this.dataSource.getRepository(PaymentMethod);
    const pm = await repo.save(
      repo.create({
        merchantId: auth.merchantId,
        customerId: body.customer ?? null,
        token,
        brand,
        last4,
        expMonth: body.card.exp_month,
        expYear: body.card.exp_year,
      }),
    );
    return presentPaymentMethod(pm);
  }
}
