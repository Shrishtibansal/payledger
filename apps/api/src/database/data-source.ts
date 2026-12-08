import { DataSource, DataSourceOptions } from 'typeorm';
import { join } from 'node:path';

/**
 * One place that builds TypeORM options, used by the app, the migration runner and tests.
 *
 * - `synchronize` is always false: the schema changes only through reviewed migrations.
 * - Entities and migrations are found by file pattern so new modules need no registration here.
 */
export function dataSourceOptions(url: string): DataSourceOptions {
  return {
    type: 'postgres',
    url,
    synchronize: false,
    migrationsRun: false,
    entities: [join(__dirname, '..', '**', '*.entity.{ts,js}')],
    migrations: [join(__dirname, 'migrations', '*.{ts,js}')],
    // Every connection works in UTC so timestamps never depend on the server's zone.
    extra: { options: '-c timezone=UTC', max: 20 },
  };
}

export function createDataSource(url: string): DataSource {
  return new DataSource(dataSourceOptions(url));
}
