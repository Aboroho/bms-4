import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';

const mocks = vi.hoisted(() => ({ back: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ back: mocks.back, push: vi.fn(), refresh: vi.fn() }) }));

import { MobileFormActions, FORM_ACTION_BAR_SPACE, FORM_ACTION_BAR_SPACE_ALWAYS } from '@/components/shared/mobile-form-actions';

/*
 * The product form is long enough that saving used to mean scrolling to the
 * very bottom of the page on desktop, while a phone got a separate pinned strip.
 * There is now one action bar, shown at every width for that form, and the
 * document reserves matching bottom padding so the bar never covers the last
 * control or the validation message attached to it.
 */
describe('sticky form action bar', () => {
  afterEach(cleanup);

  it('keeps Save/Create and Cancel reachable at every width when asked to', () => {
    render(
      <form className={FORM_ACTION_BAR_SPACE_ALWAYS}>
        <MobileFormActions showOnDesktop>
          <button type="button">Cancel</button>
          <button type="submit">Create product</button>
        </MobileFormActions>
      </form>,
    );
    const bar = screen.getByTestId('form-action-bar');
    expect(bar).toHaveClass('fixed', 'inset-x-0');
    // Not hidden from lg upwards — that is what makes it a desktop bar too.
    expect(bar).not.toHaveClass('lg:hidden');
    expect(within(bar).getByRole('button', { name: 'Create product' })).toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  });

  it('accounts for the device safe-area inset', () => {
    render(
      <MobileFormActions showOnDesktop>
        <button type="submit">Save changes</button>
      </MobileFormActions>,
    );
    const bar = screen.getByTestId('form-action-bar');
    expect(bar.className).toContain('env(safe-area-inset-bottom)');
  });

  it('reserves bottom spacing so the bar cannot cover the last control', () => {
    // The always-on bar needs its own reservation at desktop width as well.
    expect(FORM_ACTION_BAR_SPACE_ALWAYS).toContain('lg:pb-');
    expect(FORM_ACTION_BAR_SPACE_ALWAYS).toContain('env(safe-area-inset-bottom)');
    // …and the phone-only bar keeps releasing the padding at desktop width.
    expect(FORM_ACTION_BAR_SPACE).toContain('lg:pb-0');
  });

  it('leaves the other long forms with the phone-only bar they already had', () => {
    render(
      <MobileFormActions>
        <button type="submit">Create order</button>
      </MobileFormActions>,
    );
    // Unchanged default: hidden on desktop, where those forms show their own.
    expect(screen.getByTestId('form-action-bar')).toHaveClass('lg:hidden');
  });

  it('preserves the loading and disabled states of the save action', () => {
    render(
      <MobileFormActions showOnDesktop>
        <button type="button">Cancel</button>
        <button type="submit" disabled aria-busy="true">
          Save changes
        </button>
      </MobileFormActions>,
    );
    const save = screen.getByRole('button', { name: 'Save changes' });
    expect(save).toBeDisabled();
    expect(save).toHaveAttribute('aria-busy', 'true');
  });
});
