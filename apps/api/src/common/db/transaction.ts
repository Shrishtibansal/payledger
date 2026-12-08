import { DataSource, EntityManager } from 'typeorm';

/**
 * Runs `work` inside one database transaction at READ COMMITTED (Section 5.5). Everything done
 * through the given EntityManager commits together or rolls back together.
 *
 * READ COMMITTED + explicit row locks (SELECT ... FOR UPDATE) is the chosen model: easy to reason
 * about, and no serialization-failure retry loops that SERIALIZABLE would need.
 */
export function inTransaction<T>(
  dataSource: DataSource,
  work: (manager: EntityManager) => Promise<T>,
): Promise<T> {
  return dataSource.transaction('READ COMMITTED', work);
}
