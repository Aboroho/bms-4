import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Checkbox } from '@/components/ui/checkbox';
import { Switch } from '@/components/ui/switch';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';

afterEach(() => cleanup());

describe('mobile control targets', () => {
  it('keeps buttons compact at every width: each size owns its height, no blanket 44px floor', () => {
    render(
      <>
        <Button>Save</Button>
        <Button size="sm" variant="outline">Cancel</Button>
        <Button size="icon" aria-label="Open menu">menu</Button>
        <Button size="icon-sm" aria-label="Close dialog">x</Button>
        <Button size="lg">Continue</Button>
      </>,
    );

    // Default ~36px, sm ~32px, lg ~40px — the same geometry on phones and desktop.
    expect(screen.getByRole('button', { name: 'Save' })).toHaveClass('h-9', 'min-h-9');
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveClass('h-8', 'min-h-8');
    expect(screen.getByRole('button', { name: 'Continue' })).toHaveClass('h-10', 'min-h-10');

    const icon = screen.getByRole('button', { name: 'Open menu' });
    expect(icon).toHaveAttribute('data-size', 'icon');
    expect(icon).toHaveClass('size-9');
    expect(icon).not.toHaveClass('min-w-11');
    expect(icon).not.toHaveClass('min-h-11');
    expect(screen.getByRole('button', { name: 'Close dialog' })).toHaveClass('size-8', 'min-h-8');
    expect(screen.getByRole('button', { name: 'Close dialog' })).not.toHaveClass('min-w-11');
  });

  it('extends a small checkbox control to a thumb-sized label target', async () => {
    const user = userEvent.setup();
    render(
      <label className="flex size-11 items-center justify-center">
        <Checkbox aria-label="Select item" />
      </label>,
    );

    const checkbox = screen.getByRole('checkbox', { name: 'Select item' });
    expect(checkbox.parentElement).toHaveClass('size-11');
    await user.click(checkbox.parentElement!);
    expect(checkbox).toHaveAttribute('aria-checked', 'true');
  });

  it('extends a small switch to a thumb-sized label target', async () => {
    const user = userEvent.setup();
    render(
      <label className="flex size-11 items-center justify-center">
        <Switch aria-label="Featured product" />
      </label>,
    );

    const toggle = screen.getByRole('switch', { name: 'Featured product' });
    expect(toggle.parentElement).toHaveClass('size-11');
    await user.click(toggle.parentElement!);
    expect(toggle).toHaveAttribute('aria-checked', 'true');
  });

  it('makes menu and picker choices comfortably tappable', async () => {
    const user = userEvent.setup();
    render(
      <>
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="outline">Open actions</Button></DropdownMenuTrigger>
          <DropdownMenuContent><DropdownMenuItem>Archive record</DropdownMenuItem></DropdownMenuContent>
        </DropdownMenu>
        <Select>
          <SelectTrigger aria-label="Store"><SelectValue placeholder="Choose a store" /></SelectTrigger>
          <SelectContent><SelectItem value="main">Main store</SelectItem></SelectContent>
        </Select>
      </>,
    );

    await user.click(screen.getByRole('button', { name: 'Open actions' }));
    const menuItem = await screen.findByRole('menuitem', { name: 'Archive record' });
    // Compact (~36px) rows at every width — no forced 44px mobile minimum.
    expect(menuItem).toHaveClass('py-2');
    expect(menuItem).not.toHaveClass('min-h-11');
    await user.click(menuItem);

    await user.click(screen.getByRole('combobox', { name: 'Store' }));
    const option = await screen.findByRole('option', { name: 'Main store' });
    expect(option).toHaveClass('py-2');
    expect(option).not.toHaveClass('min-h-11');
  });

  it('keeps inputs and select triggers at the standard 40px / 36px heights on phones too', () => {
    render(
      <>
        <Input aria-label="Search" />
        <Select value="all">
          <SelectTrigger aria-label="Status"><SelectValue /></SelectTrigger>
        </Select>
        <Select value="all">
          <SelectTrigger aria-label="Density" size="sm"><SelectValue /></SelectTrigger>
        </Select>
      </>,
    );

    const input = screen.getByRole('textbox', { name: 'Search' });
    expect(input).toHaveClass('h-10');
    expect(input).not.toHaveClass('min-h-11');

    const trigger = screen.getByRole('combobox', { name: 'Status' });
    expect(trigger).toHaveClass('data-[size=default]:h-10');
    expect(trigger).not.toHaveClass('min-h-11');

    const smallTrigger = screen.getByRole('combobox', { name: 'Density' });
    expect(smallTrigger).toHaveClass('data-[size=sm]:h-9');
    expect(smallTrigger).not.toHaveClass('min-h-11');
  });
});
