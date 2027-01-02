import { describe, expect, it } from 'vitest';
import { bengaliToEnglishDigits, containsBengaliDigits, formatPhone, isValidPhone, normalizePhone, toBengaliDigits } from '@/lib/validation/phone';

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

describe('Bengali digit conversion', () => {
  it('converts all ten Bengali digits to their English equivalents, and back', () => {
    expect(bengaliToEnglishDigits('০১২৩৪৫৬৭৮৯')).toBe('0123456789');
    expect(toBengaliDigits('0123456789')).toBe('০১২৩৪৫৬৭৮৯');
    // Round trip.
    expect(toBengaliDigits(bengaliToEnglishDigits('০১৭১২৩৪৫৬৭৮'))).toBe('০১৭১২৩৪৫৬৭৮');
  });

  it('preserves spaces, hyphens, parentheses and the + prefix while converting', () => {
    expect(bengaliToEnglishDigits('(+৮৮০) ১৭-১২৩৪ ৫৬৭৮')).toBe('(+880) 17-1234 5678');
    expect(bengaliToEnglishDigits('+৮৮০১৭১২৩৪৫৬৭৮')).toBe('+8801712345678');
    // Non-digit characters pass through unchanged both ways.
    expect(toBengaliDigits('(+880) 17-1234')).toBe('(+৮৮০) ১৭-১২৩৪');
    // Bengali letters and other characters are never touched.
    expect(bengaliToEnglishDigits('০১৭-ক-১২')).toBe('017-ক-12');
  });

  it('reports whether Bengali digits are present', () => {
    expect(containsBengaliDigits('০১৭১২৩৪৫৬৭৮')).toBe(true);
    expect(containsBengaliDigits('01৭1২৩৪৫৬৭৮')).toBe(true); // mixed
    expect(containsBengaliDigits('01712345678')).toBe(false);
    expect(containsBengaliDigits('')).toBe(false);
  });

  it('is length-preserving, so caret indices survive conversion', () => {
    const raw = '০১৭ ১২৩৪-৫৬৭৮';
    const converted = bengaliToEnglishDigits(raw);
    expect(converted.length).toBe(raw.length);
    // Mixed edits in the middle keep their length too.
    const mixed = '017১২345678';
    expect(bengaliToEnglishDigits(mixed).length).toBe(mixed.length);
  });
});

describe('phone normalisation accepts Bengali digits without weakening validation', () => {
  it('normalises a full Bengali number to the canonical English form', () => {
    expect(normalizePhone('০১৭১২৩৪৫৬৭৮')).toBe('01712345678');
    expect(normalizePhone('০১৭ ১২৩৪-৫৬৭৮')).toBe('01712345678');
    expect(normalizePhone('+৮৮০১৭১২৩৪৫৬৭৮')).toBe('01712345678');
    expect(normalizePhone('৮৮০১৭১২৩৪৫৬৭৮')).toBe('01712345678');
    expect(isValidPhone('০১৭১২৩৪৫৬৭৮')).toBe(true);
    expect(formatPhone('০১৭১২৩৪৫৬৭৮')).toBe('01712-345678');
  });

  it('normalises mixed Bengali/English input', () => {
    expect(normalizePhone('01৭১23৪৫6৭৮')).toBe('01712345678');
  });

  it('rejects the same invalid shapes written in Bengali digits', () => {
    expect(isValidPhone('০১২১২৩৪৫৬৭৮')).toBe(false); // invalid operator
    expect(isValidPhone('০১৭১২৩৪৫৬৭')).toBe(false); // too short
    expect(isValidPhone('০১৭১২৩৪৫৬৭৮৯')).toBe(false); // too long
    expect(isValidPhone('৯৯৭১২৩৪৫৬৭৮')).toBe(false); // not a number shape
    expect(normalizePhone('')).toBeNull();
    expect(normalizePhone(null)).toBeNull();
  });

  it('leaves English-only input exactly as before', () => {
    expect(normalizePhone('01712345678')).toBe('01712345678');
    expect(normalizePhone('017 1234-5678')).toBe('01712345678');
    expect(isValidPhone('01712345678')).toBe(true);
    expect(isValidPhone('not a phone')).toBe(false);
    expect(bengaliToEnglishDigits('01712345678')).toBe('01712345678');
  });
});
