import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ApiError } from './api-error';
import { toApiError } from './error.filter';

describe('toApiError', () => {
  it('passes ApiError through unchanged', () => {
    const e = ApiError.conflict('invalid_state', 'nope');
    expect(toApiError(e)).toBe(e);
  });

  it('maps Nest HTTP exceptions to the standard types', () => {
    expect(toApiError(new NotFoundException('x'))).toMatchObject({
      status: 404,
      code: 'route_not_found',
    });
    expect(toApiError(new BadRequestException('bad'))).toMatchObject({
      status: 400,
      type: 'invalid_request',
    });
  });

  it('never leaks the message of an unexpected error', () => {
    const e = toApiError(new Error('relation "secret_table" does not exist'));
    expect(e).toMatchObject({ status: 500, type: 'api_error', code: 'internal_error' });
    expect(e.message).not.toContain('secret_table');
  });
});
