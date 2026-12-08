import { Body, Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { Auth, AuthContext, Meta, RequestMeta } from '../common/auth/auth-context';
import { Merchant, presentMerchant } from '../merchants/merchant.entity';
import { LoginDto, RegisterDto } from './auth.dto';
import { AuthService } from './auth.service';
import { DashboardAuthGuard } from './dashboard-auth.guard';

@ApiTags('Dashboard: auth')
@Controller()
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  @Post('auth/register')
  register(@Body() body: RegisterDto, @Meta() meta: RequestMeta) {
    return this.auth.register(body, meta);
  }

  @Post('auth/login')
  @HttpCode(200)
  login(@Body() body: LoginDto, @Meta() meta: RequestMeta) {
    return this.auth.login(body, meta);
  }

  @Get('me')
  @ApiBearerAuth('dashboard')
  @UseGuards(DashboardAuthGuard)
  async me(@Auth() auth: AuthContext) {
    const merchant = await this.dataSource
      .getRepository(Merchant)
      .findOneByOrFail({ id: auth.merchantId });
    return presentMerchant(merchant);
  }
}
