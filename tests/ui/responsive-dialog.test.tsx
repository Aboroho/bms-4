import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { MobileSnapDrawer } from '@/components/shared/mobile-snap-drawer';
import { Button } from '@/components/ui/button';

const MOBILE_QUERY = '(max-width: 767px)';

function setViewport(width: number, height = 800) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (window as any).matchMedia = (query: string) => ({
    matches: query === MOBILE_QUERY && width <= 767,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  });
}

beforeEach(() => setViewport(390, 844));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('responsive dialog', () => {
  it.each([
    [320, 568],
    [390, 844],
    [430, 932],
  ])('uses the shared, scrollable snap drawer at %ipx by %ipx', async (width, height) => {
    const onOpenChange = vi.fn();
    setViewport(width, height);
    render(
      <ResponsiveDialog
        open
        onOpenChange={onOpenChange}
        title="Edit customer"
        description="Update the contact details for this order."
        footer={
          <>
            <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button onClick={() => onOpenChange(false)}>Save changes</Button>
          </>
        }
      >
        <label htmlFor="customer-note">Customer note</label>
        <textarea id="customer-note" defaultValue="Call before delivery" />
      </ResponsiveDialog>,
    );

    const drawer = await screen.findByRole('dialog');
    expect(drawer).toHaveClass('h-[100dvh]', 'max-h-[100dvh]', 'overflow-hidden', 'rounded-t-3xl');
    expect(drawer).toHaveAttribute('data-vaul-snap-points', 'true');
    expect(screen.getByRole('heading', { name: 'Edit customer' })).toBeInTheDocument();
    expect(screen.getByLabelText('Customer note')).toHaveValue('Call before delivery');

    const scroll = drawer.querySelector('[data-mobile-snap-scroll]');
    expect(scroll).toHaveClass('mobile-snap-scroll', 'min-h-0', 'flex-1', 'overflow-y-auto');
    expect(scroll).toHaveClass('pb-[max(1.25rem,env(safe-area-inset-bottom))]');
    expect(scroll?.querySelector('.border-t')).toContainElement(screen.getByRole('button', { name: 'Save changes' }));

    const handle = screen.getByRole('button', { name: 'Expand drawer' });
    expect(handle).toHaveAttribute('aria-expanded', 'false');
    await userEvent.setup().click(handle);
    await userEvent.setup().keyboard('{ArrowUp}');
    expect(screen.getByRole('button', { name: 'Collapse drawer' })).toHaveAttribute('aria-expanded', 'true');
    await userEvent.setup().keyboard('{ArrowDown}');
    expect(screen.getByRole('button', { name: 'Expand drawer' })).toHaveAttribute('aria-expanded', 'false');

    await userEvent.setup().click(screen.getByRole('button', { name: 'Save changes' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('expands with an upward handle swipe and closes with a downward handle swipe', async () => {
    setViewport(390, 844);
    function DrawerHarness() {
      const [open, setOpen] = React.useState(true);
      return (
        <MobileSnapDrawer open={open} onOpenChange={setOpen} title="Filter records" initialSnap="peek">
          <div className="min-h-[1000px]">Scrollable filters</div>
        </MobileSnapDrawer>
      );
    }
    render(<DrawerHarness />);

    await screen.findByRole('dialog');
    // Vaul deliberately suppresses gestures during its first 500ms opening animation.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 550));
    });
    const user = userEvent.setup();
    const swipeHandle = async (target: HTMLElement, fromY: number, toY: number, pointer = 'TouchA') => {
      await user.pointer([
        { keys: `[${pointer}>]`, target, coords: { x: 20, y: fromY, pageX: 20, pageY: fromY } },
        { target, coords: { x: 20, y: toY, pageX: 20, pageY: toY } },
        { keys: `[/${pointer}]`, target, coords: { x: 20, y: toY, pageX: 20, pageY: toY } },
      ]);
    };
    let handle = screen.getByRole('button', { name: 'Expand drawer' });
    await swipeHandle(handle, 240, 180);
    handle = screen.getByRole('button', { name: 'Collapse drawer' });
    expect(handle).toHaveAttribute('aria-expanded', 'true');

    await swipeHandle(handle, 180, 240, 'TouchB');
    await waitFor(() => expect(screen.getByRole('dialog')).toHaveAttribute('data-state', 'closed'));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 550));
    });
  });

  it('expands and scrolls a focused control into the visual keyboard viewport', async () => {
    setViewport(390, 844);
    const previousVisualViewport = Object.getOwnPropertyDescriptor(window, 'visualViewport');
    const visualViewport = Object.assign(new EventTarget(), { height: 320, offsetTop: 24 });
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: visualViewport });
    const user = userEvent.setup();

    try {
      render(
        <MobileSnapDrawer open onOpenChange={() => {}} title="Edit details" initialSnap="peek">
          <div className="min-h-[1400px]">
            <input aria-label="Keyboard field" />
          </div>
        </MobileSnapDrawer>,
      );

      await screen.findByRole('dialog');
      const input = screen.getByRole('textbox', { name: 'Keyboard field' });
      vi.spyOn(input, 'getBoundingClientRect').mockReturnValue({
        top: 600,
        bottom: 640,
        left: 0,
        right: 240,
        width: 240,
        height: 40,
        x: 0,
        y: 600,
        toJSON: () => ({}),
      });
      const scrollIntoView = vi.spyOn(input, 'scrollIntoView');

      await user.click(input);
      await waitFor(() => expect(screen.getByRole('button', { name: 'Collapse drawer' })).toHaveAttribute('aria-expanded', 'true'));
      await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
      const firstScrollCount = scrollIntoView.mock.calls.length;

      visualViewport.height = 250;
      await act(async () => {
        visualViewport.dispatchEvent(new Event('resize'));
        await new Promise((resolve) => setTimeout(resolve, 25));
      });
      await waitFor(() => expect(scrollIntoView.mock.calls.length).toBeGreaterThan(firstScrollCount));
    } finally {
      if (previousVisualViewport) Object.defineProperty(window, 'visualViewport', previousVisualViewport);
      else Reflect.deleteProperty(window, 'visualViewport');
    }
  });

  it('keeps a centered, bounded dialog presentation on desktop', async () => {
    setViewport(1280, 900);
    render(
      <ResponsiveDialog open onOpenChange={() => {}} title="Add supplier">
        <p>Supplier details</p>
      </ResponsiveDialog>,
    );

    const dialog = await screen.findByRole('dialog');
    expect(dialog.className).toContain('max-w-lg');
    expect(dialog.className).toContain('max-h-[calc(100dvh-3rem)]');
    expect(dialog.className).not.toContain('h-[100dvh]');
  });
});
