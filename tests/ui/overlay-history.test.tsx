import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Dialog, DialogClose, DialogContent, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { Drawer, DrawerContent, DrawerTitle } from '@/components/ui/drawer';

/**
 * The overlay-history stack (`@/lib/overlay-history`, wired into every ui
 * overlay root): opening an overlay arms the browser Back button to close
 * it instead of navigating away; nested overlays close topmost-first;
 * ordinary dismissal pops the marker entry so no stale history remains.
 * jsdom implements real history traversal (pushState/back/popstate), so
 * these drive the actual mechanism rather than a mock of it.
 */

function sentinelCurrent(): boolean {
  const state = window.history.state as Record<string, unknown> | null;
  return state?.__bmsOverlay === true;
}

/** Press the browser Back button and let the async traversal land. */
async function pressBack() {
  await act(async () => {
    window.history.back();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** Let queued history traversals (the guard's own sentinel pop) land. */
async function flushHistory() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function NestedHarness({ onAChange, onBChange }: { onAChange?: (open: boolean) => void; onBChange?: (open: boolean) => void }) {
  const [a, setA] = React.useState(false);
  const [b, setB] = React.useState(false);
  return (
    <>
      <button type="button" onClick={() => setA(true)}>
        Open A
      </button>
      <Dialog
        open={a}
        onOpenChange={(next) => {
          setA(next);
          onAChange?.(next);
        }}
      >
        <DialogContent>
          <DialogTitle>Dialog A</DialogTitle>
          <p>Dialog A content</p>
          <button type="button" onClick={() => setB(true)}>
            Open B
          </button>
          <DialogClose>Close A</DialogClose>
        </DialogContent>
      </Dialog>
      <Dialog
        open={b}
        onOpenChange={(next) => {
          setB(next);
          onBChange?.(next);
        }}
      >
        <DialogContent>
          <DialogTitle>Dialog B</DialogTitle>
          <p>Dialog B content</p>
          <DialogClose>Close B</DialogClose>
        </DialogContent>
      </Dialog>
    </>
  );
}

beforeEach(() => {
  // Each test starts from a clean current entry (older entries below it in
  // this file's shared jsdom history are inert: with nothing registered the
  // guard ignores traversals, exactly as it must in production).
  window.history.replaceState(null, '', '/overlay-history-test');
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('overlay history guard', () => {
  it('pushes a sentinel on open; Back closes the dialog and leaves clean history', async () => {
    const user = userEvent.setup();
    const onAChange = vi.fn();
    render(<NestedHarness onAChange={onAChange} />);
    expect(sentinelCurrent()).toBe(false);

    await user.click(screen.getByRole('button', { name: 'Open A' }));
    expect(screen.getByText('Dialog A content')).toBeInTheDocument();
    expect(sentinelCurrent()).toBe(true);

    await pressBack();

    await waitFor(() => expect(screen.queryByText('Dialog A content')).not.toBeInTheDocument());
    expect(onAChange).toHaveBeenCalledWith(false);
    expect(sentinelCurrent()).toBe(false);
  });

  it('closes nested overlays topmost-first, one Back per overlay', async () => {
    const user = userEvent.setup();
    render(<NestedHarness />);
    await user.click(screen.getByRole('button', { name: 'Open A' }));
    await user.click(screen.getByRole('button', { name: 'Open B' }));
    expect(screen.getByText('Dialog A content')).toBeInTheDocument();
    expect(screen.getByText('Dialog B content')).toBeInTheDocument();
    expect(sentinelCurrent()).toBe(true);

    await pressBack();
    await waitFor(() => expect(screen.queryByText('Dialog B content')).not.toBeInTheDocument());
    // Only B closed; A is still open and re-armed for the next Back.
    expect(screen.getByText('Dialog A content')).toBeInTheDocument();
    expect(sentinelCurrent()).toBe(true);

    await pressBack();
    await waitFor(() => expect(screen.queryByText('Dialog A content')).not.toBeInTheDocument());
    expect(sentinelCurrent()).toBe(false);
  });

  it('normal Close-button dismissal pops the sentinel (no stale entry, no double close)', async () => {
    const user = userEvent.setup();
    const onAChange = vi.fn();
    render(<NestedHarness onAChange={onAChange} />);
    await user.click(screen.getByRole('button', { name: 'Open A' }));
    expect(sentinelCurrent()).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Close A' }));
    await waitFor(() => expect(screen.queryByText('Dialog A content')).not.toBeInTheDocument());
    await flushHistory();
    expect(sentinelCurrent()).toBe(false);

    const closes = onAChange.mock.calls.filter(([next]) => next === false).length;
    await pressBack();
    expect(onAChange.mock.calls.filter(([next]) => next === false).length).toBe(closes);
    expect(screen.queryByText('Dialog A content')).not.toBeInTheDocument();
  });

  it('Escape still closes the dialog and pops the sentinel', async () => {
    const user = userEvent.setup();
    render(<NestedHarness />);
    await user.click(screen.getByRole('button', { name: 'Open A' }));
    expect(screen.getByText('Dialog A content')).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByText('Dialog A content')).not.toBeInTheDocument());
    await flushHistory();
    expect(sentinelCurrent()).toBe(false);
  });

  it('programmatic close (open flips false) pops the sentinel exactly once', async () => {
    function Harness() {
      const [a, setA] = React.useState(false);
      return (
        <>
          <button type="button" onClick={() => setA(true)}>
            Open
          </button>
          <Dialog open={a} onOpenChange={setA}>
            <DialogContent>
              <DialogTitle>Programmatic</DialogTitle>
              <p>Programmatic content</p>
              {/* Inside the content: Radix makes outside controls inert while open. */}
              <button type="button" onClick={() => setA(false)}>
                Hide programmatically
              </button>
            </DialogContent>
          </Dialog>
        </>
      );
    }
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    expect(screen.getByText('Programmatic content')).toBeInTheDocument();
    expect(sentinelCurrent()).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Hide programmatically' }));
    await waitFor(() => expect(screen.queryByText('Programmatic content')).not.toBeInTheDocument());
    await flushHistory();
    expect(sentinelCurrent()).toBe(false);
  });

  it('unmounting an open overlay releases its registration cleanly', async () => {
    const user = userEvent.setup();
    const first = render(<NestedHarness />);
    await user.click(screen.getByRole('button', { name: 'Open A' }));
    expect(sentinelCurrent()).toBe(true);

    first.unmount();
    await flushHistory();
    expect(sentinelCurrent()).toBe(false);

    // A fresh mount must arm and disarm exactly as before (no leaked stack).
    render(<NestedHarness />);
    await user.click(screen.getByRole('button', { name: 'Open A' }));
    expect(screen.getByText('Dialog A content')).toBeInTheDocument();
    expect(sentinelCurrent()).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Close A' }));
    await flushHistory();
    expect(sentinelCurrent()).toBe(false);
  });

  it('uncontrolled (Trigger-driven) dialogs register and clean up too', async () => {
    const user = userEvent.setup();
    render(
      <Dialog>
        <DialogTrigger>Open uncontrolled</DialogTrigger>
        <DialogContent>
          <DialogTitle>Uncontrolled</DialogTitle>
          <p>Uncontrolled content</p>
          <DialogClose>Close uncontrolled</DialogClose>
        </DialogContent>
      </Dialog>,
    );

    await user.click(screen.getByRole('button', { name: 'Open uncontrolled' }));
    expect(screen.getByText('Uncontrolled content')).toBeInTheDocument();
    expect(sentinelCurrent()).toBe(true);

    // Back closes it…
    await pressBack();
    await waitFor(() => expect(screen.queryByText('Uncontrolled content')).not.toBeInTheDocument());
    expect(sentinelCurrent()).toBe(false);

    // …re-opening works, and the Close button pops the sentinel again.
    await user.click(screen.getByRole('button', { name: 'Open uncontrolled' }));
    expect(screen.getByText('Uncontrolled content')).toBeInTheDocument();
    expect(sentinelCurrent()).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Close uncontrolled' }));
    await waitFor(() => expect(screen.queryByText('Uncontrolled content')).not.toBeInTheDocument());
    await flushHistory();
    expect(sentinelCurrent()).toBe(false);
  });

  it('Sheet root participates in the same stack', async () => {
    function Harness() {
      const [open, setOpen] = React.useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open sheet
          </button>
          <Sheet open={open} onOpenChange={setOpen}>
            <SheetContent>
              <SheetTitle>Sheet</SheetTitle>
              <p>Sheet content</p>
            </SheetContent>
          </Sheet>
        </>
      );
    }
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('button', { name: 'Open sheet' }));
    expect(screen.getByText('Sheet content')).toBeInTheDocument();
    expect(sentinelCurrent()).toBe(true);

    await pressBack();
    await waitFor(() => expect(screen.queryByText('Sheet content')).not.toBeInTheDocument());
    expect(sentinelCurrent()).toBe(false);
  });

  it('Drawer root participates in the same stack', async () => {
    const onChange = vi.fn();
    function Harness() {
      const [open, setOpen] = React.useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open drawer
          </button>
          <Drawer
            open={open}
            onOpenChange={(next) => {
              setOpen(next);
              onChange(next);
            }}
          >
            <DrawerContent>
              <DrawerTitle>Drawer</DrawerTitle>
              <p>Drawer content</p>
            </DrawerContent>
          </Drawer>
        </>
      );
    }
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('button', { name: 'Open drawer' }));
    expect(screen.getByText('Drawer content')).toBeInTheDocument();
    expect(sentinelCurrent()).toBe(true);

    await pressBack();
    /*
     * Vaul animates out on a timer/rAF that jsdom does not complete, so the
     * content node can linger in the document here; the mechanism's contract
     * is the close request reaching the root plus the sentinel being gone.
     * (The real-browser E2E suite asserts the visual close for the drawer.)
     */
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(false));
    await flushHistory();
    expect(sentinelCurrent()).toBe(false);
  });

  it('a route navigation that supersedes the sentinel is never popped on close', async () => {
    // Next.js preserves custom history state across navigations, so after a
    // router commit the DESTINATION entry still carries our marker. The
    // guard must therefore bind the sentinel to the URL it was pushed at:
    // same marker + different URL means "navigation already happened" and
    // cleanup must not issue history.back() over it.
    const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => {});
    function Harness() {
      const [a, setA] = React.useState(false);
      return (
        <>
          <button type="button" onClick={() => setA(true)}>
            Open
          </button>
          <Dialog open={a} onOpenChange={setA}>
            <DialogContent>
              <DialogTitle>Superseded</DialogTitle>
              <p>Superseded content</p>
              <button type="button" onClick={() => setA(false)}>
                Hide programmatically
              </button>
            </DialogContent>
          </Dialog>
        </>
      );
    }
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    expect(screen.getByText('Superseded content')).toBeInTheDocument();
    expect(sentinelCurrent()).toBe(true);

    // Simulate the router committing a navigation onto the sentinel entry:
    // marker (and any inherited state) preserved, URL replaced.
    window.history.replaceState({ ...(window.history.state as Record<string, unknown>), __NA: true }, '', '/orders');
    expect(window.location.pathname).toBe('/orders');

    await user.click(screen.getByRole('button', { name: 'Hide programmatically' }));
    await waitFor(() => expect(screen.queryByText('Superseded content')).not.toBeInTheDocument());
    await flushHistory();

    expect(backSpy).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/orders');
  });

  it("a 'keep' close disposition releases the overlay without popping history (navigation takeover)", async () => {
    // The mobile drawer signals "route navigation is taking over" when one
    // of its links is tapped: the guard must unregister silently (no
    // history.back() racing the router) and leave the sentinel entry for
    // the router's replace to consume.
    const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => {});
    const navigating = { current: false };
    function Harness() {
      const [open, setOpen] = React.useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open sheet
          </button>
          <Sheet open={open} onOpenChange={setOpen} overlayCloseDisposition={() => (navigating.current ? 'keep' : 'pop')}>
            <SheetContent>
              <SheetTitle>Nav sheet</SheetTitle>
              <p>Nav sheet content</p>
              <button
                type="button"
                onClick={() => {
                  navigating.current = true;
                  setOpen(false);
                }}
              >
                Choose destination and close
              </button>
            </SheetContent>
          </Sheet>
        </>
      );
    }
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('button', { name: 'Open sheet' }));
    expect(screen.getByText('Nav sheet content')).toBeInTheDocument();
    expect(sentinelCurrent()).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Choose destination and close' }));
    await waitFor(() => expect(screen.queryByText('Nav sheet content')).not.toBeInTheDocument());
    await flushHistory();

    expect(backSpy).not.toHaveBeenCalled();
    // The sentinel entry is left in place for the router replace that follows.
    expect(sentinelCurrent()).toBe(true);
  });
});
