'use client';

import * as React from 'react';
import { Check, ChevronsUpDown, PackageOpen, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { cn } from '@/lib/utils';

/**
 * One rack option in the searchable selector. `hint` is extra context shown
 * next to the rack number — rack-out uses it for the quantity still sitting
 * in that rack — and it is deliberately NOT searchable: typing "30" must
 * find Rack 30, not every rack that happens to hold 30 units.
 */
export type RackSelectOption = {
  id: string;
  number: number;
  hint?: string | null;
  disabled?: boolean;
};

/**
 * The searchable rack selector used by every rack field in the inventory
 * module (rack-in target, rack-out source, transfer Rack A/Rack B).
 *
 * A store with dozens or hundreds of racks made a native `<select>` a
 * scrolling exercise — this replaces it with the app's standard
 * Popover + Command combobox (the same pattern the district/upazila pickers
 * use): type a rack number to filter, pick with mouse/touch/keyboard, see
 * the selection on the trigger, and clear it when the workflow allows
 * changing the choice. The panel opens pinned below the field with a fixed
 * height and internal scrolling, so a long rack list and the on-screen
 * keyboard cannot push it off the phone screen.
 *
 * Business rules live with the callers: the selector never decides what is
 * selectable — it renders the options it is given (rack-out passes only
 * racks that hold the stock item, rack transfer excludes the other side's
 * rack) and reports the chosen id back unchanged.
 */
export function RackSelect({
  id,
  value,
  onChange,
  options,
  disabled = false,
  loading = false,
  placeholder = 'Select a rack…',
  searchPlaceholder = 'Search rack number…',
  emptyMessage = 'No rack matches that number.',
  ariaLabel,
  'data-testid': dataTestId,
}: {
  id?: string;
  value: string;
  onChange: (rackId: string) => void;
  options: RackSelectOption[];
  disabled?: boolean;
  /** True while the caller is fetching/refreshing the rack list. */
  loading?: boolean;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyMessage?: string;
  ariaLabel?: string;
  'data-testid'?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const selected = options.find((option) => option.id === value) ?? null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-label={ariaLabel}
          disabled={disabled}
          data-testid={dataTestId}
          className={cn(
            'h-10 w-full justify-between px-3 font-normal',
            // The native select showed muted "Select a rack…" text; mirror that.
            !selected && 'text-muted-foreground',
          )}
        >
          <span className="flex min-w-0 items-center gap-2">
            <PackageOpen className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 flex-1 truncate text-left">
              {loading ? 'Loading racks…' : selected ? `Rack ${selected.number}` : placeholder}
            </span>
          </span>
          <ChevronsUpDown className="size-4 shrink-0 opacity-50" aria-hidden />
        </Button>
      </PopoverTrigger>
      {/*
        Always opens directly below the field (side pinned to bottom, no
        collision flipping), with the trigger's width clamped to the viewport.
        The fixed panel height keeps the list scrolling internally — the page
        behind never scrolls and the on-screen keyboard cannot push it away.
      */}
      <PopoverContent
        side="bottom"
        align="start"
        sideOffset={4}
        avoidCollisions={false}
        collisionPadding={8}
        className="flex h-[320px] w-(--radix-popover-trigger-width) min-w-[min(280px,calc(100vw-1.5rem))] flex-col overflow-hidden overscroll-contain p-0"
      >
        <Command
          filter={(itemValue, search) => {
            // Case-insensitive substring match on the displayed identifier.
            // "205", "rack 205" and "RACK" all find Rack 205; an empty search
            // shows everything.
            const needle = search.trim().toLowerCase();
            if (!needle) return 1;
            return itemValue.toLowerCase().includes(needle) ? 1 : 0;
          }}
        >
          <CommandInput placeholder={searchPlaceholder} aria-label={ariaLabel ?? 'Search racks'} />
          <CommandList className="min-h-0 flex-1">
            <CommandEmpty>{emptyMessage}</CommandEmpty>
            <CommandGroup>
              {/*
                Clearing is offered only while a rack is selected, and only as
                a list action — the trigger is a single button, so there is no
                nested interactive element to fight over.
              */}
              {selected ? (
                <CommandItem
                  value="clear-selection"
                  keywords={['clear', 'remove', 'none']}
                  onSelect={() => {
                    onChange('');
                    setOpen(false);
                  }}
                  data-testid="rack-select-clear"
                  className="text-muted-foreground"
                >
                  <X className="size-4" aria-hidden />
                  Clear selection
                </CommandItem>
              ) : null}
              {options.map((option) => (
                <CommandItem
                  key={option.id}
                  value={`Rack ${option.number}`}
                  onSelect={() => {
                    onChange(option.id);
                    setOpen(false);
                  }}
                  disabled={option.disabled}
                  data-testid={`rack-option-${option.number}`}
                  className="items-center justify-between"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Check className={cn('size-4', option.id === value ? 'opacity-100' : 'opacity-0')} aria-hidden />
                    <span className="truncate">Rack {option.number}</span>
                  </span>
                  {option.hint ? <span className="ml-2 shrink-0 text-xs tabular-nums text-muted-foreground">{option.hint}</span> : null}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
