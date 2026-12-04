import { describe, expect, it } from 'vitest';
import { normalizeBdPhone } from './phone.js';

describe('normalizeBdPhone', () => {
  it('accepts the common ways people type a BD mobile number', () => {
    expect(normalizeBdPhone('01712345678')).toBe('+8801712345678');
    expect(normalizeBdPhone('+8801712345678')).toBe('+8801712345678');
    expect(normalizeBdPhone('8801712345678')).toBe('+8801712345678');
    expect(normalizeBdPhone('1712345678')).toBe('+8801712345678');
    expect(normalizeBdPhone('+880 1712-345678')).toBe('+8801712345678');
  });

  it('accepts operator prefixes 013 to 019', () => {
    expect(normalizeBdPhone('01312345678')).toBe('+8801312345678');
    expect(normalizeBdPhone('01912345678')).toBe('+8801912345678');
  });

  it('rejects landlines, short numbers, and empty input', () => {
    expect(normalizeBdPhone('01123456789')).toBeNull();
    expect(normalizeBdPhone('0212345678')).toBeNull();
    expect(normalizeBdPhone('0171234567')).toBeNull();
    expect(normalizeBdPhone('')).toBeNull();
    expect(normalizeBdPhone('not-a-phone')).toBeNull();
  });
});
