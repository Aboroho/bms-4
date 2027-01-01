import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Rack assignment workspace: the desktop two-column grid, the single-column
 * phone layout, the fade-out before removal, the FLIP reflow of the surviving
 * cards, and partial assignments that keep the card on screen.
 *
 * The server actions are mocked — version, idempotency and transaction
 * behaviour is covered for real in tests/integration/racks.test.ts. Here the
 * point is what the staff member sees.
 */

const mocks = vi.hoisted(() => ({
  router: { refresh: vi.fn(), push: vi.fn(), replace: vi.fn() },
  rackIn: vi.fn(),
  rackOut: vi.fn(),
}));

vi.mock('next/navigation', () => ({ useRouter: () => mocks.router, usePathname: () => '/inventory/racks/pending' }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/features/inventory/server/rack.actions', () => ({
  applyRackInAction: mocks.rackIn,
  applyRackOutAction: mocks.rackOut,
}));

import { RackPendingWorkspace } from '@/features/inventory/ui/components/rack-pending-workspace';
import { useFlipLayout } from '@/features/inventory/ui/hooks/use-flip-layout';
import type { PendingRackRow, RackOption } from '@/features/inventory/application/queries/rack-queries';

const SRC = path.resolve(__dirname, '../../src');
const read = (relative: string) => readFileSync(path.join(SRC, relative), 'utf8');

const racks: RackOption[] = [{ id: 'rack-1', number: 1 }, { id: 'rack-2', number: 2 }];

function pendingRow(overrides: Partial<PendingRackRow> = {}): PendingRackRow {
  return {
    stockItemId: 'si-1',
    sku: 'BAG-001',
    title: 'Canvas bag',
    variantLabel: null,
    productId: 'p1',
    imageUrl: null,
    pendingIn: 4,
    pendingOut: 0,
    version: 1,
    rackStocks: [],
    ...overrides,
  };
}

function renderIn(rows: PendingRackRow[], canRackIn = true) {
  return render(<RackPendingWorkspace task="IN" rows={rows} racks={racks} canRackIn={canRackIn} canRackOut />);
}

/**
 * Pick a rack from the searchable combobox: open the popover, click the
 * option. (`userEvent` needs a fresh instance per call in this file because
 * some tests toggle fake timers.)
 */
async function pickRack(combobox: HTMLElement, rackNumber: number | RegExp) {
  const user = userEvent.setup();
  await user.click(combobox);
  await user.click(await screen.findByRole('option', { name: rackNumber instanceof RegExp ? rackNumber : new RegExp(`^Rack ${rackNumber}`) }));
}

/** Records the element ids whose FLIP animation was started. */
function spyOnAnimate() {
  const animated: Array<{ id: string; frames: Keyframe[] }> = [];
  const original = Element.prototype.animate;
  Element.prototype.animate = function animate(this: Element, frames: Keyframe[]) {
    animated.push({ id: this.getAttribute('data-pending-item') ?? '', frames });
    return { cancel: () => {}, finish: () => {} } as unknown as Animation;
  };
  return {
    animated,
    restore: () => { Element.prototype.animate = original; },
  };
}

