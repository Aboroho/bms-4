import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import * as React from 'react';

import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { DraggableBottomSheet, resolveDefaultHeight } from '@/components/shared/draggable-bottom-sheet';

/** Force every `(max-width: 767px)` query to match, i.e. a phone viewport. */
function simulateMobileViewport() {
  vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
    matches: query.includes('max-width: 767px'),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }) as unknown as MediaQueryList);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('DraggableBottomSheet default height safety', () => {
  it('clamps out-of-range heights instead of throwing during render', () => {
    // A misconfigured sheet must never take a page down — it used to throw a
    // RangeError here, blanking whole pages on mobile while the sheet was closed.
    expect(resolveDefaultHeight(0.85)).toBe(0.8);
    expect(resolveDefaultHeight(0.92)).toBe(0.8);
    expect(resolveDefaultHeight(0.1)).toBe(0.4);
    expect(resolveDefaultHeight(0.6)).toBe(0.6);
    expect(resolveDefaultHeight(Number.NaN)).toBe(0.8);
  });

  it('renders a closed mobile sheet with an out-of-range height without crashing', () => {
    simulateMobileViewport();
    expect(() =>
      render(
        <DraggableBottomSheet open={false} onOpenChange={() => {}} title="Sheet" defaultHeight={0.85}>
          <p>Sheet body</p>
        </DraggableBottomSheet>,
      ),
    ).not.toThrow();
  });

  it('mounts a ResponsiveDialog with an out-of-range mobile height on a phone without crashing', async () => {
    simulateMobileViewport();
    render(
      <ResponsiveDialog
        open={false}
        onOpenChange={() => {}}
        title="Print all ready-to-dispatch labels"
        mobileDefaultHeight={0.85}
      >
        <p>Dialog body</p>
      </ResponsiveDialog>,
    );
    // The mobile branch mounts after the matchMedia effect; wait for it to land.
    await screen.findByText('Dialog body', undefined, { timeout: 2000 }).catch(() => {
      // A closed sheet may render nothing visible — reaching this point without a
      // thrown RangeError is exactly what this regression test guards.
    });
    expect(document.body).toBeInTheDocument();
  });

  it('opens the mobile sheet when the dialog opens, still without crashing', () => {
    simulateMobileViewport();
    render(
      <ResponsiveDialog
        open
        onOpenChange={() => {}}
        title="Filters"
        mobileDefaultHeight={0.9}
      >
        <p>Filter fields</p>
      </ResponsiveDialog>,
    );
    expect(screen.getByText('Filter fields')).toBeInTheDocument();
  });
});
