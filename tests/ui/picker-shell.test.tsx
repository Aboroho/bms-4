import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { FullScreenDialog } from '@/components/shared/fullscreen-dialog';

/*
 * The product pickers are full screen on a phone and a large centred dialog on a
 * desktop, and which one you get must depend on the device — not on how wide the
 * viewport happens to be when a product is selected.
 *
 * The original implementation chose with Tailwind's `sm:` prefix. That is a
 * viewport query, so on any landscape phone, tablet or narrowed desktop window
 * the picker snapped into the centred desktop modal mid-session. This drives the
 * shell through a selection and asserts the phone presentation survives it.
 */

const PHONE = '(max-width: 767px)';

function setViewport(matchesPhone: boolean) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (window as any).matchMedia = (query: string) => ({
    matches: query === PHONE ? matchesPhone : false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  });
}

const frame = () => document.querySelector('[data-slot="dialog-content"]') as HTMLElement;

beforeEach(() => {
  setViewport(true);
});

afterEach(() => {
  cleanup();
});

describe('picker shell', () => {
  it('is pinned to the viewport on a phone and stays that way after a re-render', async () => {
    const { rerender } = render(
      <FullScreenDialog open onOpenChange={() => {}} title="Add products" description="Pick some">
        <div>catalogue</div>
      </FullScreenDialog>,
    );

    await waitFor(() => expect(frame().className).toContain('h-[100dvh]'));
    expect(frame().className).toContain('w-screen');
    expect(frame().className).toContain('translate-x-0');
    // A centred modal is what must never appear on a phone.
    expect(frame().className).not.toContain('sm:max-w-5xl');

    // Simulate what selecting a product does: React re-renders the dialog.
    rerender(
      <FullScreenDialog open onOpenChange={() => {}} title="Add products" description="Pick some">
        <div>catalogue · 1 selected</div>
      </FullScreenDialog>,
    );

    expect(screen.getByText('catalogue · 1 selected')).toBeInTheDocument();
    expect(frame().className).toContain('h-[100dvh]');
    expect(frame().className).not.toContain('sm:max-w-5xl');
  });

  it('is a large centred dialog on a desktop', async () => {
    setViewport(false);
    render(
      <FullScreenDialog open onOpenChange={() => {}} title="Add products">
        <div>catalogue</div>
      </FullScreenDialog>,
    );

    await waitFor(() => expect(frame().className).toContain('sm:max-w-5xl'));
    // ...and it is not the full-bleed phone frame.
    expect(frame().className).not.toContain('h-[100dvh]');
    expect(frame().className).not.toContain('translate-x-0');
  });
});
