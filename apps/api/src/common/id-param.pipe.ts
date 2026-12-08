import { PipeTransform } from '@nestjs/common';
import { ApiError } from './errors/api-error';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Validates an :id path parameter. A malformed id is reported exactly like an id that does not
 * exist (404 resource_missing): clients learn nothing from the difference, and the value never
 * reaches a uuid cast in SQL.
 */
export class IdParam implements PipeTransform<string, string> {
  constructor(private readonly resource: string) {}

  transform(value: string): string {
    if (!UUID.test(value)) throw ApiError.notFound(this.resource, value);
    return value.toLowerCase();
  }
}
