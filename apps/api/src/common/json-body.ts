import { json, RequestHandler } from 'express';
import { ApiError } from './errors/api-error';

/**
 * JSON body parser with a 100 KB limit whose errors become our standard ApiError.
 * (Nest would otherwise turn a JSON syntax error into a generic BadRequestException and the
 * client could not tell "your JSON is broken" from "a field is wrong".)
 */
export function jsonBody(limit = '100kb'): RequestHandler {
  const parse = json({ limit });
  return (req, res, next) => {
    parse(req, res, (err?: unknown) => {
      if (!err) return next();
      const type = (err as { type?: string }).type;
      if (type === 'entity.parse.failed') {
        return next(
          new ApiError(
            400,
            'invalid_request',
            'invalid_json',
            'The request body is not valid JSON.',
          ),
        );
      }
      if (type === 'entity.too.large') {
        return next(
          new ApiError(
            413,
            'invalid_request',
            'payload_too_large',
            'The request body is larger than 100 KB.',
          ),
        );
      }
      return next(err);
    });
  };
}
