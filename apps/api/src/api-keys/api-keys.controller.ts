import { Body, Controller, Delete, Get, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';
import { DashboardAuthGuard } from '../auth/dashboard-auth.guard';
import { Auth, AuthContext, Meta, RequestMeta } from '../common/auth/auth-context';
import { IdParam } from '../common/id-param.pipe';
import { toList } from '../common/pagination';
import { ApiKeysService } from './api-keys.service';

class CreateApiKeyDto {
  @ApiProperty({ example: 'Backend server' })
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name!: string;
}

@ApiTags('Dashboard: API keys')
@ApiBearerAuth('dashboard')
@UseGuards(DashboardAuthGuard)
@Controller('dashboard/api-keys')
export class ApiKeysController {
  constructor(private readonly keys: ApiKeysService) {}

  @Get()
  async list(@Auth() auth: AuthContext) {
    return toList(await this.keys.list(auth.merchantId), false);
  }

  @Post()
  create(@Auth() auth: AuthContext, @Body() body: CreateApiKeyDto, @Meta() meta: RequestMeta) {
    return this.keys.create(auth, body.name.trim(), meta);
  }

  @Delete(':id')
  revoke(
    @Auth() auth: AuthContext,
    @Param('id', new IdParam('api_key')) id: string,
    @Meta() meta: RequestMeta,
  ) {
    return this.keys.revoke(auth, id, meta);
  }
}
