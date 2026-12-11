import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { Button } from '@/components/ui/button';

const MOBILE_QUERY = '(max-width: 767px)';

function setViewport(isMobile: boolean) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (window as any).matchMedia = (query: string) => ({
    matches: query === MOBILE_QUERY && isMobile,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  });
}

beforeEach(() => setViewport(true));
afterEach(() => cleanup());

describe('responsive dialog', () => {
  it('uses a safe-area-aware, scrollable full-screen drawer with reachable actions on a phone', async () => {
    const onOpenChange = vi.fn();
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

    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(dialog.className).toContain('h-[100dvh]'));
    expect(dialog).toHaveClass('max-h-[100dvh]', 'overflow-hidden', 'rounded-none');
    expect(screen.getByRole('heading', { name: 'Edit customer' })).toBeInTheDocument();
    expect(screen.getByLabelText('Customer note')).toHaveValue('Call before delivery');

    const footer = dialog.querySelector('.items-stretch');
    expect(footer).toHaveClass('flex-col');
    expect(footer).toHaveClass('pb-[max(0.75rem,env(safe-area-inset-bottom))]');

    await userEvent.setup().click(screen.getByRole('button', { name: 'Save changes' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('keeps a centered, bounded dialog presentation on desktop', async () => {
    setViewport(false);
    render(
      <ResponsiveDialog open onOpenChange={() => {}} title="Add supplier">
        <p>Supplier details</p>
      </ResponsiveDialog>,
    );

    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(dialog.className).toContain('max-w-lg'));
    expect(dialog.className).toContain('max-h-[calc(100dvh-3rem)]');
    expect(dialog.className).not.toContain('h-[100dvh]');
  });
});
