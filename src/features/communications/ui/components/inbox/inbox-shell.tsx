'use client';

import * as React from 'react';
import type { ChatMessageView, ChatSendState, ConversationContextView, InboxConversationItem } from '../../../shared';
import { ConversationList, type InboxFilterState } from './conversation-list';
import { ChatPanel } from '../chat/chat-panel';
import { MobileChatShell } from '../chat/mobile-chat-shell';
import { ConversationContextPanel } from '../chat/conversation-context-panel';
import { useIsMobile } from '../../hooks/use-is-mobile';

/**
 * The responsive inbox.
 *
 * Desktop: three panels — conversation list | active chat | customer/order
 * context, all inside the dashboard chrome.
 *
 * Phone: the list fills the dashboard area as before, but OPENING a
 * conversation mounts `MobileChatShell` — a genuine full-screen fixed
 * surface over the dashboard chrome (Topbar, bottom nav, page padding all
 * hidden), glued to the visual viewport so the composer rides above the
 * keyboard. The list underneath keeps its DOM/scroll/filters untouched, so
 * Back returns to the preserved list state. The chat panel mounts only
 * while its pane is active — polling never runs for a hidden chat, and
 * only ONE panel exists at any time. Selecting a conversation pushes a
 * history entry, so the browser Back button closes the chat on mobile.
 */

const LIST_REFRESH_MS = 45_000; // 30–60s band from the spec

export type SelectedConversation = {
  context: ConversationContextView;
  messages: ChatMessageView[];
  hasOlderLocally: boolean;
  sendState: ChatSendState;
};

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
    // Open the mobile pane immediately so the full-screen shell shows its
    // loading state instead of leaving the list apparently unresponsive.
    setMobilePane('chat');
    try {
      const response = await fetch(`/api/communications/conversations/${conversationId}/messages`, { cache: 'no-store' });
      if (!response.ok) {
        if (seq === selectionRequestSeq.current) setMobilePane('list');
        return;
      }
      const body = (await response.json()) as {
        ok: boolean;
        messages: ChatMessageView[];
        hasOlderLocally: boolean;
        context: ConversationContextView | null;
        sendState: ChatSendState | null;
      };
      if (seq !== selectionRequestSeq.current) return;
      if (!body.context || !body.sendState) {
        setMobilePane('list');
        return;
      }
      setSelected({
        context: body.context,
        messages: body.messages ?? [],
        hasOlderLocally: body.hasOlderLocally,
        sendState: body.sendState,
      });
      // Reflect the selection in the URL (deep-linkable). A pushState entry
      // lets the mobile browser Back button close the full-screen chat.
      const url = new URL(window.location.href);
      url.searchParams.set('c', conversationId);
      window.history.pushState(null, '', url.toString());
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

  const selectedIdRef = React.useRef<string | null>(selected?.context.id ?? null);
  selectedIdRef.current = selected?.context.id ?? null;

  // Mobile browser Back: closes the full-screen chat (no ?c= in the URL);
  // Forward / another ?c= reopens that conversation. Desktop selection is
  // unaffected (the pane concept does not exist there).
  React.useEffect(() => {
    const onPopState = () => {
      const query = window.matchMedia('(max-width: 1023px)');
      if (!query.matches) return;
      const id = new URL(window.location.href).searchParams.get('c');
      if (!id) {
        setMobilePane('list');
      } else if (id !== selectedIdRef.current) {
        void selectConversation(id);
      } else {
        setMobilePane('chat');
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [selectConversation]);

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

  // Mobile: the list keeps its preserved state underneath; opening a
  // conversation mounts the full-screen chat shell over all dashboard
  // chrome. The panel (and its polling) exists only while the pane is open.
  return (
    <>
      <div className="relative h-[calc(100dvh-7.5rem)] min-h-[420px] overflow-hidden rounded-lg border bg-card" data-inbox-mobile>
        {list}
      </div>
      {mobilePane === 'chat' ? (
        <MobileChatShell>
          {selectionLoading || !selected ? (
            <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground" data-chat-loading>
              Opening conversation…
            </div>
          ) : (
            <ChatPanel
              context={selected.context}
              initialMessages={selected.messages}
              initialHasOlderLocally={selected.hasOlderLocally}
              initialSendState={selected.sendState}
              onBack={backToList}
              backLabel="Back to conversation list"
              showContextButton
              onActivity={onChatActivity}
            />
          )}
        </MobileChatShell>
      ) : null}
    </>
  );
}
