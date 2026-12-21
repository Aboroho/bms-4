'use client';

import * as React from 'react';
import type { ReactNode } from 'react';
import { ListFilter } from 'lucide-react';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

/**
 * Section wrapper for the order-detail panels.
 *
 * A seven-item tab strip cannot scroll on a phone without hiding four sections
 * off the right edge, and nothing on screen says the others exist. Small screens
 * get a labelled section picker instead; from `sm` up the strip fits and stays.
 *
 * The panels themselves are rendered on the server and passed in as nodes, so
 * this component owns nothing but which section is visible.
 */
export function OrderDetailTabsShell({
  sections,
  panels,
}: {
  sections: Array<{ value: string; label: string }>;
  panels: Record<string, ReactNode>;
}) {
  const [section, setSection] = React.useState(sections[0]?.value ?? '');

  return (
    <Tabs value={section} onValueChange={setSection} className="w-full space-y-4">
      <div className="sm:hidden">
        <label htmlFor="order-detail-section" className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <ListFilter className="size-3.5" aria-hidden="true" />
          Showing section
        </label>
        <Select value={section} onValueChange={setSection}>
          <SelectTrigger id="order-detail-section" className="w-full text-sm font-medium" aria-label="Choose an order section">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {sections.map((entry) => (
              <SelectItem key={entry.value} value={entry.value}>
                {entry.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <TabsList className="hidden h-auto w-full flex-wrap justify-start gap-1 sm:flex">
        {sections.map((entry) => (
          <TabsTrigger key={entry.value} value={entry.value} className="flex-none">
            {entry.label}
          </TabsTrigger>
        ))}
      </TabsList>

      {sections.map((entry) => (
        <React.Fragment key={entry.value}>{panels[entry.value]}</React.Fragment>
      ))}
    </Tabs>
  );
}
