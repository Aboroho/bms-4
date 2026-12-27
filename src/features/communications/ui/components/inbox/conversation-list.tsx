'use client';

import * as React from 'react';
import { Search } from 'lucide-react';
import type { InboxConversationItem } from '../../../shared';
import { PLATFORM_SHORT_LABELS } from '../../../shared';
import { PlatformIcon } from '../chat/platform-icon';
import { formatDateTime } from '@/lib/dates';

/**
 * The conversation list: identity, platform badge, message preview, latest
 * activity and unread badge — with search and store/platform/unread filters.
 * Rows are large touch targets; nothing scrolls horizontally.
 */

export type InboxFilterState = {
  search: string;
  storeId: string;
  platform: string;
  accountId: string;
  unreadOnly: boolean;
};

export function ConversationList({
  items,
  selectedId,
  onSelect,
  filters,
  onFiltersChange,
  stores,
  accounts,
  loading,
}: {
  items: InboxConversationItem[];
  selectedId: string | null;
  onSelect: (conversationId: string) => void;
  filters: InboxFilterState;
  onFiltersChange: (next: InboxFilterState) => void;
  stores: Array<{ id: string; name: string }>;
  accounts: Array<{ id: string; displayName: string; platform: string; storeId: string }>;
  loading: boolean;
}) {
  const [searchDraft, setSearchDraft] = React.useState(filters.search);
  React.useEffect(() => setSearchDraft(filters.search), [filters.search]);
  // Debounced search so typing does not hammer the database.
  React.useEffect(() => {
    const timer = setTimeout(() => {
      if (searchDraft !== filters.search) onFiltersChange({ ...filters, search: searchDraft });
    }, 350);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchDraft]);

  /*
   * Row-scroll restoration: only the rows region scrolls (the page, search and
   * filters stay fixed). The offset survives opening/closing a chat — and a
   * remount across the breakpoint — via sessionStorage, so returning from a
   * conversation lands back on the same row.
   */
  const scrollRef = React.useRef<HTMLDivElement | null>(null);
  const scrollStorageKey = 'bms-inbox-list-scroll';
  React.useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    try {
      const saved = Number(window.sessionStorage.getItem(scrollStorageKey));
      if (Number.isFinite(saved) && saved > 0) element.scrollTop = saved;
    } catch {
      /* storage unavailable — no restoration */
    }
    // Restore once on mount only.
  }, []);
  const handleRowsScroll = () => {
    const element = scrollRef.current;
    if (!element) return;
    try {
      window.sessionStorage.setItem(scrollStorageKey, String(element.scrollTop));
    } catch {
      /* ignore */
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden" data-conversation-list>
      <div className="shrink-0 space-y-2 border-b p-2.5">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input
            type="search"
            value={searchDraft}
            onChange={(event) => setSearchDraft(event.target.value)}
            placeholder="Search name, username, message…"
            className="w-full rounded-md border bg-background py-2 pl-8 pr-2 text-sm"
            aria-label="Search conversations"
          />
        </div>
        <div className="flex flex-wrap gap-1.5">
          {stores.length > 1 ? (
            <select
              value={filters.storeId}
              onChange={(event) => onFiltersChange({ ...filters, storeId: event.target.value, accountId: '' })}
              className="min-h-9 min-w-0 flex-1 rounded-md border bg-background px-2 text-xs"
              aria-label="Filter by store"
            >
              <option value="">All stores</option>
              {stores.map((store) => (
                <option key={store.id} value={store.id}>
                  {store.name}
                </option>
              ))}
            </select>
          ) : null}
          <select
            value={filters.platform}
            onChange={(event) => onFiltersChange({ ...filters, platform: event.target.value, accountId: '' })}
            className="min-h-9 min-w-0 flex-1 rounded-md border bg-background px-2 text-xs"
            aria-label="Filter by platform"
          >
            <option value="">All platforms</option>
            <option value="MESSENGER">Messenger</option>
            <option value="INSTAGRAM">Instagram</option>
            <option value="WHATSAPP">WhatsApp</option>
          </select>
          <select
            value={filters.accountId}
            onChange={(event) => onFiltersChange({ ...filters, accountId: event.target.value })}
            className="min-h-9 min-w-0 flex-1 rounded-md border bg-background px-2 text-xs"
            aria-label="Filter by connected account"
          >
            <option value="">All accounts</option>
            {accounts
              .filter((account) => (!filters.storeId || account.storeId === filters.storeId) && (!filters.platform || account.platform === filters.platform))
              .map((account) => (
                <option key={account.id} value={account.id}>
                  {account.displayName}
                </option>
              ))}
          </select>
          <button
            type="button"
            onClick={() => onFiltersChange({ ...filters, unreadOnly: !filters.unreadOnly })}
            aria-pressed={filters.unreadOnly}
            className={`min-h-9 rounded-md border px-2.5 text-xs font-medium ${filters.unreadOnly ? 'bg-primary text-primary-foreground' : 'bg-background text-muted-foreground'}`}
          >
            Unread
          </button>
        </div>
      </div>
      <div
        ref={scrollRef}
        onScroll={handleRowsScroll}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
        data-conversation-list-scroll
      >
        {loading && items.length === 0 ? (
          <p className="p-4 text-center text-sm text-muted-foreground">Loading conversations…</p>
        ) : items.length === 0 ? (
          <div className="p-6 text-center text-sm text-muted-foreground" data-inbox-empty>
            <p className="font-medium text-foreground">No conversations found</p>
            <p className="mt-1 text-xs">
              Conversations appear here when customers message your connected Messenger, Instagram or WhatsApp accounts and the webhook captures them.
            </p>
          </div>
        ) : (
          <ul>
            {items.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => onSelect(item.id)}
                  data-inbox-conversation={item.id}
                  className={`block w-full border-b px-3 py-2.5 text-left hover:bg-muted/50 ${selectedId === item.id ? 'bg-muted/70' : ''}`}
                >
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="min-w-0 truncate text-sm font-medium">
                      {item.customerName ?? item.identityName ?? item.identityUsername ?? item.externalUserId}
                    </span>
                    <span className="shrink-0 text-[10px] text-muted-foreground">
                      {item.lastMessageAt ? formatDateTime(item.lastMessageAt) : ''}
                    </span>
                  </span>
                  <span className="mt-0.5 flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate text-xs text-muted-foreground">
                      {item.lastMessagePreview ?? 'No messages yet'}
                    </span>
                    {item.unreadCount > 0 ? (
                      <span
                        className="inline-flex min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1.5 py-0.5 text-[10px] font-semibold text-primary-foreground"
                        data-unread-badge={item.unreadCount}
                      >
                        {item.unreadCount > 99 ? '99+' : item.unreadCount}
                      </span>
                    ) : null}
                  </span>
                  <span className="mt-1 flex flex-wrap items-center gap-1 text-[10px] text-muted-foreground">
                    <PlatformIcon platform={item.platform} className="size-3.5 shrink-0" />
                    <span className="font-medium">{PLATFORM_SHORT_LABELS[item.platform]}</span>
                    <span className="truncate">{item.accountDisplayName}</span>
                    <span className="truncate">· {item.storeName}</span>
                    {!item.accountConnected ? <span className="font-medium text-destructive">· disconnected</span> : null}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
