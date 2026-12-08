import { hash, verify } from '@node-rs/argon2';

/**
 * Passwords use argon2id (Section 10): deliberately slow and memory-hard, so a stolen hash
 * cannot be brute-forced cheaply on GPUs. @node-rs/argon2's defaults are argon2id with
 * OWASP-recommended cost (19 MiB memory, 2 iterations).
 */
export function hashPassword(password: string): Promise<string> {
  return hash(password);
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false; // a malformed hash never authenticates
  }
}
