/**
 * Every error the API returns has the same shape (Section 7):
 *
 *   { "error": { "type", "code", "message", "param", "request_id" } }
 *
 * `type` is the broad category a client branches on; `code` is the specific reason.
 * Services throw ApiError; the global filter turns it (and anything else) into that shape.
 */
export type ErrorType =
  | 'invalid_request'
  | 'authentication_error'
  | 'idempotency_error'
  | 'rate_limit_error'
  | 'api_error'
  | 'card_error';

export interface ApiErrorOptions {
  param?: string;
  /** Extra response headers, e.g. Retry-After. */
  headers?: Record<string, string>;
}

export class ApiError extends Error {
  readonly param?: string;
  readonly headers: Record<string, string>;

  constructor(
    readonly status: number,
    readonly type: ErrorType,
    readonly code: string,
    message: string,
    options: ApiErrorOptions = {},
  ) {
    super(message);
    this.name = 'ApiError';
    this.param = options.param;
    this.headers = options.headers ?? {};
  }

  // Small factories so call sites read like sentences.
  static invalid(code: string, message: string, param?: string): ApiError {
    return new ApiError(400, 'invalid_request', code, message, { param });
  }

  static notFound(resource: string, id: string, param = 'id'): ApiError {
    return new ApiError(
      404,
      'invalid_request',
      'resource_missing',
      `No such ${resource}: '${id}'`,
      {
        param,
      },
    );
  }

  static conflict(code: string, message: string): ApiError {
    return new ApiError(409, 'invalid_request', code, message);
  }

  static unprocessable(code: string, message: string, param?: string): ApiError {
    return new ApiError(422, 'invalid_request', code, message, { param });
  }

  static unauthenticated(message = 'Invalid or missing credentials.'): ApiError {
    return new ApiError(401, 'authentication_error', 'unauthenticated', message);
  }

  static forbidden(message = 'You do not have access to this resource.'): ApiError {
    return new ApiError(403, 'authentication_error', 'forbidden', message);
  }
}
