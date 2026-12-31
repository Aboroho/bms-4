'use client';

import * as React from 'react';
import { Check, ChevronDown, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

/**
 * Searchable multi-select dropdown (shadcn Popover + cmdk Command).
 *
 * Search filters the options by name; clicking an option toggles it in the
 * selected set; selected values render as removable chips next to the trigger,
 * so one value can be removed without reopening the dropdown. Keyboard
 * navigation, focus and typeahead come from the Command primitive; the trigger
 * and chips carry accessible labels.
 *
 * Used for attribute-value selection in the product form's variant section.
 */

export type MultiSelectOption = { id: string; label: string };

export function MultiSelect({
  value,
  options,
  onChange,
  placeholder = 'Select…',
  searchPlaceholder = 'Search…',
  emptyMessage = 'No matches found.',
  noOptionsMessage = 'Nothing available yet.',
  ariaLabel,
  className,
  disabled,
}: {
  /** Selected option ids, in selection order. */
  value: string[];
  options: MultiSelectOption[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyMessage?: string;
  noOptionsMessage?: string;
  ariaLabel: string;
  className?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState('');
  const byId = React.useMemo(() => new Map(options.map((option) => [option.id, option] as const)), [options]);
  const selected = value.map((id) => byId.get(id)).filter((option): option is MultiSelectOption => Boolean(option));
  const unknownCount = value.length - selected.length;

  const toggle = (id: string) => {
    onChange(value.includes(id) ? value.filter((entry) => entry !== id) : [...value, id]);
  };

  return (
    <div className={cn('space-y-1.5', className)} data-testid="multi-select">
      <div className="flex flex-wrap items-center gap-1.5">
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button
              type="button"
              role="combobox"
              aria-expanded={open}
              aria-label={ariaLabel}
              aria-haspopup="listbox"
              variant="outline"
              size="sm"
              disabled={disabled}
              className="h-8 min-w-44 flex-1 justify-between px-3 font-normal sm:flex-none"
            >
              <span className={cn('truncate', selected.length === 0 && 'text-muted-foreground')}>
                {selected.length === 0
                  ? placeholder
                  : `${selected.length} selected${unknownCount > 0 ? ` (+${unknownCount} saved)` : ''}`}
              </span>
              <ChevronDown className="ml-2 size-4 shrink-0 opacity-50" />
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-64 p-0" align="start">
            <Command shouldFilter={false}>
              <CommandInput
                placeholder={searchPlaceholder}
                value={query}
                onValueChange={setQuery}
                aria-label={`${ariaLabel} — search`}
              />
              <CommandList>
                {options.length === 0 ? (
                  <div className="px-3 py-4 text-sm text-muted-foreground">{noOptionsMessage}</div>
                ) : (
                  <CommandGroup>
                    {options
                      .filter((option) => option.label.toLowerCase().includes(query.trim().toLowerCase()))
                      .map((option) => {
                        const isSelected = value.includes(option.id);
                        return (
                          <CommandItem
                            key={option.id}
                            value={option.id}
                            onSelect={() => toggle(option.id)}
                            aria-selected={isSelected}
                            role="option"
                          >
                            <Check className={cn('mr-1.5 size-4', isSelected ? 'opacity-100' : 'opacity-0')} />
                            {option.label}
                          </CommandItem>
                        );
                      })}
                  </CommandGroup>
                )}
                {options.length > 0 && query.trim() !== '' && options.every((option) => !option.label.toLowerCase().includes(query.trim().toLowerCase())) ? (
                  <div className="px-3 py-4 text-sm text-muted-foreground" role="status">{emptyMessage}</div>
                ) : null}
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
        {selected.map((option) => (
          <Badge key={option.id} variant="outline" className="gap-1 pr-1 font-normal">
            {option.label}
            <button
              type="button"
              aria-label={`Remove ${option.label}`}
              className="rounded-full p-0.5 hover:bg-accent"
              onClick={() => toggle(option.id)}
              disabled={disabled}
            >
              <X className="size-3" />
            </button>
          </Badge>
        ))}
      </div>
    </div>
  );
}
