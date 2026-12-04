import { Algorithm, hash, verify } from '@node-rs/argon2';

// OWASP's recommended floor for argon2id: 19 MiB of memory and two passes.
const options = {
  algorithm: Algorithm.Argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
};

export function hashPassword(password: string): Promise<string> {
  return hash(password, options);
}

export function verifyPassword(password: string, passwordHash: string): Promise<boolean> {
  return verify(passwordHash, password);
}
