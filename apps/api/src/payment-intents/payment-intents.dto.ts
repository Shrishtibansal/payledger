import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsDefined,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
} from 'class-validator';
import { ListQuery } from '../common/pagination';
import { IsMetadata } from '../common/validators/metadata';
import { STATUSES, PaymentIntentStatus } from './state-machine';

export class CreatePaymentIntentDto {
  // Range and currency minimum are checked by checkAmount (one place for money rules).
  @ApiProperty({ example: 10000, description: 'Minor units (cents). 10000 = 100.00 usd' })
  @IsDefined()
  amount!: unknown;

  @ApiProperty({ example: 'usd', enum: ['usd', 'inr', 'jpy'] })
  @IsDefined()
  currency!: unknown;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  customer?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  payment_method?: string;

  @ApiPropertyOptional({ example: 'Order #6735' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @ApiPropertyOptional({ example: { order_id: '6735' } })
  @IsOptional()
  @IsMetadata()
  metadata?: Record<string, string>;
}

export class ConfirmPaymentIntentDto {
  @ApiPropertyOptional({ description: 'Attach this payment method before confirming' })
  @IsOptional()
  @IsUUID()
  payment_method?: string;
}

export class ListPaymentIntentsQuery extends ListQuery {
  @ApiPropertyOptional({ enum: STATUSES })
  @IsOptional()
  @IsIn(STATUSES)
  status?: PaymentIntentStatus;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  customer?: string;

  // Express's simple query parser keeps "created[gte]" as a flat key: no nested-object parsing,
  // so no prototype-pollution surface.
  @ApiPropertyOptional({ name: 'created[gte]', description: 'Unix seconds' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  'created[gte]'?: number;

  @ApiPropertyOptional({ name: 'created[lte]', description: 'Unix seconds' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  'created[lte]'?: number;
}
