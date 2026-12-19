import { describe, expect, it } from 'vitest';
import { isCalendarDate, isFutureBusinessDate, nextBusinessDateInput, synchronizeHoldUntilNote } from '@/features/orders/domain/hold-until';

describe('order Hold until dates', () => {
  it('accepts only real YYYY-MM-DD calendar dates', () => {
    expect(isCalendarDate('2028-02-29')).toBe(true);
    expect(isCalendarDate('2027-02-29')).toBe(false);
    expect(isCalendarDate('2027-13-01')).toBe(false);
    expect(isCalendarDate('2027-2-01')).toBe(false);
  });

  it('requires a strictly later Asia/Dhaka business date', () => {
    expect(isFutureBusinessDate('2026-12-14', '2026-12-14')).toBe(false);
    expect(isFutureBusinessDate('2026-12-13', '2026-12-14')).toBe(false);
    expect(isFutureBusinessDate('2026-12-15', '2026-12-14')).toBe(true);
    expect(isFutureBusinessDate('2026-12-15x', '2026-12-14')).toBe(false);
  });

  it('computes the input minimum using the business date near UTC midnight', () => {
    expect(nextBusinessDateInput(new Date('2026-12-13T18:10:00.000Z'))).toBe('2026-12-15');
  });

  it('updates only its generated internal-note line and removes it when the date is cleared', () => {
    const first = synchronizeHoldUntilNote('Customer asked to delay\nOrder hold until - 2027-01-01', '2027-01-02');
    expect(first).toBe('Customer asked to delay\nOrder hold until - 2027-01-02');
    expect(synchronizeHoldUntilNote(first, null)).toBe('Customer asked to delay');
    expect(synchronizeHoldUntilNote(null, '2027-01-02')).toBe('Order hold until - 2027-01-02');
    expect(synchronizeHoldUntilNote(null, null)).toBeNull();
  });
});
