import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { ApiAuthGuard } from '../api-keys/api-auth.guard';
import { Auth, AuthContext } from '../common/auth/auth-context';
import { Merchant, presentMerchant } from '../merchants/merchant.entity';

/** GET /v1/account: "who am I" for an API key (useful to check a key works). */
@ApiTags('Account')
@ApiBearerAuth('api-key')
@UseGuards(ApiAuthGuard)
@Controller('v1/account')
export class AccountController {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  @Get()
  async get(@Auth() auth: AuthContext) {
    const merchant = await this.dataSource
      .getRepository(Merchant)
      .findOneByOrFail({ id: auth.merchantId });
    const { role: _role, ...rest } = presentMerchant(merchant);
    return { ...rest, object: 'account' as const };
  }
}
