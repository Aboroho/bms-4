import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';

/**
 * The responsive rules, as assertions.
 *
 * There is no browser in this environment, so layout cannot be rendered and
 * measured. What *can* be checked is the set of source properties that decide
 * whether a screen survives a 320px viewport: a control wider than the screen, a
 * grid with more columns than a phone can hold, a dialog that is only a desktop
 * modal, a wide table with no mobile counterpart. Each of those broke a real
 * screen before it was fixed, so each is pinned here.
 *
 * This is deliberately a test: `npm test` runs it, so the rules cannot
 * quietly rot.
 */
const files = execSync('git ls-files --cached --others --exclude-standard "src/**/*.tsx" "src/**/*.css"', { encoding: 'utf8' })
  .trim()
  .split('\n')
  .filter((file) => Boolean(file) && existsSync(file));

const read = (path: string) => readFileSync(path, 'utf8');
// The order detail page renders from a feature loader; assertions cover both.
const readOrderDetailPage = () =>
  read('src/app/(dashboard)/orders/[id]/page.tsx') +
  read('src/features/orders/application/queries/order-detail-page.ts') +
  read('src/features/orders/ui/components/order-detail-tabs.tsx') +
  // The tab panels were split into focused components; assertions span them all.
  read('src/features/orders/ui/components/order-detail-line-items-tab.tsx') +
  read('src/features/orders/ui/components/order-detail-customer-courier-tab.tsx') +
  read('src/features/orders/ui/components/order-detail-financial-tab.tsx') +
  read('src/features/orders/ui/components/order-detail-activity-tab.tsx') +
  // The activity timeline is its own component since the vertical-stepper rework.
  read('src/features/orders/ui/components/order-activity-timeline.tsx');

/** The width available inside a 320px phone once the page's own padding is taken. */
const PHONE_CONTENT = 288;

