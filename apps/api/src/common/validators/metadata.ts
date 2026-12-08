import { registerDecorator, ValidationOptions } from 'class-validator';

export const METADATA_LIMITS = { keys: 20, keyLength: 40, valueLength: 500 } as const;

/** `metadata`: a flat object of up to 20 string values (Stripe's convention). */
export function isMetadata(value: unknown): value is Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return (
    entries.length <= METADATA_LIMITS.keys &&
    entries.every(
      ([k, v]) =>
        k.length > 0 &&
        k.length <= METADATA_LIMITS.keyLength &&
        typeof v === 'string' &&
        v.length <= METADATA_LIMITS.valueLength,
    )
  );
}

export function IsMetadata(options?: ValidationOptions) {
  return (target: object, propertyName: string) =>
    registerDecorator({
      name: 'isMetadata',
      target: target.constructor,
      propertyName,
      options: {
        message: `metadata must be an object of at most ${METADATA_LIMITS.keys} string values (keys up to ${METADATA_LIMITS.keyLength} characters, values up to ${METADATA_LIMITS.valueLength})`,
        ...options,
      },
      validator: { validate: isMetadata },
    });
}
