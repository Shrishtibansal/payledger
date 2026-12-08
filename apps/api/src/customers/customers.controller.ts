import { Body, Controller, Get, Param, Post, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { ApiBearerAuth, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { InjectDataSource } from '@nestjs/typeorm';
import { IsEmail, IsOptional, IsString, MaxLength } from 'class-validator';
import { DataSource } from 'typeorm';
import { ApiAuthGuard } from '../api-keys/api-auth.guard';
import { Auth, AuthContext } from '../common/auth/auth-context';
import { ApiError } from '../common/errors/api-error';
import { IdParam } from '../common/id-param.pipe';
import { ListQuery, paginate, toList } from '../common/pagination';
import { IsMetadata } from '../common/validators/metadata';
import { EventsService } from '../events/events.service';
import { Idempotent, send } from '../idempotency/idempotency-key.decorator';
import { IdempotencyService, IdempotentRequest } from '../idempotency/idempotency.service';
import { Customer, presentCustomer } from './customer.entity';

class CreateCustomerDto {
  @ApiPropertyOptional({ example: 'jenny@example.test' })
  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string;

  @ApiPropertyOptional({ example: 'Jenny Rosen' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;

  @ApiPropertyOptional({ example: { order_id: '6735' } })
  @IsOptional()
  @IsMetadata()
  metadata?: Record<string, string>;
}

class ListCustomersQuery extends ListQuery {
  @ApiProperty({ required: false })
  @IsOptional()
  @IsEmail()
  email?: string;
}

@ApiTags('Customers')
@ApiBearerAuth('api-key')
@UseGuards(ApiAuthGuard)
@Controller('v1/customers')
export class CustomersController {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly events: EventsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Post()
  async create(
    @Auth() auth: AuthContext,
    @Body() body: CreateCustomerDto,
    @Idempotent() idem: IdempotentRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const outcome = await this.idempotency.run(idem, 201, async (m) => {
      const repo = m.getRepository(Customer);
      const customer = await repo.save(
        repo.create({
          merchantId: auth.merchantId,
          email: body.email?.toLowerCase() ?? null,
          name: body.name ?? null,
          metadata: body.metadata ?? {},
        }),
      );
      const presented = presentCustomer(customer);
      await this.events.emit(m, auth.merchantId, 'customer.created', presented);
      return presented;
    });
    return send(res, outcome);
  }

  @Get()
  async list(@Auth() auth: AuthContext, @Query() query: ListCustomersQuery) {
    const qb = this.dataSource
      .getRepository(Customer)
      .createQueryBuilder('c')
      .where('c.merchant_id = :merchantId', { merchantId: auth.merchantId });
    if (query.email) qb.andWhere('c.email = :email', { email: query.email.toLowerCase() });
    const { rows, hasMore } = await paginate(qb, query, auth);
    return toList(rows.map(presentCustomer), hasMore);
  }

  @Get(':id')
  async get(@Auth() auth: AuthContext, @Param('id', new IdParam('customer')) id: string) {
    const customer = await this.dataSource
      .getRepository(Customer)
      .findOneBy({ id, merchantId: auth.merchantId });
    if (!customer) throw ApiError.notFound('customer', id);
    return presentCustomer(customer);
  }
}
