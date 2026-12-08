import { ValueTransformer } from 'typeorm';

/**
 * Postgres `bigint` arrives from the driver as a string (JS numbers cannot hold every int8).
 * This converts it to a real BigInt on read and back to a string on write, so money in our
 * entities is always `bigint`, never a string or a float.
 */
export const bigintTransformer: ValueTransformer = {
  to: (value: bigint | null | undefined) =>
    value === null || value === undefined ? value : value.toString(),
  from: (value: string | null) => (value === null ? null : BigInt(value)),
};
