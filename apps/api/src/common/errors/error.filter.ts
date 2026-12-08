import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ApiError, ErrorType } from './api-error';
import { requestIdOf } from '../request-id';

export interface ErrorBody {
  error: { type: ErrorType; code: string; message: string; param?: string; request_id: string };
}

/**
 * Turns every thrown error into the one error shape. Unknown errors become a 500 `api_error`
 * whose message never leaks internals (stack traces, SQL) to the client; they are logged instead.
 */
@Catch()
export class ApiErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger('ApiErrorFilter');

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    const requestId = requestIdOf(req);

    const apiError = toApiError(exception);
    if (apiError.status >= 500) {
      this.logger.error({ err: exception, request_id: requestId }, 'Unhandled error');
    }

    for (const [name, value] of Object.entries(apiError.headers)) res.setHeader(name, value);
    res.status(apiError.status).json(errorBody(apiError, requestId));
  }
}

/** The one error shape (Section 7). Also used to store error responses for idempotent replay. */
export function errorBody(apiError: ApiError, requestId: string): ErrorBody {
  return {
    error: {
      type: apiError.type,
      code: apiError.code,
      message: apiError.message,
      ...(apiError.param ? { param: apiError.param } : {}),
      request_id: requestId,
    },
  };
}

export function toApiError(exception: unknown): ApiError {
  if (exception instanceof ApiError) return exception;

  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const response = exception.getResponse();
    const message = extractMessage(response) ?? exception.message;
    if (status === 404) return new ApiError(404, 'invalid_request', 'route_not_found', message);
    if (status === 401)
      return new ApiError(401, 'authentication_error', 'unauthenticated', message);
    if (status === 403) return new ApiError(403, 'authentication_error', 'forbidden', message);
    if (status === 413) return new ApiError(413, 'invalid_request', 'payload_too_large', message);
    if (status === 429) return new ApiError(429, 'rate_limit_error', 'rate_limited', message);
    if (status < 500) return new ApiError(status, 'invalid_request', 'invalid_request', message);
  }

  return new ApiError(500, 'api_error', 'internal_error', 'Something went wrong on our side.');
}

function extractMessage(response: string | object): string | undefined {
  if (typeof response === 'string') return response;
  const message = (response as { message?: unknown }).message;
  if (Array.isArray(message)) return message.join('; ');
  return typeof message === 'string' ? message : undefined;
}
