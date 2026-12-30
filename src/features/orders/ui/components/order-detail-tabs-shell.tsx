'use client';

import * as React from 'react';
import type { ReactNode } from 'react';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useTabQueryParam } from '@/lib/use-tab-query-param';

/**
 * Section wrapper for the order-detail panels.
 *
 * Seven sections do not fit on a phone, so the strip scrolls sideways instead of
 * wrapping into rows (which hides where one row ends) or falling back to a picker
 * that hid the tabs entirely. The active tab is scrolled into view inside the
 * strip, so the page itself never gains a horizontal scrollbar.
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
  /*
   * The visible section is URL-persistent (`?tab=…`, replaced not pushed) and
   * validated against `sections` — the list the server built AFTER applying
   * permissions and data conditions. A URL naming a section the viewer cannot
   * see therefore falls back to the first available section instead of
   * exposing anything hidden, and switching sections is purely client-side:
   * every panel is passed in already rendered.
   */
  const { value: section, setValue: setSection } = useTabQueryParam({
    values: sections.map((entry) => entry.value),
    fallback: sections[0]?.value ?? '',
  });
  const stripRef = React.useRef<HTMLDivElement>(null);

  // Keep the selected tab in view inside the strip without moving the page.
  React.useEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const active = strip.querySelector<HTMLElement>('[data-state="active"]');
    if (!active) return;
    if (typeof strip.scrollTo !== 'function') return;
    const target = active.offsetLeft - (strip.clientWidth - active.clientWidth) / 2;
    strip.scrollTo({ left: Math.max(0, target), behavior: 'smooth' });
  }, [section]);

  return (
    <Tabs value={section} onValueChange={setSection} className="w-full space-y-4">
      <div ref={stripRef} className="w-full overflow-x-auto pb-1">
        <TabsList className="h-auto w-max min-w-full max-w-none justify-start gap-1 sm:h-9">
          {sections.map((entry) => (
            <TabsTrigger key={entry.value} value={entry.value} className="flex-none">
              {entry.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </div>

      {sections.map((entry) => (
        <React.Fragment key={entry.value}>{panels[entry.value]}</React.Fragment>
      ))}
    </Tabs>
  );
}