describe('responsive layout', () => {
  it('has no control wider than a phone screen', () => {
    const offenders: string[] = [];
    for (const file of files) {
      read(file)
        .split('\n')
        .forEach((line, index) => {
          for (const match of line.matchAll(/(?:^|[\s"'])w-\[(\d+)px\]/g)) {
            if (Number(match[1]) > PHONE_CONTENT) offenders.push(`${file}:${index + 1} ${match[0]}`);
          }
        });
    }
    // A popover capped with min(…, 100vw) is the accepted way to keep one.
    expect(offenders).toEqual([]);
  });

  it('caps every popover and menu to the viewport', () => {
    // These are portalled, so anything wider than the screen widens the document
    // rather than being clipped. The primitive must enforce the cap itself, so a
    // caller cannot reintroduce an overflow by asking for a fixed width.
    expect(read('src/components/ui/popover.tsx')).toContain('max-w-[calc(100vw-1.5rem)]');
    expect(read('src/components/ui/dropdown-menu.tsx')).toContain('max-w-[calc(100vw-1rem)]');
  });

  it('does not use Tailwind v3 arbitrary-variable syntax', () => {
    // `w-[--var]` compiles to nothing under Tailwind 4: the size silently
    // disappears and the element falls back to its own default.
    const offenders = files.filter((file) => {
      if (file.includes('/ui/')) return false;
      return /\[--[\w-]+\]/.test(read(file));
    });
    expect(offenders).toEqual([]);
  });

  it('keeps a mobile presentation for every wide table', () => {
    /*
     * A table is allowed to be a table on a desktop as long as one of:
     *  - it scrolls inside its own container and is desktop-only, or
     *  - a card layout is rendered beside it for small screens.
     * The only file that renders raw <table> markup is checked for the same.
     */
    const offenders: string[] = [];
    for (const file of files.filter((entry) => entry.endsWith('.tsx') && !entry.includes('/ui/'))) {
      const source = read(file);
      const hasWideTable = /<table className="[^"]*min-w-\[\d{3}px\]/.test(source);
      if (!hasWideTable) continue;
      const desktopOnly = /hidden[^"]*md:block/.test(source) || /hidden[^"]*lg:block/.test(source);
      const scrolls = /overflow-x-auto/.test(source);
      const mobileCards = /md:hidden/.test(source);
      if (!((desktopOnly && scrolls) || mobileCards)) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });

  it('gives every long form an action reachable on a phone', () => {
    /*
     * The sidebar column collapses below the whole form on a phone. Without the
     * shared bar, the only submit button is at the end of a long scroll.
     */
    for (const file of [
      'src/features/orders/ui/components//order-form.tsx',
      'src/features/purchases/ui/components//purchase-form.tsx',
    ]) {
      const source = read(file);
      expect(source, file).toContain('<MobileFormActions>');
      expect(source, file).toContain('FORM_ACTION_BAR_SPACE');
    }
    /*
     * The product form is the longest of the three and is now reachable at every
     * width rather than only on a phone: one bar, pinned to the bottom on desktop
     * and mobile alike, with the bottom padding reserved at every width too.
     */
    const productForm = read('src/features/catalogue/ui/components//product-form.tsx');
    expect(productForm).toContain('<MobileFormActions showOnDesktop>');
    expect(productForm).toContain('FORM_ACTION_BAR_SPACE_ALWAYS');
    // The old desktop-only pair of buttons at the end of the form is gone.
    expect(productForm).not.toContain('hidden items-center gap-2 lg:flex');
    const actions = read('src/components/shared/mobile-form-actions.tsx');
    expect(actions).toContain('env(safe-area-inset-bottom)');
    // Other long forms keep the phone-only bar they already had.
    expect(actions).toContain("'lg:hidden'");
  });

  it('keeps mobile content and fixed actions aligned to the safe-area-aware bottom navigation', () => {
    const shell = read('src/components/layout/app-shell.tsx');
    const styles = read('src/app/globals.css');
    const actions = read('src/components/shared/mobile-form-actions.tsx');
    expect(styles).toContain('--mobile-bottom-nav-height: calc(3.75rem + env(safe-area-inset-bottom, 0px))');
    // Content also clears the floating create button, not only the nav.
    expect(styles).toContain('--mobile-fab-clearance');
    expect(styles).toContain('.mobile-bottom-nav');
    expect(styles).toContain('padding-bottom: env(safe-area-inset-bottom, 0px)');
    // The nav is permanently fixed to the layout viewport's bottom edge
    // (bottom-0): it must never be positioned from the visual viewport, so
    // the keyboard cannot move or flicker it.
    expect(shell).toContain('mobile-bottom-nav fixed inset-x-0 bottom-0 ');
    expect(shell).not.toContain('bottom-[calc(100dvh_-_var(--vv-height');
    // While the software keyboard is actually open the nav is hidden
    // entirely (never floating above the keyboard): the shell's shared
    // visual-viewport hook owns the html[data-keyboard-open] attribute and
    // globals.css removes the nav from layout under it.
    expect(styles).toContain('html[data-keyboard-open] .mobile-bottom-nav');
    expect(read('src/components/shared/use-visual-viewport.ts')).toContain('dataset.keyboardOpen');
    // The shell still publishes the visible viewport (shared visual-viewport
    // hook) and sizes its content column to it on mobile.
    expect(shell).toContain("useVisualViewport({ heightVar: '--vv-height', topVar: '--vv-top', target: 'document' })");
    expect(shell).toContain('min-h-[var(--vv-height,100dvh)]');
    expect(styles).toContain('min-height: var(--vv-height, 100dvh)');
    expect(shell).toContain('pb-[calc(var(--mobile-bottom-nav-height)_+_var(--mobile-fab-clearance))]');
    expect(actions).toContain('bottom-[var(--mobile-bottom-nav-height)]');
    expect(actions).toContain("'pb-[6.5rem]");
  });

  it('lays grouped form fields out by container width (shared FieldRow), full-width when they do not fit', () => {
    const formField = read('src/components/shared/form-field.tsx');
    // One shared container-query row: single column until the CONTAINER can
    // hold a comfortable pair, then two columns — the same rule in pages,
    // dialogs and drawers, at every viewport.
    expect(formField).toContain('export function FieldRow');
    expect(formField).toContain('@container');
    expect(formField).toContain("'@[24rem]:grid-cols-2'");
    expect(formField).toContain("'@[19rem]:grid-cols-2'");

    // The order form's setup fields and discount pair use it; the old
    // always-two-columns squeeze on phones is gone.
    const orderForm = read('src/features/orders/ui/components//order-form.tsx');
    expect(orderForm).toContain('<FieldRow');
    expect(orderForm).toContain('columnsAt="compact"');
    expect(orderForm).not.toContain('grid-cols-2');

    // The customer/delivery panels pair fields by container width too.
    expect(read('src/features/orders/ui/components//customer-panel.tsx')).toContain('<FieldRow');
    expect(read('src/features/orders/ui/components//order-customer-editor.tsx')).toContain('<FieldRow');
    expect(read('src/features/customers/ui/components//customer-form.tsx')).toContain('<FieldRow');
    expect(read('src/features/purchases/ui/components//purchase-form.tsx')).toContain('<FieldRow');
    expect(read('src/features/catalogue/ui/components//product-form.tsx')).toContain('<FieldRow');

    // The line editor's attribute selectors share a wrapping flex row whose
    // cells grow full-width when they wrap, with stretch-fit triggers.
    const lineEditor = read('src/features/orders/ui/components//order-line-editor.tsx');
    expect(lineEditor).toContain('flex-[1_1_10rem]');
    expect(lineEditor).toContain('<FieldRow');
    expect(lineEditor).not.toContain('max-w-44');
  });

  it('coordinates mobile drawer and backdrop transitions without ignoring reduced-motion preferences', () => {
    const shell = read('src/components/layout/app-shell.tsx');
    const styles = read('src/app/globals.css');
    expect(shell).toContain('data-mobile-navigation-drawer');
    expect(shell).toContain('overlayClassName="mobile-navigation-overlay"');
    expect(styles).toContain('@keyframes mobile-navigation-panel-in');
    expect(styles).toContain('@keyframes mobile-navigation-panel-out');
    expect(styles).toContain('@keyframes mobile-navigation-overlay-in');
    expect(styles).toContain('@keyframes mobile-navigation-overlay-out');
    expect(styles).toContain('animation: mobile-navigation-panel-in 280ms');
    expect(styles).toContain('animation: mobile-navigation-panel-out 200ms');
    expect(styles).toContain('animation: mobile-navigation-overlay-in 240ms');
    expect(styles).toContain('animation: mobile-navigation-overlay-out 180ms');
    expect(styles).toContain('@media (prefers-reduced-motion: reduce)');
  });

  it('retains the purchase create-another workflow in its compact mobile action bar', () => {
    // A compact icon must not make a distinct action disappear on a phone.
    const purchase = read('src/features/purchases/ui/components//purchase-form.tsx');
    expect(purchase).toContain('onClick={onSaveAndCreateAnother}');
    expect(purchase).toContain('aria-label="Save and create another purchase"');
  });

  it('keeps store switching reachable in the mobile navigation drawer', () => {
    const shell = read('src/components/layout/app-shell.tsx');
    const topbar = read('src/components/layout/topbar.tsx');
    const sidebar = read('src/components/layout/sidebar.tsx');
    expect(shell).toContain('storeSwitcher=');
    expect(shell).toContain('<StoreSelect');
    expect(shell).toContain('storePending={storePending}');
    expect(shell).toContain('onStoreChange={onStoreChange}');
    expect(topbar).toContain('storePending: boolean');
    expect(topbar).toContain('onStoreChange: (value: string) => void');
    expect(sidebar).toContain('storeSwitcher?: React.ReactNode');
  });

  it('uses the shared Draggable Bottom Sheet for long, control-heavy forms', () => {
    const responsive = read('src/components/shared/responsive-dialog.tsx');
    const sheet = read('src/components/shared/draggable-bottom-sheet.tsx');
    expect(responsive).toContain('<DraggableBottomSheet');
    expect(responsive).toContain('mobilePresentation === \'dialog\'');
    expect(responsive).toContain("mobilePresentation = 'bottom-sheet'");
    expect(responsive).toContain('flex max-h-[calc(100dvh-3rem)] flex-col gap-0 overflow-hidden');
    expect(responsive).toContain('pr-12 text-left');
    expect(sheet).toContain('const MIN_DEFAULT_HEIGHT = 0.4');
    expect(sheet).toContain('const MAX_DEFAULT_HEIGHT = 0.8');
    expect(sheet).toContain('defaultHeight: number');
    expect(sheet).toContain("const SHEET_TRANSITION =");
    expect(sheet).toContain('draggable-bottom-sheet-scroll min-h-0 flex-1 overflow-y-auto');
    expect(sheet).toContain('env(safe-area-inset-top)');
    expect(sheet).toContain('env(safe-area-inset-bottom)');
    expect(sheet).toContain('window.visualViewport');
    expect(sheet).toContain('handleOnly');
    expect(sheet).toContain('onPointerDown={handlePointerDown}');
    expect(sheet).toContain('onPointerMove={handlePointerMove}');
    expect(sheet).toContain('data-draggable-bottom-sheet-state={mode}');
    expect(sheet).not.toMatch(/initialHeight|scrollableAncestors|touchmove|onPointerDownCapture/);
    expect(sheet).not.toMatch(/sticky|position:\s*sticky/);
    for (const file of [
      'src/features/admin/ui/components//role-editor.tsx',
      'src/features/courier/ui/components//courier-panel.tsx',
      'src/features/returns/ui/components//refunds-panel.tsx',
      'src/features/orders/ui/components//line-outcomes-panel.tsx',
    ]) {
      const source = read(file);
      expect(source, file).toContain('<ResponsiveDialog');
      expect(source, file).not.toContain('<DialogContent');
    }
  });

  it('puts report date, status and dimension filters in the shared responsive drawer', () => {
    const reportFilters = read('src/features/reports/ui/components//report-filters.tsx');
    expect(reportFilters).toContain('<ResponsiveFilters');
    expect(reportFilters).toContain('aria-label="Date range"');
    expect(reportFilters).toContain('<FilterField label="From">');
    expect(reportFilters).toContain('<FilterField label="To">');
    expect(reportFilters).toContain('<FilterField key={key} label={REPORT_FILTER_LABELS[key]}>');
    expect(reportFilters).not.toContain('<FiltersBar>');
  });

  it('uses a responsive drawer or full-screen dialog for every modal form', () => {
    const offenders: string[] = [];
    for (const file of files.filter((entry) => entry.endsWith('.tsx') && !entry.includes('/ui/'))) {
      const source = read(file);
      for (const match of source.matchAll(/<DialogContent\b[^>]*>[\s\S]*?<\/DialogContent>/g)) {
        if (/<form\b/i.test(match[0])) offenders.push(`${file}:${source.slice(0, match.index).split('\n').length}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('keeps the ROMS order-detail tabs exact and separates their workflows', () => {
    const page = readOrderDetailPage();
    const tabSource = read('src/features/orders/ui/components/order-detail-tabs.tsx');
    const tabShell = read('src/features/orders/ui/components/order-detail-tabs-shell.tsx');
    // The section list is data now, so the phone picker and the tablet strip
    // cannot drift apart.
    const tabs = [...tabSource.matchAll(/\{ value: '([^']+)', label: '([^']+)' \}/g)]
      .map((match) => [match[1], match[2]]);
    expect(tabs).toEqual([
      ['line-items', 'Overview and Items'],
      ['customer-courier', 'Customer & courier'],
      ['return-delivery', 'Return & delivery'],
      ['exchange', 'Exchange'],
      ['financial-summary', 'Financial summary'],
      // The Communication tab (Meta messaging history) is conditional: it only
      // renders when the page supplies captured history — the other tabs are
      // untouched by it.
      ['communication', 'Communication'],
      ['related-activity', 'Related activity'],
      ['exchange-history', 'Exchange history'],
    ]);
    expect(tabSource).toContain("...(communication ? [{ value: 'communication', label: 'Communication' }] : [])");
    // One horizontally scrollable strip at every width: no picker that hid the
    // tabs on a phone, and no second row of wrapped tabs.
    expect(tabShell).toContain('<TabsTrigger');
    expect(tabShell).toContain('overflow-x-auto');
    expect(tabShell).not.toContain('<Select');
    expect(tabShell).toContain("strip.querySelector<HTMLElement>('[data-state=\"active\"]')");
    expect(page.match(/<RefundsPanel\b/g)).toHaveLength(1);
    expect(page).not.toContain('ExchangeChainTimeline');
    expect(page).not.toContain('getExchangeChainTimeline');
    // Activity History ordering moved into the unified dedup layer: stable
    // newest-first (`right - left`) before rendering.
    expect(page).not.toContain('left.createdAt.getTime() - right.createdAt.getTime()');
    expect(read('src/features/orders/domain/activity-events.ts')).toContain('ms(right.createdAt) - ms(left.createdAt)');

    const lineItems = page.split('<TabsContent value="line-items"')[1]?.split('</TabsContent>')[0] ?? '';
    expect(lineItems).toContain('>Unit price<');
    expect(lineItems).toContain('>Quantity<');
    expect(lineItems).toContain('>Total<');
    // On phones the values are one full-width row of three even columns; on
    // desktop the same figures align right in one horizontal row per item.
    expect(lineItems).toContain('grid-cols-3');
    expect(lineItems).toContain('lg:flex');
    expect(lineItems).toContain('data-line-variant-column');
    expect(lineItems).toContain('data-line-status-column');
    // The line status is presented exactly once per line item (spec 7.1) — the
    // mobile badge and the desktop column render the same single status.
    expect(lineItems).not.toContain('Line status');
    expect((lineItems.match(/<StatusBadge status=\{line\.status\}/g) ?? [])).toHaveLength(2);
    // One Order Notes section per tab directly below the line-item list.
    expect((lineItems.match(/data-order-notes/g) ?? []).length).toBeGreaterThan(0);
    expect(lineItems).toContain('<OrderActivityTimeline entries={activityTimeline} />');
    expect(lineItems).not.toContain('line.productTitle');
    expect(lineItems).not.toContain('Each row is a persisted quantity split');
    expect(lineItems).not.toContain('Financial Summary');
    expect(lineItems).toContain('Exchange relationship');

    const financialSummary = page.split('<TabsContent value="financial-summary"')[1]?.split('</TabsContent>')[0] ?? '';
    expect(financialSummary).toContain('Order economics');
    expect(financialSummary).toContain('Profit / loss');
    expect(financialSummary).toContain('<RefundsPanel');

    const exchange = read('src/features/returns/ui/components//exchange-panel.tsx');
    expect(exchange).toContain('SelectExchangeDialog');
    expect(exchange).not.toContain('StatusActions');
    expect(exchange).not.toContain('receiveExchangeGoodsAction');
    expect(read('src/features/returns/ui/components//exchange-history-tab.tsx')).not.toContain('Direct parent and direct replacement orders only');
  });

  it('makes a cancelled exchange read-only in detail and list views while allowing admin deletion', () => {
    const page = readOrderDetailPage();
    expect(page).toContain("const isCancelledExchange = order.isExchange && order.status === 'CANCELLED';");
    // Editing (both surfaces) follows the shared domain decision alone:
    // cancellation is decided there for EVERY cancelled order, so the page
    // needs no cancelled-exchange special case of its own any more.
    expect(page).toContain('const canEditOrder = canEditThisOrder;');
    expect(page).toContain('const canEditLineItems = canEditThisOrder;');
    const editability = read('src/features/orders/domain/order-editability.ts');
    expect(editability).toContain("cancelled: order.status === 'CANCELLED'");
    expect(editability).toContain("'ORDER_CANCELLED_READ_ONLY'");
    expect(editability).not.toContain('cancelledExchange');
    // The Edit-items collection is built by the shared builder, which drops
    // cancelled lines before merging (history stays in `order.lines`).
    expect(page).toContain('buildOrderEditorLines(order.lines)');
    const editorLines = read('src/features/orders/application/queries/order-editor-lines.ts');
    expect(editorLines).toContain("if (line.status === 'CANCELLED') continue;");
    // Whether an order is still editable is decided by one shared rule, so the
    // page, the server action and the command cannot disagree about a cancelled
    // exchange, a settled order or a live courier booking.
    expect(page).toContain('orderEditRestrictions({');
    expect(page).toContain("from '@/features/orders/domain/order-editability';");
    expect(page).toContain('!order.isExchange || (isCancelledExchange && user.isSuperAdmin)');
    expect(page).toContain("canDelete={order.isExchange ? user.isSuperAdmin : can('orders.delete')}");
    // The status workflow moved into the order action bar, which keeps the same
    // cancelled-exchange gate for Change status, Send to courier and dispatch.
    expect(page).toContain('<OrderActionBar');
    expect(page).toContain('isCancelledExchange={isCancelledExchange}');
    const actionBar = read('src/features/orders/ui/components/order-action-bar.tsx');
    expect(actionBar).toContain('const showChangeStatus = !isCancelledExchange && canChangeStatus;');
    expect(actionBar).toContain('const showSendToCourier = !isCancelledExchange');
    expect(actionBar).toContain('!isCancelledExchange &&\n    canDispatch &&');
    // Exchange entry points are now gated by the granular exchange permissions
    // resolved in the order's own store rather than by a global `exchanges.manage`.
    expect(page).toContain('canStartExchange={canStartExchange}');
    expect(page).not.toContain("can('exchanges.manage')");

    const list = read('src/app/(dashboard)/orders/page.tsx');
    expect(list).toContain("rows.filter((row) => !(row.isExchange && row.status === 'CANCELLED'))");
    expect(read('src/features/orders/ui/view-models/order-list-card-data.ts'))
      .toContain("const canSelectRow = canSelect && !(row.isExchange && row.status === 'CANCELLED');");
    expect(read('src/features/orders/ui/components//order-list-card.tsx'))
      .toContain("const canSelectRow = canSelect && !(row.isExchange && row.status === 'CANCELLED');");

    const editPage = read('src/app/(dashboard)/orders/[id]/edit/page.tsx');
    expect(editPage).toContain('await assertOrderEditable(user, id)');
    expect(editPage).toContain('requiresEditReason={requiresEditReason}');
    expect(read('src/features/orders/ui/components//order-form.tsx')).toContain('Reason for restricted edit');
  });

  it('keeps the expanded order snapshot visually distinct and state controlled by the card grid', () => {
    const page = read('src/app/(dashboard)/orders/page.tsx');
    const grid = read('src/features/orders/ui/components//order-card-grid.tsx');
    const mobileUi = read('src/features/orders/ui/components//order-list-card-mobile-ui.tsx');
    const desktopUi = read('src/features/orders/ui/components//order-list-card-desktop-ui.tsx');
    const expanded = read('src/features/orders/ui/components//order-expanded-row.tsx');
    // The page renders the card grid through the shared selection surface, which
    // owns the selection state and passes it to both the grid and the bar.
    expect(page).toContain('<OrderListSelectionSurface');
    expect(page).toContain('gridLabel={`Orders, ${rows.length} displayed`}');
    expect(read('src/features/orders/ui/components//order-list-selection-surface.tsx'))
      .toContain('<OrderCardGrid label={gridLabel} items={items} selectedIds={selected} onToggleSelect={toggleSelect} />');
    expect(page).not.toContain('OrderExpandedRowMobile');
    expect(page).not.toContain('<DataTable');
    expect(grid).toContain('expandedId');
    expect(grid).toContain('window.matchMedia');
    expect(mobileUi).toContain('data-order-card-disclosure');
    expect(desktopUi).toContain('data-order-card-disclosure');
    expect(mobileUi).toContain('aria-expanded={expanded}');
    expect(desktopUi).toContain('aria-expanded={expanded}');
    expect(mobileUi).not.toContain('Expanded order details');
    expect(desktopUi).not.toContain('Expanded order details');
    // Expanded order cards use one borderless, dashed-top container (task p/1H).
    expect(mobileUi).toContain('border-t-2 border-dashed border-primary/40 bg-primary/[0.04]');
    expect(desktopUi).toContain('border-t-2 border-dashed border-primary/40 bg-primary/[0.04]');
    expect(expanded).toContain('Line items');
    expect(expanded).toContain('Store and Channel');
    expect(expanded).toContain('xl:grid-cols-2');
    expect(expanded).not.toContain('order.createdByName');
    expect(expanded).not.toContain('order.customerPhone');
    expect(expanded).not.toContain('order.deliveryAddress');
    expect(expanded).not.toContain('order.refunds');
    expect(read('src/features/orders/application/queries/order-list.ts')).toContain('createdByName: true');
    expect(expanded).not.toContain('truncate');
    expect(expanded).not.toContain('order.settlementStatus');
    expect(expanded).not.toContain('order.collectedAmount');
    expect(expanded).not.toContain('Recent activity');
    expect(expanded).toContain('LINE_STATUS_LABELS[line.status]');
  });

  it('uses one full-width order row at every viewport with sections side by side when wide', () => {
    const page = read('src/app/(dashboard)/orders/page.tsx');
    const grid = read('src/features/orders/ui/components//order-card-grid.tsx');
    const filters = read('src/features/orders/ui/components//order-filters.tsx');

    const mobileUi = read('src/features/orders/ui/components//order-list-card-mobile-ui.tsx');
    const desktopUi = read('src/features/orders/ui/components//order-list-card-desktop-ui.tsx');
    const expanded = read('src/features/orders/ui/components//order-expanded-row.tsx');
    const ui = `${mobileUi}\n${desktopUi}\n${expanded}`;
    // One order per row at EVERY viewport — neighbouring orders never share a
    // line. The card variant switch stays at 768px.
    expect(grid).toContain('grid-cols-1');
    expect(grid).not.toContain('sm:grid-cols-2');
    expect(grid).not.toContain('xl:grid-cols-3');
    expect(grid).not.toContain('space-y-3');
    expect(grid).toContain("'(min-width: 768px)'");
    // Same grid through the shared selection surface (selection spans the bar).
    expect(page).toContain('<OrderListSelectionSurface');
    expect(page).toContain('gridLabel={`Orders, ${rows.length} displayed`}');
    expect(page).toContain('buildOrderListCardData(row, canSelectOrders, targetsForRow(row))');
    expect(mobileUi).toContain('data-order-list-card-ui="mobile"');
    expect(desktopUi).toContain('data-order-list-card-ui="desktop"');
    // The phone summary keeps its divided rows and pairs compact facts in a
    // two-column grid. The desktop card's section grid follows the CARD width
    // (container queries), never the viewport, so it cannot clip inside a
    // narrower grid column: stacked, then paired, then four columns only on a
    // genuinely wide card.
    expect(mobileUi).toContain('divide-y');
    expect(mobileUi).toContain('grid-cols-2');
    expect(desktopUi).toContain('@container');
    expect(desktopUi).toContain('@md:grid-cols-2');
    expect(desktopUi).toContain('@5xl:grid-cols-[minmax(0,1.25fr)_minmax(0,1.1fr)_minmax(0,1.1fr)_minmax(0,0.95fr)]');
    expect(desktopUi).not.toContain('lg:grid-cols-4');
    expect(desktopUi).not.toContain(' xl:grid-cols-4');
    expect(desktopUi).not.toContain('@xl:grid-cols-4');
    // Selection checkbox placement: inline at the start of the desktop row
    // (never absolutely positioned over the order information); beside the
    // View button in the mobile card's action row. Same controlled state.
    expect(desktopUi).not.toContain('absolute right-3 top-3');
    expect(mobileUi).toContain('onSelectedChange(event.target.checked)');
    expect(expanded).toContain('xl:grid-cols-2');
    expect(ui).not.toMatch(/grid-cols-(?:3|5|6)/);
    expect(ui).not.toContain('overflow-x-auto');
    expect(ui).not.toContain('min-w-[54rem]');
    expect(ui).not.toContain('truncate');
    expect(page).not.toContain('<DataTable');
    expect(page).not.toContain('{grandTotal} orders');
    expect((filters.match(/<Search\b/g) ?? [])).toHaveLength(1);
  });

  it('limits order-list actions to permitted targets and the active result set', () => {
    const page = read('src/app/(dashboard)/orders/page.tsx');
    const bulk = read('src/features/orders/ui/components//order-bulk-bar.tsx');

    expect(page).toContain('rowTargets(row).filter((target) => user.isSuperAdmin || can(user, permissionForTransition(target.status)))');
    expect(bulk).toContain('commonTargets.filter((status) => allowedTargets.includes(status))');
    expect(bulk).toContain('.filter((status) => allowedTargets.includes(status))');
    // Status-wide sweeps are scoped by permission + the server-side
    // status-wide counts, never by the visible page or active filters.
    expect(page).toContain('const canSendAllToCourier =');
    expect(page).toContain('wideCounts.confirmedBookable > 0');
    expect(page).toContain('<SendAllToCourier count={wideCounts.confirmedBookable} />');
    expect(page).not.toContain('canSendAllVisibleConfirmed');
    // Each sweep shows ONLY under exactly its single-status filter — no
    // filter, several statuses, or any other status hides all three.
    expect(page).toContain("isSoleStatusFilter('PENDING')");
    expect(page).toContain("isSoleStatusFilter('PACKAGED')");
    expect(page).toContain("isSoleStatusFilter('CONFIRMED')");
    expect(page).not.toContain('statusFilterRelevant');
    // "Mark all as dispatched" counts Packaged orders only.
    expect(page).toContain('<MarkAllDispatched count={wideCounts.packaged} />');
  });

  it('preserves order outcome data, exchange navigation, and the compact payment presentation', () => {
    const cardData = read('src/features/orders/ui/view-models/order-list-card-data.ts');
    const mobileUi = read('src/features/orders/ui/components//order-list-card-mobile-ui.tsx');
    const desktopUi = read('src/features/orders/ui/components//order-list-card-desktop-ui.tsx');
    const list = read('src/features/orders/ui/components//order-list-card.tsx');
    const expanded = read('src/features/orders/ui/components//order-expanded-row.tsx');
    const cardUi = `${mobileUi}\\n${desktopUi}`;

    expect(cardData).toContain('quantityOutcomeSummary(row)');
    expect(cardData).toContain('row.originalOrderId');
    expect(cardUi).toContain('href={data.originalOrderHref}');
    expect(cardUi).toContain('<UserRound');
    expect(cardUi).toContain('<Phone');
    expect(cardUi).toContain('COD');
    expect(cardData).toContain('row.collectable?.amount');
    expect(cardData).toContain('row.collections');
    expect(cardData).not.toContain('row.settlementStatus');
    expect(cardUi).not.toContain('data.quantityOutcomes');
    // A tracking code is only used when no consignment id exists.
    expect(mobileUi).toContain('data.consignmentId ?? data.trackingCode');
    expect(cardUi).not.toContain('Tracking');
    expect(cardUi).not.toContain('Courier status');
    expect(list).toContain('Operational quantity counts formerly shown in the order table');
    expect(list).toContain("if (row.status === 'DISPATCHED')");
    expect(list).toContain('<UserRound');
    expect(list).toContain('<Phone');
    expect(list).not.toContain('row.settlementStatus');
    expect(list).not.toContain('row.collectedAmount');
    expect(expanded).not.toContain('order.refunds');
  });

  it('wraps full cell values in mobile data cards instead of ellipsizing them', () => {
    const shell = read('src/components/shared/data-table-shell.tsx');
    const styles = read('src/app/globals.css');
    expect(shell).toContain('mobile-data-card');
    expect(styles).toContain('.mobile-data-card .truncate');
    expect(styles).toContain('overflow-wrap: anywhere');
    expect(styles).toContain('.mobile-data-card .line-clamp-2');
    expect(styles).toContain('text-overflow: clip');
  });

  it('wraps full return receipt notes instead of truncating the quantity history', () => {
    const returns = read('src/features/returns/ui/components//return-delivery-history.tsx');
    expect(returns).toContain('break-words text-muted-foreground');
    expect(returns).not.toContain('truncate');
  });

  it('keeps the identity column on generic mobile cards when selection is first', () => {
    // Generic data tables can still begin with bulk-select; that checkbox must
    // never replace the record identity in their mobile card header.
    const shell = read('src/components/shared/data-table-shell.tsx');
    expect(shell).toContain("column.key !== 'select'");
    expect(shell).toContain("column.key !== 'select');");
  });

  it('pins the first visible identity column on a tablet even when a table begins with bulk select', () => {
    const shell = read('src/components/shared/data-table-shell.tsx');
    expect(shell).toContain('const visibleColumns = compact ? columns.filter');
    expect(shell).toContain('const pinnedColumnIndex = visibleColumns.findIndex');
    expect(shell).toContain('index === pinnedColumnIndex &&');
    expect(shell).toContain("? 'md:left-20'");
    expect(shell).toContain("const selectionOffset = hasExpander ? 'md:left-10' : 'md:left-0'");
    expect(read('src/components/shared/expandable-row-pair.tsx')).toContain('sticky left-0 z-20');
  });

  it('renders the inventory and variant tables as cards on small screens', () => {
    // Both product lists build on the shared card rows at every width, so
    // phones never meet a bucket table — Stock uses its own list, Inventory
    // uses the inventory list, and both share the row primitives.
    expect(read('src/features/stock/ui/components/stock-product-list.tsx')).toContain('ProductRowCard');
    expect(read('src/features/inventory/ui/components/inventory-product-list.tsx')).toContain('ProductRowCard');
    expect(read('src/app/(dashboard)/inventory/page.tsx')).toContain('InventoryProductList');
    expect(read('src/features/catalogue/ui/components//variant-matrix.tsx')).toContain('md:hidden');
  });

  it('gives the order line tables a mobile editor rather than a sideways scroll', () => {
    expect(read('src/features/orders/ui/components//order-line-table.tsx')).toContain('md:hidden');
    // Order detail renders line items as responsive cards (no horizontal-scroll split table).
    expect(readOrderDetailPage()).toContain('Unit price');
    expect(readOrderDetailPage()).toContain('grid-cols-3');
  });

  it('keeps mobile row navigation separate from return-cell links', () => {
    expect(read('src/app/(dashboard)/returns/page.tsx')).toContain('interactive: true');
    expect(read('src/components/shared/data-table-shell.tsx')).toContain('columns.some((column) => column.interactive || column.key === \'select\')');
  });

  it('keeps mobile bulk selection and desktop-hidden data reachable on cards', () => {
    const shell = read('src/components/shared/data-table-shell.tsx');
    expect(shell).toContain('MobileSelectionControl');
    expect(shell).toContain('hiddenColumns.map');
    expect(shell).toContain('column.mobileLabel ?? column.header');
    expect(shell).toContain('More details');
    expect(shell).toContain('flex size-11 shrink-0');
  });

  it('uses compact controls with deliberate large targets only where intended', () => {
    const button = read('src/components/ui/button.tsx');
    const input = read('src/components/ui/input.tsx');
    const select = read('src/components/ui/select.tsx');
    const globals = read('src/app/globals.css');
    // No blanket 44px inflation: each size variant owns its height at every
    // width (sm 32px, default/icon 36px, lg 40px; inputs/selects 40px).
    expect(button).not.toContain('min-h-11');
    expect(button).not.toContain('min-w-11');
    expect(button).toContain('data-size={size ??');
    expect(button).toContain('"icon-sm": "size-8 min-h-8"');
    expect(input).not.toContain('min-h-11');
    expect(input).toContain('flex h-10 w-full');
    expect(select).not.toContain('min-h-11');
    expect(globals).not.toContain('button:not([data-compact]):not([data-mobile-compact])');
    expect(globals).not.toContain('min-height: 2.75rem');
    // Only explicitly marked primary links keep a 44px touch minimum.
    expect(globals).toContain('a[data-touch-target="true"]');

    for (const file of [
      'src/features/returns/ui/components//exchange-dialogs.tsx',
      'src/features/catalogue/ui/components//variant-matrix.tsx',
    ]) {
      expect(read(file), file).toContain('size-11 shrink-0 cursor-pointer');
    }
    expect(read('src/features/catalogue/ui/components//product-form.tsx')).toContain('size-11 shrink-0 cursor-pointer');
  });

  it('routes browser idempotency keys through the compatibility helper', () => {
    const clientFiles = files.filter((file) => file.endsWith('.tsx'));
    const offenders = clientFiles.filter((file) => {
      const source = read(file);
      return /^['"]use client['"];?/m.test(source) && /\bcrypto\.randomUUID\s*\(/.test(source);
    });
    expect(offenders).toEqual([]);
    expect(read('src/lib/utils.ts')).toContain('getRandomValues');
    expect(read('src/lib/utils.ts')).toContain('fallbackIdempotencySequence');
  });

  it('keeps every bottom-sheet default height inside the supported range', () => {
    /*
     * A `mobileDefaultHeight` outside 0.4–0.8 once threw a RangeError during
     * render, and because the mobile sheet mounts even while its dialog is
     * closed, that blanked whole pages on phones (the Orders list with the
     * Ready-to-dispatch filter crashed entirely). The sheet now clamps bad
     * values instead of throwing, and this rule keeps every call site honest.
     */
    const offenders: string[] = [];
    for (const file of files.filter((entry) => entry.endsWith('.tsx'))) {
      read(file)
        .split('\n')
        .forEach((line, index) => {
          for (const match of line.matchAll(/mobileDefaultHeight=\{([0-9]*\.[0-9]+|[0-9]+)\}/g)) {
            const value = Number(match[1]);
            if (value < 0.4 || value > 0.8) offenders.push(`${file}:${index + 1} ${match[0]}`);
          }
        });
    }
    expect(offenders).toEqual([]);
    // The sheet itself must clamp rather than throw on a bad value.
    const sheet = read('src/components/shared/draggable-bottom-sheet.tsx');
    expect(sheet).not.toContain('throw new RangeError');
    expect(sheet).toContain('resolveDefaultHeight');
  });

  it('sizes filter inputs fluidly on a phone', () => {
    /*
     * Every list page had hand-picked pixel widths; 240px is wider than a phone
     * can give. The helper is the single place that decision lives now.
     */
    const filters = read('src/components/shared/filters-bar.tsx');
    expect(filters).toContain('w-full min-w-0 sm:w-[240px]');
    for (const page of [
      'src/app/(dashboard)/customers/page.tsx',
      'src/app/(dashboard)/orders/page.tsx',
      'src/app/(dashboard)/inventory/page.tsx',
      'src/app/(dashboard)/products/page.tsx',
    ]) {
      expect(read(page), page).not.toMatch(/filterInputClass\(\)\} w-\[\d+px\]/);
    }
  });
});
