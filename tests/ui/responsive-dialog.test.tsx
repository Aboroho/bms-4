import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { DraggableBottomSheet } from '@/components/shared/draggable-bottom-sheet';
import { Button } from '@/components/ui/button';

const MOBILE_QUERY = '(max-width: 767px)';
const DEFAULT_HEIGHT = 0.62;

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

async function pauseForGesture(milliseconds = 180) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, milliseconds));
  });
}

function ControlledSheet({
  defaultHeight = DEFAULT_HEIGHT,
  onOpenChange = () => {},
  children = <div className="min-h-[1000px]">Scrollable sheet content</div>,
}: {
  defaultHeight?: number;
  onOpenChange?: (open: boolean) => void;
  children?: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(true);
  return (
    <DraggableBottomSheet
      open={open}
      onOpenChange={(nextOpen) => {
        onOpenChange(nextOpen);
        setOpen(nextOpen);
      }}
      title="Filter records"
      defaultHeight={defaultHeight}
    >
      {children}
    </DraggableBottomSheet>
  );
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
  ])('uses the configured Draggable Bottom Sheet height at %ipx by %ipx', async (width, height) => {
    const onOpenChange = vi.fn();
    const defaultHeight = 0.68;
    setViewport(width, height);
    render(
      <ResponsiveDialog
        open
        onOpenChange={onOpenChange}
        title="Edit customer"
        description="Update the contact details for this order."
        mobileDefaultHeight={defaultHeight}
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
    await waitFor(() => expect(sheetHeight(sheet)).toBeCloseTo(height * defaultHeight, 0));
    expect(sheet).toHaveAttribute('data-draggable-bottom-sheet');
    expect(sheet).toHaveAttribute('data-draggable-bottom-sheet-state', 'default');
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

    await userEvent.setup().click(screen.getByRole('button', { name: 'Save changes' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it.each([
    [320, 568],
    [390, 844],
    [430, 932],
  ])('supports default, full, and hidden states by handle drag at %ipx by %ipx', async (width, height) => {
    setViewport(width, height);
    const onOpenChange = vi.fn();
    render(<ControlledSheet onOpenChange={onOpenChange} />);
    const sheet = await screen.findByRole('dialog');
    await waitFor(() => expect(sheetHeight(sheet)).toBeCloseTo(height * DEFAULT_HEIGHT, 0));
    expect(sheet).toHaveAttribute('data-draggable-bottom-sheet-state', 'default');

    let handle = screen.getByRole('button', { name: 'Expand bottom sheet' });
    pointerDown(handle, 1, 300);
    pointerMove(handle, 1, 180);
    pointerUp(handle, 1, 180);
    await waitFor(() => expect(sheetHeight(sheet)).toBeCloseTo(height, 0));
    expect(sheet).toHaveAttribute('data-draggable-bottom-sheet-state', 'full');

    handle = screen.getByRole('button', { name: 'Collapse bottom sheet' });
    pointerDown(handle, 2, 180);
    pointerMove(handle, 2, 300);
    pointerUp(handle, 2, 300);
    await waitFor(() => expect(sheetHeight(sheet)).toBeCloseTo(height * DEFAULT_HEIGHT, 0));
    expect(sheet).toHaveAttribute('data-draggable-bottom-sheet-state', 'default');

    handle = screen.getByRole('button', { name: 'Expand bottom sheet' });
    pointerDown(handle, 3, 220);
    pointerMove(handle, 3, 380);
    pointerUp(handle, 3, 380);
    await waitFor(() => expect(sheet).toHaveAttribute('data-state', 'closed'));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    const backdrop = document.querySelector<HTMLElement>('[data-slot="drawer-overlay"]');
    if (!backdrop) throw new Error('The bottom-sheet backdrop was not rendered.');
    expect(backdrop).toHaveAttribute('data-vaul-overlay', '');
    await waitFor(() => expect(backdrop).toHaveAttribute('data-state', 'closed'));
    expect(window.getComputedStyle(backdrop).animationName).toBe('fadeOut');
    expect(window.getComputedStyle(sheet).animationName).toBe('slideToBottom');
    act(() => {
      const fadeOut = new Event('animationend', { bubbles: true });
      Object.defineProperty(fadeOut, 'animationName', { value: 'fadeOut' });
      backdrop.dispatchEvent(fadeOut);
      const slideOut = new Event('animationend', { bubbles: true });
      Object.defineProperty(slideOut, 'animationName', { value: 'slideToBottom' });
      sheet.dispatchEvent(slideOut);
    });
    await waitFor(() => expect(document.querySelector('[data-slot="drawer-overlay"]')).not.toBeInTheDocument());
  });

  it('does not resize or dismiss from content drags and keeps content independently scrollable', async () => {
    setViewport(390, 844);
    render(
      <ControlledSheet>
        <div data-testid="scroll-area" className="h-32 overflow-y-auto">
          <div className="h-[800px]">Independent scrolling area</div>
        </div>
      </ControlledSheet>,
    );

    const sheet = await screen.findByRole('dialog');
    await waitFor(() => expect(sheetHeight(sheet)).toBeCloseTo(844 * DEFAULT_HEIGHT, 0));
    const scrollArea = screen.getByTestId('scroll-area');
    const startHeight = sheetHeight(sheet);
    Object.defineProperty(scrollArea, 'scrollTop', { configurable: true, writable: true, value: 0 });

    pointerDown(scrollArea, 4, 260);
    pointerMove(scrollArea, 4, 100);
    pointerUp(scrollArea, 4, 100);
    expect(sheetHeight(sheet)).toBeCloseTo(startHeight, 0);
    expect(sheet).toHaveAttribute('data-draggable-bottom-sheet-state', 'default');
    expect(sheet).toHaveAttribute('data-state', 'open');

    scrollArea.scrollTop = 140;
    fireEvent.scroll(scrollArea);
    expect(scrollArea.scrollTop).toBe(140);
    expect(sheetHeight(sheet)).toBeCloseTo(startHeight, 0);

    const handle = screen.getByRole('button', { name: 'Expand bottom sheet' });
    pointerDown(handle, 5, 260);
    pointerMove(handle, 5, 120);
    pointerUp(handle, 5, 120);
    await waitFor(() => expect(sheet).toHaveAttribute('data-draggable-bottom-sheet-state', 'full'));
  });

  it('returns short slow drags to the current resting state instead of accidentally dismissing', async () => {
    setViewport(390, 844);
    render(<ControlledSheet />);
    const sheet = await screen.findByRole('dialog');
    const handle = screen.getByRole('button', { name: 'Expand bottom sheet' });
    await waitFor(() => expect(sheetHeight(sheet)).toBeCloseTo(844 * DEFAULT_HEIGHT, 0));

    pointerDown(handle, 6, 220);
    pointerMove(handle, 6, 260);
    await pauseForGesture(220);
    pointerUp(handle, 6, 260);
    await waitFor(() => expect(sheetHeight(sheet)).toBeCloseTo(844 * DEFAULT_HEIGHT, 0));
    expect(sheet).toHaveAttribute('data-state', 'open');

    pointerDown(handle, 7, 220);
    pointerMove(handle, 7, 100);
    await pauseForGesture(220);
    pointerUp(handle, 7, 100);
    await waitFor(() => expect(sheetHeight(sheet)).toBeCloseTo(844, 0));
    expect(sheet).toHaveAttribute('data-state', 'open');

    const expandedHandle = screen.getByRole('button', { name: 'Collapse bottom sheet' });
    pointerDown(expandedHandle, 8, 220);
    pointerMove(expandedHandle, 8, 250);
    await pauseForGesture(220);
    pointerUp(expandedHandle, 8, 250);
    await waitFor(() => expect(sheetHeight(sheet)).toBeCloseTo(844, 0));
    expect(sheet).toHaveAttribute('data-state', 'open');
  });

  it('grows by the keyboard overlap from a fixed bottom anchor on focus, then downward handle drag blurs and returns to default', async () => {
    setViewport(390, 844);
    const previousVisualViewport = Object.getOwnPropertyDescriptor(window, 'visualViewport');
    const visualViewport = Object.assign(new EventTarget(), { height: 844, offsetTop: 0 });
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: visualViewport });
    const onOpenChange = vi.fn();

    try {
      render(
        <ControlledSheet onOpenChange={onOpenChange}>
          <div className="min-h-[1400px]">
            <input aria-label="Keyboard field" />
          </div>
        </ControlledSheet>,
      );
      const sheet = await screen.findByRole('dialog');
      const input = screen.getByRole('textbox', { name: 'Keyboard field' });
      const scrollIntoView = vi.fn();
      input.scrollIntoView = scrollIntoView;
      vi.spyOn(input, 'getBoundingClientRect').mockReturnValue({
        top: 800,
        bottom: 840,
        left: 0,
        right: 240,
        width: 240,
        height: 40,
        x: 0,
        y: 800,
        toJSON: () => ({}),
      });

      // Focus alone does not change the mode or height: growth comes from
      // the keyboard overlap once the keyboard actually opens.
      act(() => input.focus());
      expect(sheet).toHaveAttribute('data-draggable-bottom-sheet-state', 'default');
      expect(sheetHeight(sheet)).toBeCloseTo(844 * DEFAULT_HEIGHT, 0);

      // Keyboard opens (visual viewport shrinks by 244px): the sheet grows
      // by exactly the overlap, bottom edge pinned at the screen bottom —
      // its top offset is never used to reposition it.
      visualViewport.height = 600;
      visualViewport.offsetTop = 24;
      act(() => visualViewport.dispatchEvent(new Event('resize')));
      expect(sheetHeight(sheet)).toBeCloseTo(844 * DEFAULT_HEIGHT + (844 - 600), 0);
      expect(sheet.style.bottom).toBe('0px');
      expect(sheet.style.top).toBe('auto');
      await pauseForGesture(210);
      expect(scrollIntoView).toHaveBeenCalledTimes(1);

      const handle = screen.getByRole('button', { name: 'Expand bottom sheet' });
      pointerDown(handle, 9, 220);
      pointerMove(handle, 9, 250);
      expect(document.activeElement).not.toBe(input);
      expect(sheet).toHaveAttribute('data-draggable-bottom-sheet-state', 'default');
      expect(sheet).toHaveAttribute('data-state', 'open');
      expect(document.querySelector('[data-slot="drawer-overlay"]')).toHaveAttribute('data-state', 'open');
      expect(onOpenChange).not.toHaveBeenCalledWith(false);

      await pauseForGesture(150);
      visualViewport.height = 844;
      visualViewport.offsetTop = 0;
      act(() => visualViewport.dispatchEvent(new Event('resize')));
      await waitFor(() => expect(sheetHeight(sheet)).toBeCloseTo(844 * DEFAULT_HEIGHT, 0));
      expect(sheet.style.bottom).toBe('0px');
      expect(sheet.style.top).toBe('auto');
      pointerUp(handle, 9, 250);
      expect(sheet).toHaveAttribute('data-state', 'open');
    } finally {
      if (previousVisualViewport) Object.defineProperty(window, 'visualViewport', previousVisualViewport);
      else Reflect.deleteProperty(window, 'visualViewport');
    }
  });

  it('keeps the keyboard-grown sheet anchored during an upward handle drag and restores the pre-focus height after blur', async () => {
    setViewport(390, 844);
    const previousVisualViewport = Object.getOwnPropertyDescriptor(window, 'visualViewport');
    const visualViewport = Object.assign(new EventTarget(), { height: 844, offsetTop: 0 });
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: visualViewport });
    const onOpenChange = vi.fn();

    try {
      render(
        <ControlledSheet onOpenChange={onOpenChange}>
          <input aria-label="Keyboard field" />
        </ControlledSheet>,
      );
      const sheet = await screen.findByRole('dialog');
      const input = screen.getByRole('textbox', { name: 'Keyboard field' });
      act(() => input.focus());
      expect(sheet).toHaveAttribute('data-draggable-bottom-sheet-state', 'default');
      expect(sheetHeight(sheet)).toBeCloseTo(844 * DEFAULT_HEIGHT, 0);

      // Keyboard opens: default height + overlap, capped at the layout
      // height, bottom edge still pinned at the screen bottom.
      visualViewport.height = 300;
      visualViewport.offsetTop = 28;
      act(() => visualViewport.dispatchEvent(new Event('resize')));
      expect(sheetHeight(sheet)).toBeCloseTo(844, 0);
      expect(sheet.style.bottom).toBe('0px');
      expect(sheet.style.top).toBe('auto');
      const handle = screen.getByRole('button', { name: 'Expand bottom sheet' });
      pointerDown(handle, 10, 240);
      pointerMove(handle, 10, 170);
      pointerUp(handle, 10, 170);

      // The upward drag does not dismiss the keyboard or the sheet; the
      // drag settles the mode at 'full', whose height is already the capped
      // layout height, so the visible geometry is unchanged.
      expect(sheet).toHaveAttribute('data-state', 'open');
      expect(sheet).toHaveAttribute('data-draggable-bottom-sheet-state', 'full');
      expect(sheetHeight(sheet)).toBeCloseTo(844, 0);
      expect(sheet.style.bottom).toBe('0px');
      expect(document.querySelector('[data-slot="drawer-overlay"]')).toHaveAttribute('data-state', 'open');
      expect(onOpenChange).not.toHaveBeenCalledWith(false);

      // Keyboard closes while still focused: the full mode keeps the sheet
      // at layout height; the subsequent blur then restores the height the
      // sheet had before the focus session began.
      visualViewport.height = 844;
      visualViewport.offsetTop = 0;
      act(() => visualViewport.dispatchEvent(new Event('resize')));
      expect(sheetHeight(sheet)).toBeCloseTo(844, 0);
      act(() => input.blur());
      await pauseForGesture(150);
      await waitFor(() => expect(sheetHeight(sheet)).toBeCloseTo(844 * DEFAULT_HEIGHT, 0));
      expect(sheet).toHaveAttribute('data-draggable-bottom-sheet-state', 'default');
      expect(sheet).toHaveAttribute('data-state', 'open');
    } finally {
      if (previousVisualViewport) Object.defineProperty(window, 'visualViewport', previousVisualViewport);
      else Reflect.deleteProperty(window, 'visualViewport');
    }
  });

  it('keeps a centered, bounded dialog presentation on desktop', async () => {
    setViewport(1280, 900);
    render(
      <ResponsiveDialog open onOpenChange={() => {}} title="Add supplier" mobileDefaultHeight={0.62}>
        <p>Supplier details</p>
      </ResponsiveDialog>,
    );

    const dialog = await screen.findByRole('dialog');
    expect(dialog.className).toContain('max-w-lg');
    expect(dialog.className).toContain('max-h-[calc(100dvh-3rem)]');
    expect(dialog.className).not.toContain('h-[100dvh]');
  });

  it('renders without a footer on a phone and keeps the custom max width on desktop (breakdown/label dialog usage)', async () => {
    // Mobile: the store-breakdown and order-label dialogs pass footer={null}.
    setViewport(390, 844);
    render(
      <ResponsiveDialog open onOpenChange={() => {}} title="Stock by store" mobileDefaultHeight={0.72} maxWidth="max-w-2xl" footer={null}>
        <p>Store quantities</p>
      </ResponsiveDialog>,
    );
    const sheet = await screen.findByRole('dialog');
    await waitFor(() => expect(sheetHeight(sheet)).toBeCloseTo(844 * 0.72, 0));
    expect(screen.getByText('Store quantities')).toBeInTheDocument();
    // No footer row is fabricated when the caller says footer={null}.
    expect(sheet.querySelector('[data-draggable-bottom-sheet-scroll] .border-t')).toBeNull();
    cleanup();

    // Desktop: the same dialog is a centered, bounded modal at the requested width.
    setViewport(1280, 900);
    render(
      <ResponsiveDialog open onOpenChange={() => {}} title="Stock by store" mobileDefaultHeight={0.72} maxWidth="max-w-2xl" footer={null}>
        <p>Store quantities</p>
      </ResponsiveDialog>,
    );
    const dialog = await screen.findByRole('dialog');
    expect(dialog.className).toContain('max-w-2xl');
    expect(screen.getByText('Store quantities')).toBeInTheDocument();
  });
});

