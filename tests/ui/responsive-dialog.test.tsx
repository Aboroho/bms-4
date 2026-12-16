import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
    expect(handle).toHaveClass('shrink-0', 'h-[max(1.75rem,calc(0.75rem+env(safe-area-inset-top)))]');
    expect(handle.querySelector('[data-mobile-snap-grip]')).toHaveClass('h-1', 'w-10');
    expect(handle).toHaveAttribute('aria-expanded', 'false');
    await userEvent.setup().click(handle);
    await userEvent.setup().keyboard('{ArrowUp}');
    expect(screen.getByRole('button', { name: 'Collapse drawer' })).toHaveAttribute('aria-expanded', 'true');
    await userEvent.setup().keyboard('{ArrowDown}');
    expect(screen.getByRole('button', { name: 'Expand drawer' })).toHaveAttribute('aria-expanded', 'false');

    await userEvent.setup().click(screen.getByRole('button', { name: 'Save changes' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it.each([
    [320, 568],
    [390, 844],
    [430, 932],
  ])('lets a slow handle drag follow the finger and settle at the nearest snap point at %ipx by %ipx', async (width, height) => {
    setViewport(width, height);
    render(
      <MobileSnapDrawer open onOpenChange={() => {}} title="Filter records" initialSnap="peek">
        <div className="min-h-[1000px]">Scrollable filters</div>
      </MobileSnapDrawer>,
    );

    const drawer = await screen.findByRole('dialog');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 550));
    });

    const user = userEvent.setup();
    const handle = screen.getByRole('button', { name: 'Expand drawer' });
    await user.pointer([
      { keys: '[TouchA>]', target: handle, coords: { x: 20, y: 240, pageX: 20, pageY: 240 } },
      { pointerName: 'TouchA', target: handle, coords: { x: 20, y: 200, pageX: 20, pageY: 200 } },
    ]);
    expect(drawer).toHaveClass('vaul-dragging');
    expect(drawer.style.transform).toContain('translate3d');

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 220));
    });
    await user.pointer([
      { keys: '[/TouchA]', target: handle, coords: { x: 20, y: 200, pageX: 20, pageY: 200 } },
    ]);

    expect(screen.getByRole('button', { name: 'Expand drawer' })).toHaveAttribute('aria-expanded', 'false');
    const transformY = Number(drawer.style.transform.split(',')[1]?.trim().replace('px', ''));
    expect(transformY).toBeCloseTo(height * (1 - 0.62), 0);
  });

  it.each([
    [320, 568],
    [390, 844],
    [430, 932],
  ])('uses fast handle swipes to expand or hide at %ipx by %ipx', async (width, height) => {
    setViewport(width, height);
    function DrawerHarness() {
      const [open, setOpen] = React.useState(true);
      return (
        <MobileSnapDrawer open={open} onOpenChange={setOpen} title="Filter records" initialSnap="peek">
          <div className="min-h-[1000px]">Scrollable filters</div>
        </MobileSnapDrawer>
      );
    }
    render(<DrawerHarness />);

    const drawer = await screen.findByRole('dialog');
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

    await swipeHandle(screen.getByRole('button', { name: 'Expand drawer' }), 240, 170);
    const expandedHandle = await screen.findByRole('button', { name: 'Collapse drawer' });
    expect(expandedHandle).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() => {
      const expandedY = Number(drawer.style.transform.split(',')[1]?.trim().replace('px', ''));
      expect(expandedY).toBeCloseTo(height * 0.05, 0);
    });

    // Vaul guards a just-expanded snap point briefly so a settling gesture cannot close it.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 550));
    });
    await swipeHandle(expandedHandle, 170, 240, 'TouchB');
    await waitFor(() => expect(drawer).toHaveAttribute('data-state', 'closed'));
  });

  it.each([
    [320, 568],
    [390, 844],
    [430, 932],
  ])('scrolls nested content first and hands boundary drags to the drawer at %ipx by %ipx', async (width, height) => {
    setViewport(width, height);
    function DrawerHarness() {
      const [open, setOpen] = React.useState(true);
      return (
        <MobileSnapDrawer open={open} onOpenChange={setOpen} title="Filter records" initialSnap="peek">
          <div data-testid="nested-scroll" className="h-32 overflow-y-auto">
            <div className="h-[800px]">Nested scroll content</div>
          </div>
        </MobileSnapDrawer>
      );
    }
    render(<DrawerHarness />);

    const drawer = await screen.findByRole('dialog');
    const scrollRegion = drawer.querySelector<HTMLElement>('[data-mobile-snap-scroll]');
    const nestedScroll = screen.getByTestId('nested-scroll');
    expect(scrollRegion).toHaveClass('mobile-snap-scroll', 'overflow-y-auto', 'overscroll-contain');
    expect(scrollRegion).toHaveAttribute('data-vaul-no-drag');

    let primaryScrollTop = 800;
    let nestedScrollTop = 200;
    Object.defineProperties(scrollRegion, {
      scrollHeight: { configurable: true, value: 1200 },
      clientHeight: { configurable: true, value: 400 },
      scrollTop: { configurable: true, get: () => primaryScrollTop, set: (value: number) => { primaryScrollTop = value; } },
    });
    Object.defineProperties(nestedScroll, {
      scrollHeight: { configurable: true, value: 500 },
      clientHeight: { configurable: true, value: 100 },
      scrollTop: { configurable: true, get: () => nestedScrollTop, set: (value: number) => { nestedScrollTop = value; } },
    });

    const swipe = (target: HTMLElement, fromY: number, toY: number, pointerId: number) => {
      fireEvent.pointerDown(target, { pointerId, pointerType: 'touch', pageY: fromY, clientY: fromY });
      fireEvent.pointerMove(target, { pointerId, pointerType: 'touch', pageY: toY, clientY: toY });
      fireEvent.pointerUp(target, { pointerId, pointerType: 'touch', pageY: toY, clientY: toY });
    };

    // The inner region can still scroll, so its upward gesture must not resize the sheet.
    swipe(nestedScroll, 220, 160, 1);
    expect(screen.getByRole('button', { name: 'Expand drawer' })).toHaveAttribute('aria-expanded', 'false');

    // Once both nested and outer scroll regions reach their lower boundary, an upward drag expands.
    nestedScrollTop = 400;
    swipe(nestedScroll, 220, 160, 2);
    await screen.findByRole('button', { name: 'Collapse drawer' });

    // A slow downward boundary drag collapses to the peek point rather than dismissing.
    primaryScrollTop = 0;
    nestedScrollTop = 0;
    fireEvent.pointerDown(nestedScroll, { pointerId: 3, pointerType: 'touch', pageY: 200, clientY: 200 });
    fireEvent.pointerMove(nestedScroll, { pointerId: 3, pointerType: 'touch', pageY: 260, clientY: 260 });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 160));
    });
    fireEvent.pointerUp(nestedScroll, { pointerId: 3, pointerType: 'touch', pageY: 260, clientY: 260 });
    await screen.findByRole('button', { name: 'Expand drawer' });

    // A fast downward boundary swipe dismisses from the peek point.
    swipe(nestedScroll, 200, 260, 4);
    await waitFor(() => expect(drawer).toHaveAttribute('data-state', 'closed'));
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
      let fieldTop = 600;
      vi.spyOn(input, 'getBoundingClientRect').mockImplementation(() => ({
        top: fieldTop,
        bottom: fieldTop + 40,
        left: 0,
        right: 240,
        width: 240,
        height: 40,
        x: 0,
        y: fieldTop,
        toJSON: () => ({}),
      }));
      const scrollRegion = input.closest<HTMLElement>('[data-mobile-snap-scroll]');
      if (scrollRegion) {
        vi.spyOn(scrollRegion, 'getBoundingClientRect').mockImplementation(() => ({
          top: visualViewport.offsetTop,
          bottom: visualViewport.offsetTop + visualViewport.height,
          left: 0,
          right: 390,
          width: 390,
          height: visualViewport.height,
          x: 0,
          y: visualViewport.offsetTop,
          toJSON: () => ({}),
        }));
      }
      const scrollIntoView = vi.spyOn(input, 'scrollIntoView').mockImplementation(() => {
        fieldTop = 200;
      });

      await user.click(input);
      await waitFor(() => expect(screen.getByRole('button', { name: 'Collapse drawer' })).toHaveAttribute('aria-expanded', 'true'));
      await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));

      // Several keyboard-animation resize events settle without repeatedly scrolling the field.
      visualViewport.height = 250;
      await act(async () => {
        visualViewport.dispatchEvent(new Event('resize'));
        visualViewport.dispatchEvent(new Event('resize'));
        await new Promise((resolve) => setTimeout(resolve, 180));
      });
      expect(scrollIntoView).toHaveBeenCalledTimes(1);

      // When the keyboard closes, the drawer returns to the snap point it had before focus.
      visualViewport.height = 844;
      await act(async () => {
        visualViewport.dispatchEvent(new Event('resize'));
        await new Promise((resolve) => setTimeout(resolve, 180));
      });
      expect(screen.getByRole('button', { name: 'Expand drawer' })).toHaveAttribute('aria-expanded', 'false');
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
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
