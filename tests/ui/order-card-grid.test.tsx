import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { OrderCardGrid } from '@/features/orders/components/order-card-grid';

afterEach(() => cleanup());

describe('order card grid disclosures', () => {
  it('opens details with the keyboard and keeps card controls independent', async () => {
    const user = userEvent.setup();
    render(
      <OrderCardGrid
        items={[
          {
            id: 'order-1',
            code: 'ORD-001',
            card: <button type="button">Copy code</button>,
            details: <p>Compact order lines and customer snapshot</p>,
          },
        ]}
      />,
    );

    const toggle = screen.getByRole('button', { name: 'Show details for ORD-001' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveAttribute('data-order-card-disclosure');
    expect(toggle.parentElement).toHaveClass('flex min-w-0 items-stretch');
    expect(toggle.parentElement).toContainElement(screen.getByRole('button', { name: 'Copy code' }));

    await user.click(screen.getByRole('button', { name: 'Copy code' }));
    expect(toggle).toHaveAttribute('aria-expanded', 'false');

    toggle.focus();
    await user.keyboard('{Enter}');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('region', { name: 'Hide details for ORD-001' })).toHaveTextContent('Compact order lines and customer snapshot');

    await user.keyboard(' ');
    expect(screen.getByRole('button', { name: 'Show details for ORD-001' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('keeps only one card expanded at a time', async () => {
    const user = userEvent.setup();
    render(
      <OrderCardGrid
        items={[
          { id: 'order-1', code: 'ORD-001', card: <p>First card</p>, details: <p>First details</p> },
          { id: 'order-2', code: 'ORD-002', card: <p>Second card</p>, details: <p>Second details</p> },
        ]}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Show details for ORD-001' }));
    await user.click(screen.getByRole('button', { name: 'Show details for ORD-002' }));

    expect(screen.queryByText('First details')).not.toBeInTheDocument();
    expect(screen.getByText('Second details')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show details for ORD-001' })).toHaveAttribute('aria-expanded', 'false');
  });
});