describe('bottom sheet close initiation and handle tap', () => {
  it('does not reset the sheet transform when close is requested', async () => {
    const onOpenChange = vi.fn();
    render(
      <DraggableBottomSheet open onOpenChange={onOpenChange} title="Sheet" defaultHeight={0.62}>
        <p>Body</p>
      </DraggableBottomSheet>,
    );
    const sheet = await screen.findByRole('dialog');
    // Simulate a sheet resting away from its origin (e.g. mid-interaction):
    // close initiation must leave the transform alone so the exit animation
    // starts from the current visual position instead of snapping back.
    sheet.style.transform = 'translate3d(0, 42px, 0)';
    await userEvent.setup().click(screen.getByRole('button', { name: 'Close bottom sheet' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    // jsdom normalizes the readback to px units; the 42px offset must survive.
    expect(sheet.style.transform).toBe('translate3d(0px, 42px, 0px)');
  });

  it('toggles expand/collapse on a handle tap with no drag movement', async () => {
    render(
      <DraggableBottomSheet open onOpenChange={() => {}} title="Sheet" defaultHeight={0.62}>
        <p>Body</p>
      </DraggableBottomSheet>,
    );
    const sheet = await screen.findByRole('dialog');
    expect(sheet).toHaveAttribute('data-draggable-bottom-sheet-state', 'default');

    let handle = screen.getByRole('button', { name: 'Expand bottom sheet' });
    pointerDown(handle, 21, 300);
    pointerUp(handle, 21, 300);
    await waitFor(() => expect(sheet).toHaveAttribute('data-draggable-bottom-sheet-state', 'full'));

    handle = screen.getByRole('button', { name: 'Collapse bottom sheet' });
    pointerDown(handle, 22, 300);
    pointerUp(handle, 22, 300);
    await waitFor(() => expect(sheet).toHaveAttribute('data-draggable-bottom-sheet-state', 'default'));
  });

  it('pins the title and close button outside the scroll region', async () => {
    render(
      <DraggableBottomSheet open onOpenChange={() => {}} title="Pinned sheet" defaultHeight={0.62}>
        <p>Body</p>
      </DraggableBottomSheet>,
    );
    const sheet = await screen.findByRole('dialog');
    const scroll = sheet.querySelector('[data-draggable-bottom-sheet-scroll]');
    expect(scroll).not.toBeNull();
    expect(scroll?.contains(screen.getByRole('button', { name: 'Close bottom sheet' }))).toBe(false);
    expect(scroll?.contains(screen.getByRole('heading', { name: 'Pinned sheet' }))).toBe(false);
  });

  it('opens at full height when defaultMode is full', async () => {
    render(
      <DraggableBottomSheet open onOpenChange={() => {}} title="Sheet" defaultHeight={0.8} defaultMode="full">
        <p>Body</p>
      </DraggableBottomSheet>,
    );
    const sheet = await screen.findByRole('dialog');
    await waitFor(() => expect(sheet).toHaveAttribute('data-draggable-bottom-sheet-state', 'full'));
    expect(sheetHeight(sheet)).toBeCloseTo(844, 0);
  });
});
