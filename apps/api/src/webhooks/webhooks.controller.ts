import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { ApiAuthGuard } from '../api-keys/api-auth.guard';
import { Auth, AuthContext, Meta, RequestMeta } from '../common/auth/auth-context';
import { IdParam } from '../common/id-param.pipe';
import { ListQuery } from '../common/pagination';
import { EVENT_TYPES } from '../events/event.entity';
import { WebhooksService } from './webhooks.service';

const SUBSCRIBABLE = ['*', ...EVENT_TYPES];

class CreateEndpointDto {
  @ApiProperty({ example: 'https://example.test/webhooks/payledger' })
  @IsString()
  @MaxLength(2048)
  url!: string;

  @ApiProperty({
    example: ['payment_intent.succeeded'],
    description: "Event types, or ['*'] for all",
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @IsIn(SUBSCRIBABLE, { each: true })
  enabled_events!: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  description?: string;
}

class UpdateEndpointDto {
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  url?: string;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @IsIn(SUBSCRIBABLE, { each: true })
  enabled_events?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(200)
  description?: string;

  @ApiPropertyOptional({ description: 'true stops deliveries to this endpoint' })
  @IsOptional()
  @IsBoolean()
  disabled?: boolean;
}

@ApiTags('Webhooks')
@ApiBearerAuth('api-key')
@UseGuards(ApiAuthGuard)
@Controller('v1')
export class WebhooksController {
  constructor(private readonly webhooks: WebhooksService) {}

  /** The response includes the signing `secret` — the only time it is shown. */
  @Post('webhook_endpoints')
  create(@Auth() auth: AuthContext, @Body() body: CreateEndpointDto, @Meta() meta: RequestMeta) {
    return this.webhooks.create(auth, body, meta);
  }

  @Get('webhook_endpoints')
  list(@Auth() auth: AuthContext, @Query() query: ListQuery) {
    return this.webhooks.list(auth, query);
  }

  @Get('webhook_endpoints/:id')
  get(@Auth() auth: AuthContext, @Param('id', new IdParam('webhook_endpoint')) id: string) {
    return this.webhooks.get(auth, id);
  }

  @Patch('webhook_endpoints/:id')
  update(
    @Auth() auth: AuthContext,
    @Param('id', new IdParam('webhook_endpoint')) id: string,
    @Body() body: UpdateEndpointDto,
    @Meta() meta: RequestMeta,
  ) {
    return this.webhooks.update(auth, id, body, meta);
  }

  @Delete('webhook_endpoints/:id')
  remove(
    @Auth() auth: AuthContext,
    @Param('id', new IdParam('webhook_endpoint')) id: string,
    @Meta() meta: RequestMeta,
  ) {
    return this.webhooks.remove(auth, id, meta);
  }

  @Post('webhook_endpoints/:id/test')
  @HttpCode(200)
  test(@Auth() auth: AuthContext, @Param('id', new IdParam('webhook_endpoint')) id: string) {
    return this.webhooks.sendTest(auth, id);
  }

  @Get('webhook_endpoints/:id/deliveries')
  deliveries(
    @Auth() auth: AuthContext,
    @Param('id', new IdParam('webhook_endpoint')) id: string,
    @Query() query: ListQuery,
  ) {
    return this.webhooks.deliveries(auth, id, query);
  }

  @Post('webhook_deliveries/:id/retry')
  @HttpCode(200)
  retry(@Auth() auth: AuthContext, @Param('id', new IdParam('webhook_delivery')) id: string) {
    return this.webhooks.retry(auth, id);
  }
}
