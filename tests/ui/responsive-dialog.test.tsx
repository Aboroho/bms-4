import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { DraggableBottomSheet } from '@/components/shared/draggable-bottom-sheet';
import { Button } from '@/components/ui/button';

const MOBILE_QUERY = '(max-width: 767px)';
const PARTIAL_HEIGHT_RATIO = 0.62;
const MINIMUM_HEIGHT_RATIO = 0.4;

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

function sheetHeight(sheet: HTMLElement) {
  return Number.parseFloat(sheet.style.height);
}

function pointerDown(target: HTMLElement, pointerId: number, y: number) {
  fireEvent.pointerDown(target, {
    pointerId,
    pointerType: 'touch',
    button: 0,
    pageX: 20,
    clientX: 20,
    pageY: y,
    clientY: y,
  });
}

function pointerMove(target: HTMLElement, pointerId: number, y: number) {
  fireEvent.pointerMove(target, {
    pointerId,
    pointerType: 'touch',
    pageX: 20,
    clientX: 20,
    pageY: y,
    clientY: y,
  });
}

function pointerUp(target: HTMLElement, pointerId: number, y: number) {
  fireEvent.pointerUp(target, {
    pointerId,
    pointerType: 'touch',
    pageX: 20,
    clientX: 20,
    pageY: y,
    clientY: y,
  });
}

function dispatchTouch(target: HTMLElement, type: 'touchstart' | 'touchmove' | 'touchend', y: number, identifier = 1) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const touch = { identifier, pageX: 20, clientX: 20, pageY: y, clientY: y };
  Object.defineProperty(event, 'changedTouches', { value: [touch] });
  Object.defineProperty(event, 'touches', { value: type === 'touchend' ? [] : [touch] });
  target.dispatchEvent(event);
  return event;
}