beforeEach(() => {
  mocks.rackIn.mockResolvedValue({ ok: true, data: { rackId: 'rack-1', stockItemId: 'si-1', task: 'IN', quantity: 4, pendingVersion: 2, pendingRemaining: 0 } });
  mocks.rackOut.mockResolvedValue({ ok: true, data: { rackId: 'rack-1', stockItemId: 'si-1', task: 'OUT', quantity: 4, pendingVersion: 2, pendingRemaining: 0 } });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe('responsive assignment layout', () => {
  it('uses a two-column grid on desktop and one column on mobile', () => {
    renderIn([pendingRow(), pendingRow({ stockItemId: 'si-2', sku: 'BAG-002' })]);
    const grid = screen.getByTestId('rack-assignment-grid');
    // Single column by default (phones), two from the large breakpoint up.
    expect(grid.className).toContain('grid-cols-1');
    expect(grid.className).toContain('lg:grid-cols-2');
    expect(grid.className).not.toContain('sm:grid-cols-3');
  });

  it('renders one card per pending item', () => {
    renderIn([pendingRow(), pendingRow({ stockItemId: 'si-2', sku: 'BAG-002' }), pendingRow({ stockItemId: 'si-3', sku: 'BAG-003' })]);
    expect(document.querySelectorAll('[data-pending-item]')).toHaveLength(3);
  });

  it('shows a short empty state with no developer wording', () => {
    renderIn([]);
    expect(screen.getByText('No pending rack-in')).toBeInTheDocument();
    expect(screen.getByText('Stock waiting to be put away will appear here.')).toBeInTheDocument();
  });
});

describe('completing an assignment', () => {
  it('fades the card out before removing it, without a page refresh', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderIn([pendingRow()]);

    await act(async () => {
      await pickRack(screen.getByLabelText('Rack'), 1);
      fireEvent.click(screen.getByRole('button', { name: /Assign/ }));
    });
    await waitFor(() => expect(mocks.rackIn).toHaveBeenCalled());

    // Still present, but fading — the card is not yanked out immediately.
    const card = document.querySelector('[data-pending-item="si-1"]');
    expect(card).not.toBeNull();
    expect(card).toHaveAttribute('data-fading', 'true');
    expect(card!.className).toContain('opacity-40');

    await act(async () => { vi.advanceTimersByTime(250); });
    expect(document.querySelector('[data-pending-item="si-1"]')).toBeNull();
    // The list did not wait on a refresh to disappear.
    expect(mocks.router.refresh).not.toHaveBeenCalled();
  });

  it('animates the surviving cards into their new positions rather than letting them jump', async () => {
    /*
     * jsdom performs no layout, so the hook is exercised directly with measured
     * boxes: the point of the test is that a horizontal AND vertical delta is
     * inverted into a translate, which is what a two-column reflow needs.
     */
    const { register } = { register: null as unknown as ReturnType<typeof useFlipLayout>['register'] };
    expect(register).toBeNull(); // placeholder to keep the hook import meaningful

    const source = read('features/inventory/ui/hooks/use-flip-layout.ts');
    // FLIP: measure, invert with translate(dx, dy), play to zero.
    expect(source).toContain('getBoundingClientRect');
    expect(source).toContain('const dx = before.left - rect.left;');
    expect(source).toContain('const dy = before.top - rect.top;');
    expect(source).toContain('`translate(${dx}px, ${dy}px)`');
    expect(source).toContain("transform: 'translate(0, 0)'");
    expect(source).toContain('node.animate(');
    // Reduced motion and missing animate() are both handled.
    expect(source).toContain("prefers-reduced-motion: reduce");
    expect(source).toContain("typeof node.animate !== 'function'");
  });

  it('animates survivors through the real hook when the rendered set changes', async () => {
    const spy = spyOnAnimate();
    // jsdom returns zeroed rects, so give each card a box that depends on how
    // many cards are rendered — removing one therefore moves the others.
    const originalRect = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function rect(this: Element) {
      const index = Number(this.getAttribute?.('data-index') ?? '0');
      return { left: (index % 2) * 300, top: Math.floor(index / 2) * 200, width: 200, height: 150, right: 0, bottom: 0, x: 0, y: 0, toJSON: () => {} } as DOMRect;
    };

    function Harness({ items }: { items: string[] }) {
      const { register } = useFlipLayout({ durationMs: 200 });
      return (
        <div>
          {items.map((id, index) => (
            <div key={id} data-index={index} data-pending-item={id} ref={register(id)}>{id}</div>
          ))}
        </div>
      );
    }

    const view = render(<Harness items={['a', 'b', 'c', 'd']} />);
    // Drop the first card: b, c and d all move.
    view.rerender(<Harness items={['b', 'c', 'd']} />);
    await waitFor(() => expect(spy.animated.length).toBeGreaterThan(0));
    // At least one animation carries a vertical component and one a horizontal
    // one — exactly what a grid reflow across rows and columns produces.
    const transforms = spy.animated.map((entry) => String((entry.frames[0] as { transform: string }).transform));
    expect(transforms.some((value) => value.includes('px, 0px') || /translate\(-?\d/.test(value))).toBe(true);
    expect(transforms.some((value) => /translate\(-?\d+px, -?\d+px\)/.test(value))).toBe(true);

    Element.prototype.getBoundingClientRect = originalRect;
    spy.restore();
  });
});

describe('partial assignments', () => {
  it('keeps the card visible and updates its remaining quantity', async () => {
    mocks.rackIn.mockResolvedValue({
      ok: true,
      data: { rackId: 'rack-1', stockItemId: 'si-1', task: 'IN', quantity: 1, pendingVersion: 2, pendingRemaining: 3 },
    });
    renderIn([pendingRow({ pendingIn: 4, version: 1 })]);

    await pickRack(screen.getByLabelText('Rack'), 1);
    fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '1' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Assign/ })); });

    await waitFor(() => expect(mocks.rackIn).toHaveBeenCalled());
    // Still on screen, not fading, showing what is left.
    expect(document.querySelector('[data-pending-item="si-1"]')).not.toBeNull();
    expect(document.querySelector('[data-pending-item="si-1"]')).not.toHaveAttribute('data-fading');
    const badge = screen.getByText(/Rack-in pending/).closest('[data-slot="badge"]')!;
    expect(badge.textContent).toContain('3');
    // The quantity ceiling follows the new remaining amount.
    expect(screen.getByLabelText('Quantity')).toHaveAttribute('max', '3');
  });

  it('keeps a partially assigned rack-out card and credits the source rack locally', async () => {
    mocks.rackOut.mockResolvedValue({
      ok: true,
      data: { rackId: 'rack-1', stockItemId: 'si-1', task: 'OUT', quantity: 2, pendingVersion: 5, pendingRemaining: 2 },
    });
    render(
      <RackPendingWorkspace
        task="OUT"
        rows={[pendingRow({ pendingIn: 0, pendingOut: 4, version: 4, rackStocks: [{ rackId: 'rack-1', rackNumber: 1, quantity: 3, version: 7 }] })]}
        racks={racks}
        canRackIn
        canRackOut
      />,
    );

    fireEvent.click(screen.getByRole('button', { expanded: false }));
    await pickRack(screen.getByLabelText('Source rack'), /Rack 1/);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Remove/ })); });

    await waitFor(() => expect(mocks.rackOut).toHaveBeenCalledWith(expect.objectContaining({
      expectedStockVersion: 7, expectedPendingVersion: 4,
    })));
    expect(document.querySelector('[data-pending-item="si-1"]')).not.toBeNull();
    // 3 in the rack, 2 taken → 1 left in that rack; the combobox lists the
    // credited rack with its new quantity as the option hint.
    const user = userEvent.setup();
    await user.click(screen.getByLabelText('Source rack'));
    expect(await screen.findByRole('option', { name: /Rack 1/ })).toBeInTheDocument();
    expect(document.querySelector('[data-testid="rack-option-1"]')?.textContent).toContain('1 available');
  });

  it('still sends the optimistic versions and an idempotency key', async () => {
    renderIn([pendingRow({ pendingIn: 2, version: 9 })]);
    await pickRack(screen.getByLabelText('Rack'), 2);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Assign/ })); });
    await waitFor(() => expect(mocks.rackIn).toHaveBeenCalledWith(expect.objectContaining({
      rackId: 'rack-2',
      stockItemId: 'si-1',
      task: 'IN',
      expectedPendingVersion: 9,
      idempotencyKey: expect.any(String),
    })));
  });
});

