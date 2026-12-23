'use client';

import * as React from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useIsMobile } from '@/components/shared/responsive-dialog';

export type DetailTab = { id: string; label: string; content: React.ReactNode };

/**
 * Tab switcher for the product detail page.
 *
 * On a phone the six tabs are a `Select` — six horizontal tab labels cannot fit
 * at 320 px without sideways scrolling, and a hidden tab is a tab nobody finds.
 * From `sm` up they are ordinary tabs. Only the active panel is rendered, so a
 * long inventory ledger does not sit hidden in the DOM.
 */
export function ProductDetailTabs({ tabs, defaultTab }: { tabs: DetailTab[]; defaultTab?: string }) {
  const isMobile = useIsMobile();
  const [active, setActive] = React.useState(
    defaultTab && tabs.some((tab) => tab.id === defaultTab) ? defaultTab : tabs[0]?.id ?? '',
  );

  if (tabs.length === 0) return null;

  if (isMobile) {
    return (
      <div className="space-y-3">
        <div className="space-y-1">
          <label htmlFor="product-tab-select" className="text-xs font-medium text-muted-foreground">
            Section
          </label>
          <Select value={active} onValueChange={setActive}>
            <SelectTrigger id="product-tab-select" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {tabs.map((tab) => (
                <SelectItem key={tab.id} value={tab.id}>
                  {tab.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {tabs.map((tab) => (
          <div key={tab.id} className={tab.id === active ? 'space-y-4' : 'hidden'}>
            {tab.content}
          </div>
        ))}
      </div>
    );
  }

  return (
    <Tabs value={active} onValueChange={setActive} className="space-y-3">
      <TabsList className="w-full justify-start overflow-x-auto">
        {tabs.map((tab) => (
          <TabsTrigger key={tab.id} value={tab.id}>
            {tab.label}
          </TabsTrigger>
        ))}
      </TabsList>
      {tabs.map((tab) => (
        <TabsContent key={tab.id} value={tab.id} className="space-y-4">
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
