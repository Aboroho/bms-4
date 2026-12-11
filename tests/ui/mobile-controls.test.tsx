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
  it('keeps text, small and icon buttons at thumb-friendly sizes below tablet', () => {
    render(
      <>
        <Button>Save</Button>
        <Button size="sm" variant="outline">Cancel</Button>
        <Button size="icon" aria-label="Open menu">menu</Button>
      </>,
    );

    for (const name of ['Save', 'Cancel', 'Open menu']) {
      expect(screen.getByRole('button', { name })).toHaveClass('min-h-11', 'md:min-h-0');
    }
    expect(screen.getByRole('button', { name: 'Open menu' })).toHaveAttribute('data-size', 'icon');
    expect(screen.getByRole('button', { name: 'Open menu' })).toHaveClass('min-w-11', 'md:min-w-0');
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
    expect(menuItem).toHaveClass('min-h-11', 'md:min-h-0');
    await user.click(menuItem);

    await user.click(screen.getByRole('combobox', { name: 'Store' }));
    expect(await screen.findByRole('option', { name: 'Main store' })).toHaveClass('min-h-11', 'md:min-h-0');
  });

  it('gives form fields a larger mobile hit area without changing desktop sizing', () => {
    render(
      <>
        <Input aria-label="Search" />
        <Select value="all">
          <SelectTrigger aria-label="Status"><SelectValue /></SelectTrigger>
        </Select>
      </>,
    );

    expect(screen.getByRole('textbox', { name: 'Search' })).toHaveClass('min-h-11', 'md:min-h-0');
    expect(screen.getByRole('combobox', { name: 'Status' })).toHaveClass('min-h-11', 'md:min-h-0');
  });
});
