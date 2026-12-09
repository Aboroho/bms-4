import { describe, expect, it } from 'vitest';
import { formatPhone, isValidPhone, normalizePhone } from '@/lib/validation/phone';

describe('Bangladeshi phone normalisation', () => {
  it('normalises every accepted shape to 01XXXXXXXXX', () => {
    expect(normalizePhone('01712345678')).toBe('01712345678');
    expect(normalizePhone('+8801712345678')).toBe('01712345678');
    expect(normalizePhone('8801712345678')).toBe('01712345678');
    expect(normalizePhone('017 1234-5678')).toBe('01712345678');
  });

  it('rejects invalid operator prefixes and lengths', () => {
    expect(isValidPhone('01212345678')).toBe(false);
    expect(isValidPhone('0171234567')).toBe(false);
    expect(isValidPhone('017123456789')).toBe(false);
    expect(isValidPhone('01912345678')).toBe(true);
  });

  it('formats for display', () => {
    expect(formatPhone('+8801812345678')).toBe('01812-345678');
    expect(formatPhone(null)).toBe('—');
  });
});
