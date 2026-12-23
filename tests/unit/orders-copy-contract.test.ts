import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * Order module copy contract, as source assertions.
 *
 * The Orders list and Order Detail pages dropped helper prose that merely
 * repeated section headings or data, while operational warnings, required
 * instructions, financial explanations, reasons/notes, and every status badge
 * stay. The pages are server components, so the copy invariants are pinned
 * here as source assertions.
 */
const read = (path: string) => readFileSync(path, 'utf8');

const ORDERS_PAGE = 'src/app/(dashboard)/orders/page.tsx';
const ORDER_DETAIL_PAGE = 'src/app/(dashboard)/orders/[id]/page.tsx';
const ACTIVITY_TAB = 'src/features/orders/ui/components/order-detail-activity-tab.tsx';
const CUSTOMER_TAB = 'src/features/orders/ui/components/order-detail-customer-courier-tab.tsx';
const LINE_ITEMS_TAB = 'src/features/orders/ui/components/order-detail-line-items-tab.tsx';
const TIMELINE = 'src/features/orders/ui/components/order-activity-timeline.tsx';
const FINANCIAL_TAB = 'src/features/orders/ui/components/order-detail-financial-tab.tsx';
const EXCHANGE_PANEL = 'src/features/returns/ui/components/exchange-panel.tsx';
const LINE_OUTCOMES = 'src/features/orders/ui/components/line-outcomes-panel.tsx';

describe('order module copy contract', () => {
  it('removes the redundant helper prose from the Orders list and Order Detail sections', () => {
    expect(read(ORDERS_PAGE)).not.toContain('Order and courier statuses are tracked independently.');
    expect(read(TIMELINE)).not.toContain('Order status changes and courier updates');
    expect(read(TIMELINE)).not.toContain('Quantity outcomes stay in Return');
    expect(read(ACTIVITY_TAB)).not.toContain('Status changes, delivery events, and audited actions in readable form.');
    expect(read(CUSTOMER_TAB)).not.toContain('Customer contact and delivery information for this order.');
    expect(read(LINE_ITEMS_TAB)).not.toContain('Linked exchange transactions. Items selected for exchange');
  });

  it('keeps status badges, operational warnings, and financial explanations', () => {
    // The Order Detail header keeps its Order, Courier and Store badges. The
    // Settlement badge no longer lives in the header — it is a labelled,
    // permission-gated value inside the Financial summary tab.
    const detail = read(ORDER_DETAIL_PAGE);
    expect(detail).toContain('>Order<');
    expect(detail).toContain('>Courier<');
    expect(detail).not.toContain('>Settlement<');
    expect(detail).not.toContain('order.settlementStatus');
    expect(detail).toContain('>Store<');
    // Necessary financial explanations remain.
    const financial = read(FINANCIAL_TAB);
    expect(financial).toContain('Order-level discount is kept separate');
    expect(financial).toContain('Settlement stays unsettled until it is.');
    // Operational instructions remain.
    expect(read(EXCHANGE_PANEL)).toContain('Replacement delivery does not close this step.');
    expect(read(LINE_OUTCOMES)).toContain('Pick a target status for one line');
  });

  it('drops the after-line-discount label wording without touching the values', () => {
    const tab = read(LINE_ITEMS_TAB);
    expect(tab).not.toContain('after line discount');
    // The discounted value is still the effective unit (lineTotal / quantity).
    expect(tab).toContain('dec(line.lineTotal).div(line.quantity)');
    expect(tab).toContain('formatMoney(line.lineTotal)');
  });
});
