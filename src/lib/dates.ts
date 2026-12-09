import { TZDate } from '@date-fns/tz';
import { format, formatDistanceToNowStrict } from 'date-fns';

/**
 * Business timezone is Asia/Dhaka (UTC+6, no DST). Timestamps are stored in UTC
 * and converted here for display and for business-date range filters.
 */
export const BUSINESS_TZ = 'Asia/Dhaka';
export const BUSINESS_TZ_OFFSET_MINUTES = 360;

const DISPLAY_DATE_TIME = 'dd MMM yyyy, hh:mm a';
const DISPLAY_DATE = 'dd MMM yyyy';

export function toBusinessDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  const date = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return null;
  return new TZDate(date.getTime(), BUSINESS_TZ);
}

export function formatDateTime(value: Date | string | null | undefined): string {
  const d = toBusinessDate(value);
  if (!d) return '—';
  return format(d, DISPLAY_DATE_TIME);
}

export function formatDate(value: Date | string | null | undefined): string {
  const d = toBusinessDate(value);
  if (!d) return '—';
  return format(d, DISPLAY_DATE);
}

export function formatDateShort(value: Date | string | null | undefined): string {
  const d = toBusinessDate(value);
  if (!d) return '—';
  return format(d, 'dd MMM');
}

export function formatRelative(value: Date | string | null | undefined): string {
  const d = toBusinessDate(value);
  if (!d) return '—';
  return formatDistanceToNowStrict(d, { addSuffix: true });
}

/** yyyy-MM-dd key in business timezone (used for day grouping). */
export function businessDateKey(value: Date | string): string {
  const d = toBusinessDate(value)!;
  return format(d, 'yyyy-MM-dd');
}

/** Parse a yyyy-MM-dd value as a business-timezone date at midnight. */
export function parseBusinessDate(value: string): Date {
  const [y, m, d] = value.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 0, 0, 0) - BUSINESS_TZ_OFFSET_MINUTES * 60_000);
}

export function startOfBusinessDay(value: Date = new Date()): Date {
  const bd = toBusinessDate(value)!;
  const key = format(bd, 'yyyy-MM-dd');
  return parseBusinessDate(key);
}

export function endOfBusinessDay(value: Date = new Date()): Date {
  const start = startOfBusinessDay(value);
  return new Date(start.getTime() + 86_400_000 - 1);
}

export function addDays(value: Date, days: number): Date {
  return new Date(value.getTime() + days * 86_400_000);
}

/** Date-only input value for a date field, in business timezone. */
export function toDateInputValue(value: Date | string | null | undefined): string {
  const d = toBusinessDate(value);
  if (!d) return '';
  return format(d, 'yyyy-MM-dd');
}

export function toDateTimeInputValue(value: Date | string | null | undefined): string {
  const d = toBusinessDate(value);
  if (!d) return '';
  return format(d, "yyyy-MM-dd'T'HH:mm");
}

/**
 * Convert a date-only form input (yyyy-MM-dd, interpreted in Dhaka) to the UTC
 * instant used for storage.
 */
export function fromDateInput(value: string | null | undefined): Date | undefined {
  if (!value) return undefined;
  return parseBusinessDate(value);
}

/**
 * Convert a datetime-local form input (interpreted in Dhaka) to UTC.
 */
export function fromDateTimeInput(value: string | null | undefined): Date | undefined {
  if (!value) return undefined;
  const [datePart, timePart = '00:00'] = value.split('T');
  const base = parseBusinessDate(datePart);
  const [h, m] = timePart.split(':').map(Number);
  return new Date(base.getTime() + h * 3_600_000 + m * 60_000);
}

export type DateRange = { from: Date; to: Date };

export function presetRange(preset: string): DateRange {
  const now = new Date();
  const today = parseBusinessDate(businessDateKey(now));
  switch (preset) {
    case 'today':
      return { from: today, to: endOfBusinessDay(now) };
    case '7d':
      return { from: addDays(today, -6), to: endOfBusinessDay(now) };
    case '30d':
      return { from: addDays(today, -29), to: endOfBusinessDay(now) };
    case 'month': {
      const bd = toBusinessDate(now)!;
      const first = parseBusinessDate(format(bd, 'yyyy-MM') + '-01');
      return { from: first, to: endOfBusinessDay(now) };
    }
    default:
      return { from: addDays(today, -29), to: endOfBusinessDay(now) };
  }
}

export function hoursSince(value: Date | string): number {
  return (Date.now() - new Date(value).getTime()) / 3_600_000;
}

export function isFutureDate(value: Date | string): boolean {
  return new Date(value).getTime() > Date.now() + 60_000;
}

/** Inclusive business-day range for report and filter queries. */
export function businessDayRange(from: string, to: string): { start: Date; end: Date } {
  return { start: parseBusinessDate(from), end: endOfBusinessDay(parseBusinessDate(to)) };
}

/** Default reporting window: the last 30 business days including today. */
export function defaultReportRange(): { from: string; to: string } {
  const today = startOfBusinessDay();
  return { from: format(toBusinessDate(addDays(today, -29))!, 'yyyy-MM-dd'), to: format(toBusinessDate(today)!, 'yyyy-MM-dd') };
}
