import { ValidationError, ValidationPipe } from '@nestjs/common';
import { ApiError } from './errors/api-error';

/**
 * Global validation (Section 3): unknown fields are rejected, not silently dropped, so a typo
 * like `ammount` is a 400 instead of a payment for the wrong amount.
 * The first failing field is reported as `param`, using dotted paths for nested objects
 * (e.g. `card.number`).
 */
export function createValidationPipe(): ValidationPipe {
  return new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    // No implicit conversion: "100" is not accepted where a number is expected.
    transformOptions: { enableImplicitConversion: false },
    exceptionFactory: (errors: ValidationError[]) => {
      const { path, message, missing } = firstError(errors);
      return ApiError.invalid(missing ? 'parameter_missing' : 'parameter_invalid', message, path);
    },
  });
}

function firstError(
  errors: ValidationError[],
  prefix = '',
): { path: string; message: string; missing: boolean } {
  for (const error of errors) {
    const path = prefix ? `${prefix}.${error.property}` : error.property;
    if (error.constraints) {
      const constraints = Object.entries(error.constraints);
      const [name, message] = constraints[0];
      const missing = name === 'isDefined' || error.value === undefined;
      const text = name === 'whitelistValidation' ? `Received unknown parameter: ${path}` : message;
      return { path, message: text, missing };
    }
    if (error.children?.length) return firstError(error.children, path);
  }
  return { path: prefix || 'body', message: 'The request is invalid.', missing: false };
}
