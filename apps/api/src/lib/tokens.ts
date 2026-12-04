import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function randomToken(): string {
  return randomBytes(32).toString('base64url');
}

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** One recovery code, shown to the owner a single time at registration. */
export function generateRecoveryCode(): string {
  let raw = '';
  for (let i = 0; i < 8; i += 1) raw += ALPHABET[randomInt(ALPHABET.length)];
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

export function hashRecoveryCode(code: string): string {
  return sha256(code.replace(/[^A-Za-z0-9]/g, '').toUpperCase());
}

export function temporaryPassword(): string {
  return `Shop-${randomBytes(9).toString('base64url')}`;
}
