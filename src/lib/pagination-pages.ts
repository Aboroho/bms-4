
import { can } from '@/lib/auth/authorize';/**
 * Page numbers to render: first, last, and a window around the current page.
 *
 * A shop's order list is often sixty pages deep. "Previous / Next" plus a jump
 * box works but hides the fact that there *is* a shape to the result set — how
 * close you are to either end. This returns the few numbers worth showing and a
 * gap marker for the rest. It lives in `lib` so it can be unit-tested without a
 * React renderer.
 */
export type PageEntry = number | 'gap';

export function pageWindow(current: number, pages: number, span = 1): PageEntry[] {
  if (pages <= 7) return Array.from({ length: pages }, (_, index) => index + 1);
  const start = Math.max(2, current - span);
  const end = Math.min(pages - 1, current + span);
  const numbers: PageEntry[] = [1];
  if (start > 2) numbers.push('gap');
  for (let page = start; page <= end; page += 1) numbers.push(page);
  if (end < pages - 1) numbers.push('gap');
  numbers.push(pages);
  // A gap that only hides one number is not worth an ellipsis.
  return numbers.filter((entry, index, list) => {
    if (entry !== 'gap') return true;
    const previous = list[index - 1];
    const next = list[index + 1];
    return typeof previous === 'number' && typeof next === 'number' && next - previous > 1;
  });
}
