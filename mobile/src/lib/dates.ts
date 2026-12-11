/**
 * Business date/time helpers.
 *
 * The business timezone is Asia/Dhaka (UTC+6, fixed, no DST) — the same
 * timezone the Next.js application uses. Timestamps arrive as ISO-8601 UTC
 * strings; display and business-day grouping happen in Dhaka time.
 */

export const BUSINESS_TZ = 'Asia/Dhaka';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function parts(iso: string | Date | null | undefined): { y: number; mo: number; d: number; h: number; mi: number; ap: 'AM' | 'PM' } | null {
  if (!iso) return null;
  const date = typeof iso === 'string' ? new Date(iso) : iso;
  if (Number.isNaN(date.getTime())) return null;
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: BUSINESS_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
  const found: Record<string, string> = {};
  for (const part of fmt.formatToParts(date)) found[part.type] = part.value;
  const hour = Number(found.hour) % 12;
  return {
    y: Number(found.year),
    mo: Number(found.month),
    d: Number(found.day),
    h: hour === 0 ? 12 : hour,
    mi: Number(found.minute),
    ap: (found.hourPeriod ?? (Number(found.hour) >= 12 ? 'PM' : 'AM')) as 'AM' | 'PM',
  };
}

/** "09 Dec 2026" in business time, or "—". */
export function formatDate(value: string | Date | null | undefined): string {
  const p = parts(value);
  if (!p) return '—';
  return `${String(p.d).padStart(2, '0')} ${MONTHS[p.mo - 1]} ${p.y}`;
}

/** "09 Dec 2026, 02:30 PM" in business time, or "—". */
export function formatDateTime(value: string | Date | null | undefined): string {
  const p = parts(value);
  if (!p) return '—';
  return `${String(p.d).padStart(2, '0')} ${MONTHS[p.mo - 1]} ${p.y}, ${String(p.h).padStart(2, '0')}:${String(p.mi).padStart(2, '0')} ${p.ap}`;
}

/** "09 Dec" — compact list formatting. */
export function formatDateShort(value: string | Date | null | undefined): string {
  const p = parts(value);
  if (!p) return '—';
  return `${String(p.d).padStart(2, '0')} ${MONTHS[p.mo - 1]}`;
}

/** "02:30 PM" — compact time formatting. */
export function formatTime(value: string | Date | null | undefined): string {
  const p = parts(value);
  if (!p) return '—';
  return `${String(p.h).padStart(2, '0')}:${String(p.mi).padStart(2, '0')} ${p.ap}`;
}

/** `YYYY-MM-DD` business-date key — used for date filters and defaults. */
export function businessDateKey(value: string | Date = new Date()): string {
  const p = parts(value);
  if (!p) return '';
  return `${p.y}-${String(p.mo).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}

/** Today's business date (default for date inputs and report ranges). */
export function todayBusinessDate(): string {
  return businessDateKey(new Date());
}

/** `days` business days before today (inclusive counting handled by caller). */
export function businessDateDaysAgo(days: number): string {
  const date = new Date(Date.now() - days * 86_400_000);
  return businessDateKey(date);
}

/** Default report range: last 30 business days including today. */
export function defaultReportRange(): { from: string; to: string } {
  return { from: businessDateDaysAgo(29), to: todayBusinessDate() };
}

/** "3 minutes ago" / "in 2 days" style relative labels. */
export function formatRelative(value: string | Date | null | undefined): string {
  if (!value) return '—';
  const date = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return '—';
  const diffSeconds = Math.round((date.getTime() - Date.now()) / 1000);
  const abs = Math.abs(diffSeconds);
  const units: Array<[Intl.RelativeTimeFormatUnit, number]> = [
    ['year', 31_536_000],
    ['month', 2_592_000],
    ['day', 86_400],
    ['hour', 3600],
    ['minute', 60],
  ];
  try {
    const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
    for (const [unit, seconds] of units) {
      if (abs >= seconds) return rtf.format(Math.round(diffSeconds / seconds), unit);
    }
    return rtf.format(diffSeconds, 'second');
  } catch {
    return formatDate(date);
  }
}

/** True when the given ISO value falls on today's business date. */
export function isToday(value: string | Date | null | undefined): boolean {
  if (!value) return false;
  return businessDateKey(value) === todayBusinessDate();
}
