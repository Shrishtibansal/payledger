import { Controller, Get, HttpCode } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { DataSource } from 'typeorm';
import { ApiError } from '../common/errors/api-error';

/**
 * - live:  the process is up (used to restart a hung container).
 * - ready: the process can serve traffic, i.e. the database answers (used by load balancers).
 */
@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(private readonly dataSource: DataSource) {}

  @Get('live')
  @HttpCode(200)
  live(): { status: 'ok' } {
    return { status: 'ok' };
  }

  @Get('ready')
  async ready(): Promise<{ status: 'ok'; database: 'ok' }> {
    try {
      await this.dataSource.query('SELECT 1');
    } catch {
      throw new ApiError(
        503,
        'api_error',
        'database_unavailable',
        'The database is not reachable.',
      );
    }
    return { status: 'ok', database: 'ok' };
  }
}
