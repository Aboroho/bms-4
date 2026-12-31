'use client';

import * as React from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useTabQueryParam } from '@/lib/use-tab-query-param';
import { cn } from '@/lib/utils';

export type DetailTab = { id: string; label: string; content: React.ReactNode };

/**
 * Tab switcher for the product detail page.
 *
 * The same horizontally scrollable tab strip is used at every width. A phone
 * used to get a `Select` instead, on the reasoning that six tab labels cannot
 * fit at 320px without sideways scrolling and a hidden tab is a tab nobody
 * finds — but a select is exactly a hidden tab: it hides every label except
 * the one already chosen, so the shape of the page is invisible. A strip that
 * scrolls sideways shows the current label and the start of its neighbours,
 * which is the familiar, discoverable pattern.
 *
 * The labels stay on one line and only the strip itself scrolls, so the page
 * never overflows horizontally. The selected tab is scrolled into view when it
 * changes, so a tab chosen from a deep link — the Inventory one — is visible
 * rather than off the edge.
 */
export function ProductDetailTabs({ tabs, defaultTab }: { tabs: DetailTab[]; defaultTab?: string }) {
  /*
   * The active tab lives in the URL (`?tab=…`) and is replaced, never pushed:
   * switching tabs must not grow the history stack, while Back after leaving
   * the page restores both the route and the tab the user was on. `defaultTab`
   * (for example the Inventory tab a `?variant=…` deep link opens) is the tab
   * shown when the parameter is missing or invalid; an explicit valid `tab`
   * parameter wins over it. All tab content arrives as props, so a switch is
   * purely client-side — no navigation and no refetch.
   */
  const { value: active, setValue: setActive } = useTabQueryParam({
    values: tabs.map((tab) => tab.id),
    fallback: defaultTab ?? '',
  });
  const listRef = React.useRef<HTMLDivElement | null>(null);

  /*
   * Keep the selected trigger on screen. Called whenever the selection changes,
   * including the initial render, so arriving on `?variant=…` — which opens the
   * Inventory tab — shows that tab rather than a strip scrolled to the start.
   */
  React.useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const trigger = list.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(active)}"]`);
    if (!trigger) return;
    // `nearest` scrolls the strip itself and never the page.
    trigger.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active]);

  if (tabs.length === 0) return null;

  return (
    <Tabs value={active} onValueChange={setActive} className="min-w-0 space-y-3">
      {/*
        `min-w-0` on the wrapper plus `overflow-x-auto` on the list is what
        keeps the sideways scroll inside the strip: without it the list would
        push the whole page wider than the viewport.
      */}
      <div className="min-w-0">
        <TabsList
          ref={listRef}
          data-testid="product-detail-tab-list"
          className={cn(
            'h-auto w-full flex-nowrap justify-start gap-1 overflow-x-auto overflow-y-hidden',
            // A thin scrollbar rather than a hidden one, so it is obvious there
            // are more tabs to the side.
            '[scrollbar-width:thin] [&::-webkit-scrollbar]:h-1.5',
          )}
        >
          {tabs.map((tab) => (
            <TabsTrigger
              key={tab.id}
              value={tab.id}
              data-tab-id={tab.id}
              // One line, never wrapped, never squeezed.
              className="min-h-9 shrink-0 whitespace-nowrap px-3"
            >
              {tab.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      {tabs.map((tab) => (
        <TabsContent key={tab.id} value={tab.id} className="min-w-0 space-y-4">
          {tab.id === active ? tab.content : null}
        </TabsContent>
      ))}
    </Tabs>
  );
}

/** Checkbox column helper for the variant table (bulk selection is md+ only). */
export function VariantSelectCell({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
}) {
  return <Checkbox checked={checked} onCheckedChange={(value) => onChange(value === true)} aria-label={`Select ${label}`} />;
}
