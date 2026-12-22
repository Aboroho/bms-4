import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { OrderDetailTabsShell } from '@/features/orders/ui/components//order-detail-tabs-shell';

afterEach(() => cleanup());

const sections = [
  { value: 'line-items', label: 'Overview and Items' },
  { value: 'customer-courier', label: 'Customer & courier' },
  { value: 'return-delivery', label: 'Return & delivery' },
  { value: 'exchange', label: 'Exchange' },
  { value: 'financial-summary', label: 'Financial summary' },
  { value: 'related-activity', label: 'Related activity' },
  { value: 'exchange-history', label: 'Exchange history' },
];

const panels: Record<string, React.ReactNode> = {
  'line-items': <div>Overview and Items panel</div>,
  'customer-courier': <div>Customer and courier panel</div>,
  'return-delivery': <div>Return and delivery panel</div>,
  exchange: <div>Exchange panel</div>,
  'financial-summary': <div>Financial summary panel</div>,
  'related-activity': <div>Related activity panel</div>,
  'exchange-history': <div>Exchange history panel</div>,
};

describe('order detail tab strip', () => {
  it('keeps every section reachable through one horizontally scrollable strip', async () => {
    const user = userEvent.setup();
    render(<OrderDetailTabsShell sections={sections} panels={panels} />);

    // One strip, no picker that hides the tabs on a phone.
    expect(screen.queryByRole('combobox', { name: 'Choose an order section' })).not.toBeInTheDocument();
    const triggers = screen.getAllByRole('tab');
    expect(triggers).toHaveLength(sections.length);
    for (const trigger of triggers) expect(trigger).toBeVisible();

    // The strip is the scrolling container, so the page never scrolls sideways.
    const strip = triggers[0]!.parentElement!.parentElement!;
    expect(strip.className).toContain('overflow-x-auto');

    expect(screen.getByText('Overview and Items panel')).toBeVisible();
    await user.click(screen.getByRole('tab', { name: 'Exchange history' }));
    expect(screen.getByText('Exchange history panel')).toBeVisible();
  });
});
