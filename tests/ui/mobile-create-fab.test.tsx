import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MobileCreateFab, MobileCreateFabButton } from '@/components/shared/mobile-create-fab';

afterEach(() => cleanup());

describe('mobile create actions', () => {
  it('renders a safe-area-aware, touch-sized plus trigger for dialogs', async () => {
    const onClick = vi.fn();
    const user = userEvent.setup();
    render(<MobileCreateFabButton label="Add customer" onClick={onClick} />);

    const fab = screen.getByRole('button', { name: 'Add customer' });
    expect(fab).toHaveClass('fixed', 'right-4', 'bottom-[calc(5.25rem+env(safe-area-inset-bottom))]', 'size-14', 'md:hidden');
    await user.click(fab);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('opens a create link directly when there is one action', () => {
    render(<MobileCreateFab label="Create product" items={[{ href: '/products/new', label: 'Add product' }]} />);

    const fab = screen.getByRole('link', { name: 'Add product' });
    expect(fab).toHaveAttribute('href', '/products/new');
    expect(fab).toHaveClass('fixed', 'bottom-[calc(5.25rem+env(safe-area-inset-bottom))]');
  });

  it('offers labelled choices when multiple create actions are available', async () => {
    const user = userEvent.setup();
    render(
      <MobileCreateFab
        label="Create inventory record"
        items={[
          { href: '/inventory/adjustments/new', label: 'Adjust inventory' },
          { href: '/transfers/new', label: 'Create transfer' },
        ]}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Create inventory record' }));
    expect(await screen.findByRole('menuitem', { name: 'Adjust inventory' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Create transfer' })).toBeInTheDocument();
  });
});
