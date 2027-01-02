'use client';

import * as React from 'react';
import { Check, ChevronsUpDown, MapPin, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { DISTRICTS, DIVISIONS, canonicalDistrict, findDistrict, searchAliasesForDistrict } from '@/lib/geo/bd-locations';
import { areaOptionsForDistrict } from '@/lib/geo/bd-areas';
import { cn } from '@/lib/utils';

const BY_DIVISION = DISTRICTS.reduce<Record<string, typeof DISTRICTS>>((groups, district) => {
  (groups[district.division] ??= []).push(district);
  return groups;
}, {});

/**
 * One-shot native scroll fallback used when a picker opens: keeps the FIELD
 * reachable above the on-screen keyboard. The browser already scrolls the
 * focused search input into the visible viewport when the keyboard opens,
 * and Radix keeps the portalled panel anchored directly below the trigger
 * as the page scrolls; this covers browsers that leave the trigger itself
 * behind the keyboard. Best-effort only — no timers, no animation loop.
 */
function scrollTriggerIntoView(trigger: HTMLElement | null) {
  if (!trigger || typeof trigger.scrollIntoView !== 'function') return;
  try {
    trigger.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  } catch {
    // Best-effort visibility fallback only.
  }
}

/**
 * District picker: search across all 64 districts by their own English or
 * Bengali names (plus known alternate spellings), grouped by division, with
 * the upazila count as a reminder that the next field is real. The division
 * is only a visual group heading — it is NOT part of the searchable text, so
 * searching a division name matches a district of that name (e.g. "Rajshahi"
 * finds Rajshahi district), never every district in the division.
 *
 * A free-typed value that is not one of the 64 is preserved as an option so an
 * old record still displays and can be corrected, rather than silently cleared.
 */
export function DistrictSelect({
  id,
  value,
  onChange,
  disabled,
  invalid,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  invalid?: boolean;
}) {
  const [open, setOpen] = React.useState(false);
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (nextOpen) {
      requestAnimationFrame(() => scrollTriggerIntoView(triggerRef.current));
    }
  };
  const canonical = canonicalDistrict(value);
  const known = Boolean(findDistrict(value));

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          ref={triggerRef}
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-invalid={invalid}
          disabled={disabled}
          data-field={id}
          className={cn('w-full justify-between font-normal', !canonical && 'text-muted-foreground', invalid && 'border-destructive')}
        >
          <span className="flex min-w-0 items-center gap-2">
            <MapPin className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 flex-1 break-words">{canonical || 'Choose district'}</span>
            {canonical && findDistrict(value) ? (
              <span className="break-words text-xs text-muted-foreground">{findDistrict(value)?.division}</span>
            ) : null}
          </span>
          <ChevronsUpDown className="size-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      {/*
        Always opens directly below the field: side is pinned to bottom and
        collision flipping is disabled, so scroll position or a short space
        below the field can never flip it above. The panel has a FIXED height
        (h-[320px]) independent of the space below the trigger and of the
        visual viewport: the search header keeps its fixed h-10 height and
        the option list takes the remaining fixed space, scrolling internally
        (overscroll-contained, so the page behind never scrolls). When the
        keyboard opens the PAGE moves the field up instead — Radix keeps the
        panel anchored directly below the trigger. Width follows the trigger,
        clamped to the viewport.
      */}
      <PopoverContent
        side="bottom"
        align="start"
        sideOffset={4}
        avoidCollisions={false}
        collisionPadding={8}
        className="flex h-[320px] overscroll-contain w-(--radix-popover-trigger-width) min-w-[min(280px,calc(100vw-1.5rem))] flex-col overflow-hidden p-0"
      >
        <Command
          // Search matches the district's own names only: English, Bengali and
          // known alternate spellings (see the item value below). Typing
          // "বগুড়া" finds Bogura by its Bengali name; typing "rajshahi" finds
          // Rajshahi district by its English name — not every Rajshahi
          // Division district via the group heading.
          filter={(itemValue, search) => {
            const haystack = itemValue.toLowerCase();
            const needle = search.trim().toLowerCase();
            if (!needle) return 1;
            return haystack.includes(needle) ? 1 : 0;
          }}
        >
          <CommandInput autoFocus placeholder="Search district — English or বাংলা" />
          <CommandList className="max-h-none min-h-0 flex-1 overscroll-contain">
            <CommandEmpty>No district matches. Check the spelling.</CommandEmpty>
            {!known && canonical ? (
              <CommandGroup heading="Current value">
                <CommandItem value={`unknown-${canonical}`} onSelect={() => { onChange(canonical); setOpen(false); }}>
                  <Check className="size-4 opacity-60" />
                  {canonical} <span className="text-xs text-muted-foreground">— not in the district list</span>
                </CommandItem>
              </CommandGroup>
            ) : null}
            {DIVISIONS.filter((division) => BY_DIVISION[division]?.length).map((division) => (
              <CommandGroup key={division} heading={division}>
                {BY_DIVISION[division]
                  .slice()
                  .sort((a, b) => a.en.localeCompare(b.en))
                  .map((district) => (
                    <CommandItem
                      key={district.en}
                      // Searchable text is the district itself: English name,
                      // Bengali name and alternate spellings. The division is
                      // deliberately excluded — it is only the group heading.
                      // The Bengali name is indexed in both its composed and
                      // decomposed forms: the reference data uses precomposed
                      // য়/ড় while Bengali keyboards commonly type য+় / ড+়.
                      value={[district.en, district.bn, district.bn.normalize('NFD'), ...searchAliasesForDistrict(district.en)].join(' ')}
                      onSelect={() => {
                        onChange(district.en);
                        setOpen(false);
                      }}
                      className="flex items-center justify-between gap-2"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <Check className={cn('size-4 shrink-0', district.en === canonical ? 'opacity-100' : 'opacity-0')} />
                        <span className="break-words">{district.en}</span>
                        <span className="break-words text-xs text-muted-foreground">{district.bn}</span>
                      </span>
                      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{district.upazilas.length}</span>
                    </CommandItem>
                  ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/**
 * Area/Thana picker, limited to the chosen district.
 *
 * ONE field for both layers of "where in the district":
 *  - the district's OFFICIAL upazilas/thanas (from the reference data), and
 *  - CURATED delivery areas — city thanas, well-known neighbourhoods, zones
 *    and numbered sectors people actually write (Uttara, Mirpur 10,
 *    Bashundhara R/A, Agrabad…). Each row carries a small type chip
 *    (Upazila / Thana / Area / Sector) so the two layers stay distinguishable
 *    without a second field.
 *
 * Optional by design — a courier needs the district, and many customers give
 * only that. When the district changes the parent clears this field, so it can
 * never hold an area that belongs to a different district.
 */
export function UpazilaSelect({
  id,
  district,
  value,
  onChange,
}: {
  id: string;
  district: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const options = areaOptionsForDistrict(district);
  const [custom, setCustom] = React.useState('');
  const [searching, setSearching] = React.useState(false);
  // Above the no-district early return below: hooks must run unconditionally.
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const handleSearchingChange = (nextOpen: boolean) => {
    setSearching(nextOpen);
    if (nextOpen) {
      requestAnimationFrame(() => scrollTriggerIntoView(triggerRef.current));
    }
  };
  const query = custom.trim().toLowerCase();
  // Bengali is compared in both composed and decomposed form (see the
  // district picker): keyboards may emit য+় where the data has য়.
  const queryBn = custom.trim().normalize('NFD');
  const matches = query
    ? options.filter(
        (option) =>
          option.en.toLowerCase().includes(query) ||
          (option.bn ?? '').includes(custom.trim()) ||
          (option.bn ?? '').normalize('NFD').includes(queryBn),
      )
    : options;

  if (!district) {
    return (
      <Button id={id} type="button" variant="outline" className="w-full justify-between font-normal text-muted-foreground" disabled>
        Choose a district first
        <ChevronsUpDown className="size-4 opacity-40" />
      </Button>
    );
  }

  // A stored value from an older free-text form ("Sadar") is not one of the
  // district's upazilas. Keep showing it so the record is not silently
  // rewritten, and mark it so the user knows to pick the official name.
  const knownValue = options.find((option) => option.en === value);
  const legacyValue = Boolean(value) && !knownValue;
  // Free-typed "Sadar" almost always means the district's own sadar upazila
  // ("Bogura Sadar"), so offer that exact fix instead of making the user hunt.
  const sadarSuggestion =
    legacyValue && /^sadar$/i.test((value ?? '').trim())
      ? options.find((option) => /\bsadar$/i.test(option.en))
      : undefined;

  return (
    <Popover open={searching} onOpenChange={handleSearchingChange}>
      <PopoverTrigger asChild>
        <Button
          ref={triggerRef}
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={searching}
          data-field={id}
          className={cn('w-full justify-between font-normal', !value && 'text-muted-foreground')}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="min-w-0 break-words">{value || 'Choose area / thana (optional)'}</span>
            {knownValue ? <span className="shrink-0 text-xs text-muted-foreground">{knownValue.bn}</span> : null}
            {legacyValue ? (
              <span className="shrink-0 rounded bg-warning/15 px-1 text-xs font-medium text-warning-foreground" title="Not in this district's area list">
                check
              </span>
            ) : null}
          </span>
          <ChevronsUpDown className="size-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      {/* Same pinned-below placement and FIXED panel height as the district
          picker (see above): this dropdown belongs to the Thana field, never
          flips above it, and keeps its search header + internally scrolling
          list at a stable height whatever the visual viewport does. */}
      <PopoverContent
        side="bottom"
        align="start"
        sideOffset={4}
        avoidCollisions={false}
        collisionPadding={8}
        className="flex h-[320px] overscroll-contain w-(--radix-popover-trigger-width) min-w-[min(240px,calc(100vw-1.5rem))] flex-col overflow-hidden p-0"
      >
        <div className="flex items-center gap-2 border-b px-2.5 py-2">
          <Search className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <Input
            autoFocus
            value={custom}
            onChange={(event) => setCustom(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && matches[0]) {
                event.preventDefault();
                onChange(matches[0].en);
                setSearching(false);
              }
            }}
            placeholder={`Search in ${district}`}
            className="h-6 border-0 bg-transparent px-0 text-sm shadow-none focus-visible:ring-0"
            aria-label={`Search areas in ${district}`}
          />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1">
          <button
            type="button"
            onClick={() => {
              onChange('');
              setSearching(false);
            }}
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-muted-foreground hover:bg-accent"
          >
            <Check className={cn('size-4', value ? 'opacity-0' : 'opacity-100')} />
            Not specified
          </button>
          {legacyValue && !query ? (
            <button
              type="button"
              onClick={() => setSearching(false)}
              className="mb-1 flex w-full items-center gap-2 rounded-md bg-warning/10 px-2 py-1.5 text-left text-sm"
            >
              <Check className="size-4 shrink-0 opacity-100" />
              <span className="min-w-0 flex-1 break-words">{value}</span>
              <span className="shrink-0 text-xs text-warning-foreground">saved — not in the area list</span>
            </button>
          ) : null}
          {sadarSuggestion && !query ? (
            <button
              type="button"
              onClick={() => {
                onChange(sadarSuggestion.en);
                setSearching(false);
              }}
              className="mb-1 flex w-full items-center gap-2 rounded-md bg-primary/10 px-2 py-1.5 text-left text-sm hover:bg-accent"
            >
              <Check className="size-4 shrink-0 opacity-0" />
              <span className="min-w-0 flex-1 break-words">Use {sadarSuggestion.en}</span>
              <span className="shrink-0 text-xs">official name</span>
            </button>
          ) : null}
          {matches.length === 0 ? (
            <p className="px-2 py-3 text-sm text-muted-foreground">No area matches “{custom}”.</p>
          ) : (
            matches.map((option) => (
              <button
                key={option.en}
                type="button"
                onClick={() => {
                  onChange(option.en);
                  setSearching(false);
                  setCustom('');
                }}
                className={cn(
                  'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent',
                  option.en === value && 'bg-accent/60',
                )}
              >
                <Check className={cn('size-4 shrink-0', option.en === value ? 'opacity-100' : 'opacity-0')} />
                <span className="min-w-0 flex-1 break-words">{option.en}</span>
                {option.bn ? <span className="shrink-0 text-xs text-muted-foreground">{option.bn}</span> : null}
                <span className="shrink-0 rounded bg-muted px-1 text-xs text-muted-foreground">{option.typeLabel}</span>
              </button>
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
