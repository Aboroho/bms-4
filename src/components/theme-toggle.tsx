'use client';

import * as React from 'react';
import { useTheme } from 'next-themes';
import { Check, Monitor, Moon, Sun } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';

/**
 * The three appearance choices as plain menu items.
 *
 * Below `sm` the top bar has no room for its own icon button once the brand,
 * search, notifications and account are in place, so the phone header drops the
 * icon and the account menu keeps the same choices one tap away.
 */
export function ThemeOptions({ onSelect }: { onSelect?: () => void }) {
  const { theme, setTheme } = useTheme();
  const [mounted, setMounted] = React.useState(false);
  React.useEffect(() => setMounted(true), []);

  const options = [
    { value: 'light', label: 'Light', icon: Sun },
    { value: 'dark', label: 'Dark', icon: Moon },
    { value: 'system', label: 'System', icon: Monitor },
  ];

  return (
    <>
      {options.map((option) => (
        <DropdownMenuItem
          key={option.value}
          onSelect={() => {
            setTheme(option.value);
            onSelect?.();
          }}
          className="justify-between"
        >
          <span className="flex items-center gap-2">
            <option.icon className="size-4" />
            {option.label}
          </span>
          {mounted && theme === option.value ? <Check className="size-4" /> : null}
        </DropdownMenuItem>
      ))}
    </>
  );
}

export function ThemeToggle({ compact = false }: { compact?: boolean }) {
  const { theme, setTheme } = useTheme();
  const [mounted, setMounted] = React.useState(false);
  React.useEffect(() => setMounted(true), []);

  const options = [
    { value: 'light', label: 'Light', icon: Sun },
    { value: 'dark', label: 'Dark', icon: Moon },
    { value: 'system', label: 'System', icon: Monitor },
  ];

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="Change appearance" className="text-muted-foreground">
          {!mounted ? <Monitor className="size-4" /> : theme === 'dark' ? <Moon className="size-4" /> : theme === 'light' ? <Sun className="size-4" /> : <Monitor className="size-4" />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-40">
        {options.map((option) => (
          <DropdownMenuItem key={option.value} onClick={() => setTheme(option.value)} className="justify-between">
            <span className="flex items-center gap-2">
              <option.icon className="size-4" />
              {option.label}
            </span>
            {mounted && theme === option.value ? <Check className="size-4" /> : null}
          </DropdownMenuItem>
        ))}
        {compact ? null : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
