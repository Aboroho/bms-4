import { describe, expect, it } from 'vitest';
import { businessDateKey, formatDate, parseBusinessDate, presetRange, startOfBusinessDay, endOfBusinessDay, hoursSince, addDays } from '@/lib/dates';

describe('business dates (Asia/Dhaka)', () => {
  it('formats UTC instants in Dhaka time', () => {
    // 2025-01-01T00:30Z is 06:30 in Dhaka (+06:00)
    expect(formatDate(new Date('2025-01-01T00:30:00Z'))).toBe('01 Jan 2025');
    // 2024-12-31T19:00Z is already 2025-01-01 01:00 in Dhaka
    expect(businessDateKey(new Date('2024-12-31T19:00:00Z'))).toBe('2025-01-01');
  });

  it('parses a business date to the Dhaka start of that day in UTC', () => {
    const parsed = parseBusinessDate('2025-03-10');
    expect(parsed.toISOString()).toBe('2025-03-09T18:00:00.000Z');
  });

  it('builds day boundaries and ranges', () => {
    const start = startOfBusinessDay(new Date('2025-06-15T13:45:00Z'));
    const end = endOfBusinessDay(new Date('2025-06-15T13:45:00Z'));
    expect(end.getTime() - start.getTime()).toBe(24 * 60 * 60 * 1000 - 1);
    const today = presetRange('today');
    expect(today.from <= today.to).toBe(true);
    const last7 = presetRange('last7');
    expect(last7.to.getTime() - last7.from.getTime()).toBeGreaterThan(6 * 24 * 60 * 60 * 1000);
  });

  it('computes hours since and adds days safely', () => {
    expect(Math.round(hoursSince(new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()))).toBe(2);
    expect(addDays(new Date('2025-01-31T00:00:00Z'), 1).toISOString()).toBe('2025-02-01T00:00:00.000Z');
  });
});
