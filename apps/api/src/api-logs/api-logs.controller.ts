import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { DashboardAuthGuard } from '../auth/dashboard-auth.guard';
import { Auth, AuthContext } from '../common/auth/auth-context';
import { ListQuery, paginate, toList } from '../common/pagination';
import { ApiRequestLog, presentApiRequestLog } from './api-request-log.entity';

@ApiTags('Dashboard: API logs')
@ApiBearerAuth('dashboard')
@UseGuards(DashboardAuthGuard)
@Controller('dashboard/api-logs')
export class ApiLogsController {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  @Get()
  async list(@Auth() auth: AuthContext, @Query() query: ListQuery) {
    const qb = this.dataSource
      .getRepository(ApiRequestLog)
      .createQueryBuilder('l')
      .where('l.merchant_id = :merchantId', { merchantId: auth.merchantId });
    const { rows, hasMore } = await paginate(qb, query, auth);
    return toList(rows.map(presentApiRequestLog), hasMore);
  }
}
