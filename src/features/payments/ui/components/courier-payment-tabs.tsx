'use client';

import * as React from 'react';

import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useTabQueryParam } from '@/lib/use-tab-query-param';

/**
 * The courier payment reconciliation tabs (matched / removed / unmatched).
 *
 * A client wrapper because the tab selection is URL-persistent: the active tab
 * lives in `?tab=…` and switching replaces the current history entry instead of
 * pushing one. All three panels are built by the server page and arrive here as
 * ready-made nodes — this component owns nothing but which one is visible, so
 * no server logic or data fetching moved to the client. A URL naming a tab
 * that does not exist (there are always exactly three) falls back to Matched.
 */
export function CourierPaymentTabs({
  matched,
  removed,
  unmatched,
  matchedCount,
  removedCount,
  unmatchedCount,
}: {
  matched: React.ReactNode;
  removed: React.ReactNode;
  unmatched: React.ReactNode;
  matchedCount: number;
  removedCount: number;
  unmatchedCount: number;
}) {
  const { value, setValue } = useTabQueryParam({ values: ['matched', 'removed', 'unmatched'], fallback: 'matched' });

  return (
    <Tabs id="match" value={value} onValueChange={setValue} className="space-y-3">
      <TabsList aria-label="Courier payment orders">
        <TabsTrigger value="matched">Matched ({matchedCount})</TabsTrigger>
        <TabsTrigger value="removed">Removed ({removedCount})</TabsTrigger>
        <TabsTrigger value="unmatched">Unmatched ({unmatchedCount})</TabsTrigger>
      </TabsList>

      <TabsContent value="matched">{matched}</TabsContent>
      <TabsContent value="removed">{removed}</TabsContent>
      <TabsContent value="unmatched">{unmatched}</TabsContent>
    </Tabs>
  );
}
