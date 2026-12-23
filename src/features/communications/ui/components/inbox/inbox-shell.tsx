'use client';

import * as React from 'react';
import { ArrowLeft } from 'lucide-react';
import type { ChatMessageView, ChatSendState, ConversationContextView, InboxConversationItem } from '../../../shared';
import { ConversationList, type InboxFilterState } from './conversation-list';
import { ChatPanel } from '../chat/chat-panel';
import { ConversationContextPanel } from '../chat/conversation-context-panel';

/**
 * The responsive inbox.
 *
 * Desktop: three panels — conversation list | active chat | customer/order
 * context. Phone: a dedicated full-screen experience, not a squeezed desktop
 * layout — the list fills the screen, selecting a conversation slides the
 * chat in horizontally over it, and back slides it out again. Transitions are
 * a lightweight CSS transform that honours prefers-reduced-motion
 * (motion-reduce:transition-none). Only ONE chat panel is ever mounted, so
 * polling never runs twice.
 */

const LIST_REFRESH_MS = 45_000; // 30–60s band from the spec

export type SelectedConversation = {
  context: ConversationContextView;
  messages: ChatMessageView[];
  hasOlderLocally: boolean;
  sendState: ChatSendState;
};

function useIsMobile(): boolean {
  const [isMobile, setIsMobile] = React.useState(false);
  React.useEffect(() => {
    const query = window.matchMedia('(max-width: 1023px)');
    const update = () => setIsMobile(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return isMobile;
}

export function InboxShell({
  initialItems,
  initialStores,
  initialAccounts,
  initialSelected,
}: {
  initialItems: InboxConversationItem[];
  initialStores: Array<{ id: string; name: string }>;
  initialAccounts: Array<{ id: string; displayName: string; platform: string; storeId: string }>;
  initialSelected: SelectedConversation | null;
}) {
  const isMobile = useIsMobile();
  const [items, setItems] = React.useState<InboxConversationItem[]>(initialItems);
  const [stores] = React.useState(initialStores);
  const [accounts] = React.useState(initialAccounts);
  const [filters, setFilters] = React.useState<InboxFilterState>({ search: '', storeId: '', platform: '', accountId: '', unreadOnly: false });
  const [listLoading, setListLoading] = React.useState(false);
  const [selected, setSelected] = React.useState<SelectedConversation | null>(initialSelected);
  const [selectionLoading, setSelectionLoading] = React.useState(false);
  const [mobilePane, setMobilePane] = React.useState<'list' | 'chat'>(initialSelected ? 'chat' : 'list');
  const listRequestSeq = React.useRef(0);
  const selectionRequestSeq = React.useRef(0);

  const loadList = React.useCallback(async (currentFilters: InboxFilterState) => {
    const seq = ++listRequestSeq.current;
    setListLoading(true);
    try {
      const params = new URLSearchParams();
      if (currentFilters.search) params.set('search', currentFilters.search);
      if (currentFilters.storeId) params.set('storeId', currentFilters.storeId);
      if (currentFilters.platform) params.set('platform', currentFilters.platform);
      if (currentFilters.accountId) params.set('accountId', currentFilters.accountId);
      if (currentFilters.unreadOnly) params.set('unreadOnly', '1');
      const response = await fetch(`/api/communications/inbox?${params.toString()}`, { cache: 'no-store' });
      if (!response.ok) return;
      const body = (await response.json()) as { ok: boolean; items: InboxConversationItem[] };
      if (seq !== listRequestSeq.current) return; // stale response — a newer request won
      setItems(body.items ?? []);
    } catch {
      // keep current list; the next refresh retries
    } finally {
      if (seq === listRequestSeq.current) setListLoading(false);
    }
  }, []);

  // Filter changes reload the list.
  React.useEffect(() => {
    void loadList(filters);
  }, [filters, loadList]);

  // Periodic list refresh (~45s) while the tab is visible — DB only.
  React.useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void loadList(filters);
    }, LIST_REFRESH_MS);
    return () => clearInterval(timer);
  }, [filters, loadList]);

  const selectConversation = React.useCallback(async (conversationId: string) => {
    const seq = ++selectionRequestSeq.current;
    setSelectionLoading(true);
    try {
      const response = await fetch(`/api/communications/conversations/${conversationId}/messages`, { cache: 'no-store' });
      if (!response.ok) return;
      const body = (await response.json()) as {
        ok: boolean;
        messages: ChatMessageView[];
        hasOlderLocally: boolean;
        context: ConversationContextView | null;
        sendState: ChatSendState | null;
      };
      if (seq !== selectionRequestSeq.current || !body.context || !body.sendState) return;
      setSelected({
        context: body.context,
        messages: body.messages ?? [],
        hasOlderLocally: body.hasOlderLocally,
        sendState: body.sendState,
      });
      // Reflect the selection in the URL without a navigation (deep-linkable).
      const url = new URL(window.location.href);
      url.searchParams.set('c', conversationId);
      window.history.replaceState(null, '', url.toString());
      setMobilePane('chat');
    } finally {
      if (seq === selectionRequestSeq.current) setSelectionLoading(false);
    }
  }, []);

  const backToList = React.useCallback(() => {
    setMobilePane('list');
    const url = new URL(window.location.href);
    url.searchParams.delete('c');
    window.history.replaceState(null, '', url.toString());
  }, []);

  const onChatActivity = React.useCallback(() => {
    void loadList(filters);
  }, [filters, loadList]);

  const list = (
    <ConversationList
      items={items}
      selectedId={selected?.context.id ?? null}
      onSelect={selectConversation}
      filters={filters}
      onFiltersChange={setFilters}
      stores={stores}
      accounts={accounts}
      loading={listLoading}
    />
  );

  const chat = selected ? (
    <ChatPanel
      context={selected.context}
      initialMessages={selected.messages}
      initialHasOlderLocally={selected.hasOlderLocally}
      initialSendState={selected.sendState}
      onActivity={onChatActivity}
    />
  ) : (
    <div className="flex h-full flex-col items-center justify-center gap-1 p-6 text-center text-sm text-muted-foreground">
      <p className="font-medium text-foreground">Select a conversation</p>
      <p className="text-xs">Choose a conversation from the list to read and reply.</p>
    </div>
  );

  if (!isMobile) {
    return (
      <div className="grid h-[calc(100dvh-8.5rem)] min-h-[420px] grid-cols-[minmax(240px,300px)_minmax(0,1fr)_minmax(220px,280px)] overflow-hidden rounded-lg border bg-card" data-inbox-desktop>
        <div className="min-h-0 border-r">{list}</div>
        <div className="min-h-0">{selectionLoading ? <p className="p-4 text-sm text-muted-foreground">Opening conversation…</p> : chat}</div>
        <div className="min-h-0 overflow-y-auto border-l">
          {selected ? <ConversationContextPanel context={selected.context} /> : null}
        </div>
      </div>
    );
  }

  // Mobile: full-screen master-detail with a horizontal slide transition.
  return (
    <div className="relative h-[calc(100dvh-7.5rem)] min-h-[420px] overflow-hidden rounded-lg border bg-card" data-inbox-mobile>
      <div
        className={`absolute inset-0 transition-transform duration-200 ease-out motion-reduce:transition-none ${
          mobilePane === 'chat' ? '-translate-x-full' : 'translate-x-0'
        }`}
        aria-hidden={mobilePane === 'chat'}
      >
        {list}
      </div>
      <div
        className={`absolute inset-0 flex transform-gpu flex-col bg-card transition-transform duration-200 ease-out motion-reduce:transition-none ${
          mobilePane === 'chat' ? 'translate-x-0' : 'translate-x-full'
        }`}
        aria-hidden={mobilePane !== 'chat'}
      >
        <div className="flex items-center gap-2 border-b px-2 py-1.5">
          <button
            type="button"
            onClick={backToList}
            className="inline-flex min-h-10 min-w-10 items-center justify-center rounded-md hover:bg-muted"
            aria-label="Back to conversation list"
            data-inbox-back
          >
            <ArrowLeft className="size-4" aria-hidden />
          </button>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold">
              {selected ? (selected.context.identityName ?? selected.context.identityUsername ?? selected.context.externalUserId) : ''}
            </p>
            <p className="truncate text-[11px] text-muted-foreground">
              {selected ? `${selected.context.accountDisplayName} · ${selected.context.storeName}` : ''}
            </p>
          </div>
        </div>
        <div className="min-h-0 flex-1">{selectionLoading ? <p className="p-4 text-sm text-muted-foreground">Opening conversation…</p> : chat}</div>
      </div>
    </div>
  );
}
