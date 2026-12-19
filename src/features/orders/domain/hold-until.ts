import { businessDateKey, parseBusinessDate } from '@/lib/dates';

export const HOLD_UNTIL_NOTE_PREFIX = 'Order hold until - ';

/** Validate a date-only input without interpreting it in the browser timezone. */
export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** Hold dates are business dates in Asia/Dhaka and must be later than today. */
export function isFutureBusinessDate(value: string, today = businessDateKey(new Date())): boolean {
  return isCalendarDate(value) && value > today;
}

/** `min` for the date input, calculated in the application's business timezone. */
export function nextBusinessDateInput(now = new Date()): string {
  const today = businessDateKey(now);
  const tomorrow = new Date(parseBusinessDate(today).getTime() + 24 * 60 * 60 * 1000);
  return businessDateKey(tomorrow);
}

/** Keep the generated hold line in sync without discarding staff-written notes. */
export function synchronizeHoldUntilNote(
  note: string | null | undefined,
  holdUntil: string | null | undefined,
): string | null {
  const retained = (note ?? '')
    .split(/\r?\n/)
    .filter((line) => !/^Order hold until - \d{4}-\d{2}-\d{2}$/.test(line))
    .join('\n')
    .trim();
  const generated = holdUntil ? `${HOLD_UNTIL_NOTE_PREFIX}${holdUntil}` : '';
  const result = [retained, generated].filter(Boolean).join('\n');
  return result || null;
}