async function pauseForGesture(milliseconds = 180) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, milliseconds));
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
  ])('uses the shared Draggable Bottom Sheet at %ipx by %ipx', async (width, height) => {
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

    const sheet = await screen.findByRole('dialog');
    await waitFor(() => expect(sheetHeight(sheet)).toBeCloseTo(height * PARTIAL_HEIGHT_RATIO, 0));
    expect(sheet).toHaveAttribute('data-draggable-bottom-sheet');
    expect(sheet).toHaveAttribute('data-vaul-snap-points', 'false');
    expect(sheet).toHaveClass('overflow-hidden', 'rounded-t-3xl');
    expect(screen.getByRole('heading', { name: 'Edit customer' })).toBeInTheDocument();
    expect(screen.getByLabelText('Customer note')).toHaveValue('Call before delivery');

    const scroll = sheet.querySelector('[data-draggable-bottom-sheet-scroll]');
    expect(scroll).toHaveClass('draggable-bottom-sheet-scroll', 'min-h-0', 'flex-1', 'overflow-y-auto');
    expect(scroll).toHaveClass('pb-[max(1.25rem,env(safe-area-inset-bottom))]');
    expect(scroll?.querySelector('.border-t')).toContainElement(screen.getByRole('button', { name: 'Save changes' }));

    const handle = screen.getByRole('button', { name: 'Expand bottom sheet' });
    expect(handle).toHaveClass('shrink-0', 'border-0', 'bg-transparent');
    expect(handle.querySelector('span')).toHaveClass('h-1', 'w-10', 'rounded-full');
    expect(handle).toHaveAttribute('aria-expanded', 'false');

    const user = userEvent.setup();
    await user.click(handle);
    await waitFor(() => expect(sheetHeight(sheet)).toBeCloseTo(height, 0));
    expect(screen.getByRole('button', { name: 'Collapse bottom sheet' })).toHaveAttribute('aria-expanded', 'true');
    await user.keyboard('{ArrowDown}');
    await waitFor(() => expect(sheetHeight(sheet)).toBeCloseTo(height * MINIMUM_HEIGHT_RATIO, 0));
    expect(screen.getByRole('button', { name: 'Expand bottom sheet' })).toHaveAttribute('aria-expanded', 'false');

    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it.each([
    [320, 568],
    [390, 844],
    [430, 932],
  ])('keeps a slow handle release at its exact intermediate height at %ipx by %ipx', async (width, height) => {
    setViewport(width, height);
    render(
      <DraggableBottomSheet open onOpenChange={() => {}} title="Filter records">
        <div className="min-h-[1000px]">Scrollable filters</div>
      </DraggableBottomSheet>,
    );

    const sheet = await screen.findByRole('dialog');
    await waitFor(() => expect(sheetHeight(sheet)).toBeCloseTo(height * PARTIAL_HEIGHT_RATIO, 0));
    const handle = screen.getByRole('button', { name: 'Expand bottom sheet' });
    const startY = 260;
    const delta = Math.round(height * 0.08);

    pointerDown(handle, 1, startY);
    pointerMove(handle, 1, startY - delta);
    expect(sheetHeight(sheet)).toBeCloseTo(height * PARTIAL_HEIGHT_RATIO + delta, 0);
    await pauseForGesture(220);
    pointerUp(handle, 1, startY - delta);

    await waitFor(() => expect(sheetHeight(sheet)).toBeCloseTo(height * PARTIAL_HEIGHT_RATIO + delta, 0));
    expect(sheetHeight(sheet)).toBeGreaterThan(height * MINIMUM_HEIGHT_RATIO);
    expect(sheetHeight(sheet)).toBeLessThan(height * 0.85);
    expect(screen.getByRole('button', { name: 'Expand bottom sheet' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('uses non-passive touch handling to resize directly from the handle', async () => {
    setViewport(390, 844);
    render(
      <DraggableBottomSheet open onOpenChange={() => {}} title="Touch surface">
        <div data-testid="touch-scroll" className="h-32 overflow-y-auto">
          <div className="h-[600px]">Touch content</div>
        </div>
      </DraggableBottomSheet>,
    );

    const sheet = await screen.findByRole('dialog');
    await waitFor(() => expect(sheetHeight(sheet)).toBeCloseTo(844 * PARTIAL_HEIGHT_RATIO, 0));
    const handle = screen.getByRole('button', { name: 'Expand bottom sheet' });
    dispatchTouch(handle, 'touchstart', 260);
    const move = dispatchTouch(handle, 'touchmove', 200);
    expect(move.defaultPrevented).toBe(true);
    await pauseForGesture(220);
    dispatchTouch(handle, 'touchend', 200);

    expect(sheetHeight(sheet)).toBeCloseTo(844 * PARTIAL_HEIGHT_RATIO + 60, 0);
  });

  it('smoothly settles a slow release above 85 percent at full height', async () => {
    setViewport(390, 844);
    render(
      <DraggableBottomSheet open onOpenChange={() => {}} title="Filter records">
        <div className="min-h-[1000px]">Scrollable filters</div>
      </DraggableBottomSheet>,
    );

    const sheet = await screen.findByRole('dialog');
    await waitFor(() => expect(sheetHeight(sheet)).toBeCloseTo(844 * PARTIAL_HEIGHT_RATIO, 0));
    const handle = screen.getByRole('button', { name: 'Expand bottom sheet' });
    pointerDown(handle, 2, 260);
    pointerMove(handle, 2, 260 - Math.round(844 * 0.25));
    await pauseForGesture(220);
    pointerUp(handle, 2, 260 - Math.round(844 * 0.25));

    await waitFor(() => expect(sheetHeight(sheet)).toBeCloseTo(844, 0));
    expect(screen.getByRole('button', { name: 'Collapse bottom sheet' })).toHaveAttribute('aria-expanded', 'true');
  });

  it.each([
    [320, 568],
    [390, 844],
    [430, 932],
  ])('expands on a fast upward swipe and dismisses on a fast downward swipe at %ipx by %ipx', async (width, height) => {
    setViewport(width, height);
    function SheetHarness() {
      const [open, setOpen] = React.useState(true);
      return (
        <DraggableBottomSheet open={open} onOpenChange={setOpen} title="Filter records">
          <div className="min-h-[1000px]">Scrollable filters</div>
        </DraggableBottomSheet>
      );
    }
    render(<SheetHarness />);

    const sheet = await screen.findByRole('dialog');
    await waitFor(() => expect(sheetHeight(sheet)).toBeCloseTo(height * PARTIAL_HEIGHT_RATIO, 0));
    let handle = screen.getByRole('button', { name: 'Expand bottom sheet' });
    pointerDown(handle, 3, 260);
    pointerMove(handle, 3, 180);
    pointerUp(handle, 3, 180);
    await waitFor(() => expect(sheetHeight(sheet)).toBeCloseTo(height, 0));

    handle = screen.getByRole('button', { name: 'Collapse bottom sheet' });
    pointerDown(handle, 4, 180);
    pointerMove(handle, 4, 260);
    pointerUp(handle, 4, 260);
    await waitFor(() => expect(sheet).toHaveAttribute('data-state', 'closed'));
  });

  it('resists a slow pull below 40 percent, then dismisses without settling under the minimum', async () => {
    setViewport(390, 844);
    function SheetHarness() {
      const [open, setOpen] = React.useState(true);
      return (
        <DraggableBottomSheet open={open} onOpenChange={setOpen} title="Filter records">
          <div className="min-h-[1000px]">Scrollable filters</div>
        </DraggableBottomSheet>
      );
    }
    render(<SheetHarness />);

    const sheet = await screen.findByRole('dialog');
    await waitFor(() => expect(sheetHeight(sheet)).toBeCloseTo(844 * PARTIAL_HEIGHT_RATIO, 0));
    const handle = screen.getByRole('button', { name: 'Expand bottom sheet' });
    const startY = 260;
    const minimumDelta = 844 * (PARTIAL_HEIGHT_RATIO - MINIMUM_HEIGHT_RATIO) - 0.25;
    pointerDown(handle, 5, startY);
    pointerMove(handle, 5, startY + minimumDelta);
    await pauseForGesture(380);
    pointerUp(handle, 5, startY + minimumDelta);
    await waitFor(() => expect(sheetHeight(sheet)).toBeCloseTo(844 * MINIMUM_HEIGHT_RATIO, 0));
    expect(sheet).toHaveAttribute('data-state', 'open');

    const beyondMinimumY = 340;
    pointerDown(handle, 6, beyondMinimumY);
    pointerMove(handle, 6, beyondMinimumY + 30);
    expect(sheetHeight(sheet)).toBeCloseTo(844 * MINIMUM_HEIGHT_RATIO, 0);
    expect(Number.parseFloat(sheet.style.transform.match(/,\s*(-?[\d.]+)px/)?.[1] ?? '0')).toBeGreaterThan(0);
    await pauseForGesture(220);
    pointerUp(handle, 6, beyondMinimumY + 30);
    await waitFor(() => expect(sheet).toHaveAttribute('data-state', 'closed'));
  });

  it.each([
    [320, 568],
    [430, 932],
  ])('scrolls nested content before handing slow boundary drags to the sheet at %ipx by %ipx', async (width, height) => {
    setViewport(width, height);
    function SheetHarness() {
      const [open, setOpen] = React.useState(true);
      return (
        <DraggableBottomSheet open={open} onOpenChange={setOpen} title="Filter records">
          <div data-testid="nested-scroll" className="h-32 overflow-y-auto">
            <div className="h-[800px]">Nested scroll content</div>
          </div>
        </DraggableBottomSheet>
      );
    }
    render(<SheetHarness />);

    const sheet = await screen.findByRole('dialog');
    const primaryScroll = sheet.querySelector<HTMLElement>('[data-draggable-bottom-sheet-scroll]');
    const nestedScroll = screen.getByTestId('nested-scroll');
    expect(primaryScroll).toHaveClass('draggable-bottom-sheet-scroll', 'overflow-y-auto', 'overscroll-contain');

    let primaryScrollTop = 800;
    let nestedScrollTop = 200;
    Object.defineProperties(primaryScroll, {
      scrollHeight: { configurable: true, value: 1200 },
      clientHeight: { configurable: true, value: 400 },
      scrollTop: { configurable: true, get: () => primaryScrollTop, set: (value: number) => { primaryScrollTop = value; } },
    });
    Object.defineProperties(nestedScroll, {
      scrollHeight: { configurable: true, value: 500 },
      clientHeight: { configurable: true, value: 100 },
      scrollTop: { configurable: true, get: () => nestedScrollTop, set: (value: number) => { nestedScrollTop = value; } },
    });

    await waitFor(() => expect(sheetHeight(sheet)).toBeCloseTo(height * PARTIAL_HEIGHT_RATIO, 0));
    const startHeight = sheetHeight(sheet);
    pointerDown(nestedScroll, 6, 220);
    pointerMove(nestedScroll, 6, 160);
    pointerUp(nestedScroll, 6, 160);
    expect(sheetHeight(sheet)).toBeCloseTo(startHeight, 0);

    nestedScrollTop = 400;
    pointerDown(nestedScroll, 7, 220);
    pointerMove(nestedScroll, 7, 160);
    await pauseForGesture(220);
    pointerUp(nestedScroll, 7, 160);
    expect(sheetHeight(sheet)).toBeCloseTo(startHeight + 60, 0);

    // At the top boundary, a downward drag also resizes continuously rather than fighting scroll.
    primaryScrollTop = 0;
    nestedScrollTop = 0;
    pointerDown(nestedScroll, 8, 220);
    pointerMove(nestedScroll, 8, 260);
    await pauseForGesture(220);
    pointerUp(nestedScroll, 8, 260);
    expect(sheetHeight(sheet)).toBeCloseTo(startHeight + 20, 0);
  });

  it('hands a fast downward boundary swipe from nested content to dismissal', async () => {
    setViewport(390, 844);
    function SheetHarness() {
      const [open, setOpen] = React.useState(true);
      return (
        <DraggableBottomSheet open={open} onOpenChange={setOpen} title="Filter records">
          <div data-testid="nested-scroll" className="h-32 overflow-y-auto">
            <div className="h-[800px]">Nested scroll content</div>
          </div>
        </DraggableBottomSheet>
      );
    }
    render(<SheetHarness />);

    const sheet = await screen.findByRole('dialog');
    const primaryScroll = sheet.querySelector<HTMLElement>('[data-draggable-bottom-sheet-scroll]');
    const nestedScroll = screen.getByTestId('nested-scroll');
    Object.defineProperties(primaryScroll, {
      scrollHeight: { configurable: true, value: 1200 },
      clientHeight: { configurable: true, value: 400 },
      scrollTop: { configurable: true, value: 0, writable: true },
    });
    Object.defineProperties(nestedScroll, {
      scrollHeight: { configurable: true, value: 500 },
      clientHeight: { configurable: true, value: 100 },
      scrollTop: { configurable: true, value: 0, writable: true },
    });

    pointerDown(nestedScroll, 9, 220);
    pointerMove(nestedScroll, 9, 300);
    pointerUp(nestedScroll, 9, 300);
    await waitFor(() => expect(sheet).toHaveAttribute('data-state', 'closed'));
  });

  it('expands above the visible keyboard viewport, reveals the focused field once, and restores its exact prior height', async () => {
    setViewport(390, 844);
    const previousVisualViewport = Object.getOwnPropertyDescriptor(window, 'visualViewport');
    const visualViewport = Object.assign(new EventTarget(), { height: 844, offsetTop: 0 });
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: visualViewport });
    const user = userEvent.setup();

    try {
      render(
        <DraggableBottomSheet open onOpenChange={() => {}} title="Edit details">
          <div className="min-h-[1400px]">
            <input aria-label="Keyboard field" />
          </div>
        </DraggableBottomSheet>,
      );

      const sheet = await screen.findByRole('dialog');
      await waitFor(() => expect(sheetHeight(sheet)).toBeCloseTo(844 * PARTIAL_HEIGHT_RATIO, 0));
      const priorHeight = sheetHeight(sheet);
      const input = screen.getByRole('textbox', { name: 'Keyboard field' });
      let fieldTop = 800;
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
      const scrollRegion = input.closest<HTMLElement>('[data-draggable-bottom-sheet-scroll]');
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
        fieldTop = 240;
      });

      await user.click(input);
      visualViewport.height = 320;
      visualViewport.offsetTop = 24;
      await act(async () => {
        visualViewport.dispatchEvent(new Event('resize'));
        await new Promise((resolve) => setTimeout(resolve, 280));
      });
      expect(sheetHeight(sheet)).toBeCloseTo(320, 0);
      expect(sheet.style.top).toBe('24px');
      expect(sheet.style.bottom).toBe('auto');
      expect(screen.getByRole('button', { name: 'Collapse bottom sheet' })).toHaveAttribute('aria-expanded', 'true');
      expect(scrollIntoView).toHaveBeenCalledTimes(1);

      visualViewport.height = 250;
      await act(async () => {
        visualViewport.dispatchEvent(new Event('resize'));
        visualViewport.dispatchEvent(new Event('resize'));
        await new Promise((resolve) => setTimeout(resolve, 80));
      });
      expect(sheetHeight(sheet)).toBeCloseTo(250, 0);
      expect(scrollIntoView).toHaveBeenCalledTimes(1);

      visualViewport.height = 844;
      visualViewport.offsetTop = 0;
      await act(async () => {
        visualViewport.dispatchEvent(new Event('resize'));
        await new Promise((resolve) => setTimeout(resolve, 80));
      });
      await waitFor(() => expect(sheetHeight(sheet)).toBeCloseTo(priorHeight, 0));
      expect(sheet.style.top).toBe('auto');
      expect(sheet.style.bottom).toBe('0px');
      expect(scrollIntoView).toHaveBeenCalledTimes(1);

      input.blur();
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 180));
      });
      expect(sheetHeight(sheet)).toBeCloseTo(priorHeight, 0);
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