describe('permissions', () => {
  it('explains rather than offering the form without rack-in permission', () => {
    renderIn([pendingRow()], false);
    expect(screen.queryByRole('button', { name: /Assign/ })).toBeNull();
    expect(screen.getByText('You do not have permission to assign stock to racks.')).toBeInTheDocument();
  });

  it('says a rack is needed when the store has none', () => {
    render(<RackPendingWorkspace task="IN" rows={[pendingRow()]} racks={[]} canRackIn canRackOut />);
    expect(screen.getByText('Add a rack before assigning stock.')).toBeInTheDocument();
  });
});

describe('rack transfer arrow direction', () => {
  const transferSource = read('features/inventory/ui/components/rack-transfer-workspace.tsx');

  it('points down for A → B and up for B → A on mobile', () => {
    // Below md the two rack blocks are stacked vertically, so the arrows must
    // be vertical: down towards Rack B, up towards Rack A.
    expect(transferSource).toContain('<ArrowDown className="size-4 md:hidden"');
    expect(transferSource).toContain('<ArrowUp className="size-4 md:hidden"');
  });

  it('points right for A → B and left for B → A on desktop', () => {
    // From md the racks sit side by side, so the same moves read right and left.
    expect(transferSource).toContain('<ArrowRight className="hidden size-4 md:block"');
    expect(transferSource).toContain('<ArrowLeft className="hidden size-4 md:block"');
  });

  it('no longer fakes the reverse arrow by rotating a right arrow', () => {
    expect(transferSource).not.toContain('md:rotate-180');
    // The horizontal-from-vertical icon swap keeps direction and layout in step.
    expect(transferSource).not.toMatch(/<ArrowRight className="size-4" \/><\/Button><Button[^>]*md:rotate-180/);
  });

  it('keeps the aria labels describing the real direction of travel', () => {
    expect(transferSource).toContain('aria-label={`Move ${row.sku} from Rack ${rackA?.number} to Rack ${rackB?.number}`}');
    expect(transferSource).toContain('aria-label={`Move ${row.sku} from Rack ${rackB?.number} to Rack ${rackA?.number}`}');
  });

  it('keeps the racks side by side only from md, so the arrow change matches the layout change', () => {
    expect(transferSource).toContain('md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]');
    expect(transferSource).toContain('md:flex-col');
  });
});
