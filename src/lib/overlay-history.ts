import * as React from 'react';

/**
 * Browser-Back support for modal overlays (Radix Dialog/Sheet/AlertDialog,
 * Vaul Drawer — every overlay root in `components/ui` wires its
 * `onOpenChange` through `useOverlayHistoryGuard` below).
 *
 * Without this, pressing Back (or swiping back on a phone) while a dialog,
 * bottom sheet or full-screen picker is open navigates AWAY from the page
 * underneath, losing the user's place. With it:
 *
 * - Opening the first overlay pushes a single same-URL "sentinel" history
 *   entry; Back pops that entry and closes the TOPMOST overlay only.
 * - While overlays remain open, a fresh sentinel is pushed so the next
 *   Back closes the next overlay down the stack (nested dialogs close
 *   topmost-first); once the last overlay closes, the next Back is an
 *   ordinary navigation again.
 * - Closing an overlay any other way (close button, Escape, outside click,
 *   Vaul drag-to-dismiss, programmatic `open={false}`) pops the sentinel
 *   when the last overlay goes away, leaving no stale entries behind.
 *
 * Invariants that make this safe alongside the app router and other
 * `popstate` listeners (communications inbox deep-linking, the navigation
 * progress bar):
 *
 * - The sentinel carries the CURRENT entry's state plus our marker, and
 *   the current URL — pushing it never looks like a navigation to Next.js
 *   or anything reading `location`.
 * - The manager only reacts while at least one overlay is registered, and
 *   it closes by calling the overlay's normal `onOpenChange(false)` — the
 *   same path Escape/outside-click already use — so Radix/Vaul dismissal
 *   behaviour (including drag-to-dismiss) is preserved, not fought.
 * - A history pop is only ever issued when the sentinel is STILL the
 *   current entry. After a route change the current entry belongs to the
 *   new page, so unmount cleanup can never "go back" over a navigation
 *   that already happened. "Still the sentinel" means marker AND URL: the
 *   app router preserves custom history state across navigations, so the
 *   marker alone leaks into destination entries — the sentinel is bound
 *   to the pathname+search it was pushed at, and a marker on any other
 *   URL is treated as already superseded.
 * - Close REASON matters. A close that initiates a route navigation (the
 *   mobile nav drawer's links) must release silently (`'keep'`
 *   disposition): the incoming navigation's replace consumes the sentinel
 *   entry, and a `history.back()` pop would race — and undo — that
 *   navigation. Ordinary closes pop as before; a Back-initiated close
 *   never touches history at all (the entry is already popped).
 */

type OverlayRegistration = {
  id: string;
  /** Close this overlay as if the user had dismissed it (Back press). */
  close: () => void;
};

const SENTINEL_KEY = '__bmsOverlay';

const registry: OverlayRegistration[] = [];
let listening = false;
let sequence = 0;
/** pathname+search of the entry the live sentinel was pushed at (hash ignored). */
let sentinelPath: string | null = null;

function currentState(): Record<string, unknown> | null {
  const state = window.history.state as unknown;
  return state !== null && typeof state === 'object' ? (state as Record<string, unknown>) : null;
}

function currentPath(): string {
  return `${window.location.pathname}${window.location.search}`;
}

function isSentinelCurrent(): boolean {
  return sentinelPath !== null && currentPath() === sentinelPath && currentState()?.[SENTINEL_KEY] === true;
}

function pushSentinel(): void {
  // Idempotent: an entry already carrying the marker (e.g. one handed over
  // by `markCurrentEntryAsOverlaySentinel`) IS the sentinel — pushing a
  // second one would cost the user an extra Back press.
  if (isSentinelCurrent()) return;
  const inherited = currentState() ?? {};
  sentinelPath = currentPath();
  window.history.pushState({ ...inherited, [SENTINEL_KEY]: true }, '', window.location.href);
}

/**
 * Marks the CURRENT history entry as an overlay sentinel WITHOUT pushing a
 * new one (synchronous `replaceState`). Used to hand a same-URL barrier
 * entry (the media manager's context-menu session) over to a replacement
 * guard-registered dialog: the dialog then registers against THIS entry —
 * Back closes the dialog, closing it releases the entry — with exactly one
 * history entry per overlay and no asynchronous pop that could race the
 * dialog's registration.
 */
export function markCurrentEntryAsOverlaySentinel(): void {
  if (typeof window === 'undefined') return;
  const inherited = currentState() ?? {};
  sentinelPath = currentPath();
  window.history.replaceState({ ...inherited, [SENTINEL_KEY]: true }, '', window.location.href);
}

function attachListener(): void {
  if (listening) return;
  listening = true;
  window.addEventListener('popstate', handlePopState);
}

function detachListener(): void {
  if (!listening) return;
  listening = false;
  window.removeEventListener('popstate', handlePopState);
}

/**
 * A Back press just consumed an entry. If overlays are open, the topmost
 * one closes; the sentinel is then restored so a further Back closes the
 * next overlay down instead of leaving the page. (Restoring also truncates
 * forward entries, so Forward can never resurrect a closed overlay.)
 */
function handlePopState(): void {
  const top = registry[registry.length - 1];
  if (!top) return;
  try {
    top.close();
  } finally {
    if (registry.length > 0) pushSentinel();
  }
}

function acquire(id: string, close: () => void): void {
  if (registry.some((entry) => entry.id === id)) return;
  const wasEmpty = registry.length === 0;
  registry.push({ id, close });
  if (wasEmpty) {
    attachListener();
    pushSentinel();
  }
}

function release(id: string, popSentinel: boolean): void {
  const index = registry.findIndex((entry) => entry.id === id);
  if (index === -1) return;
  registry.splice(index, 1);
  if (registry.length > 0) return;
  detachListener();
  const shouldPop = popSentinel && isSentinelCurrent();
  sentinelPath = null;
  if (shouldPop) window.history.back();
}

/**
 * Wire an overlay root's `open`/`onOpenChange` through the history stack.
 *
 * Controlled roots sync registration from the `open` prop (mount-open and
 * parent-driven changes included). Uncontrolled roots (no `open` prop —
 * Trigger/Close-driven, e.g. `<Dialog><DialogTrigger/>…`) are driven
 * through a small internal open state seeded from `defaultOpen`, because
 * there is no `open` prop for a Back press to flip: the returned `open`
 * is what the root should render with, and the guarded callback keeps it
 * in sync with every Radix/Vaul-initiated change. Either way the guarded
 * callback ALWAYS forwards to the caller's `onOpenChange` unchanged, so
 * existing dismissal handling is preserved exactly.
 */
/**
 * True while ANY overlay (dialog/sheet/drawer/alert, app-wide) is
 * registered with the history guard. The media manager's global keyboard
 * handler uses this to suspend every explorer shortcut while any overlay
 * is on screen — including Radix sheets it does not itself track.
 */
export function hasRegisteredOverlays(): boolean {
  return registry.length > 0;
}

/**
 * Bypass context: a Dialog rendered beneath this provider does NOT
 * register with the history guard. Used by overlays that OWN a real
 * history entry themselves (the media viewer's `?file=` URL entry) so a
 * single Back press is never split between a sentinel and the entry.
 */
const OverlayHistoryBypassContext = React.createContext(false);

export function useOverlayHistoryBypassed(): boolean {
  return React.useContext(OverlayHistoryBypassContext);
}

export const OverlayHistoryBypassProvider = OverlayHistoryBypassContext.Provider;

export function useOverlayHistoryGuard(
  open: boolean | undefined,
  defaultOpen: boolean | undefined,
  onOpenChange: ((open: boolean) => void) | undefined,
  options?: {
    /**
     * Consulted on every non-Back close. `'keep'` releases the registration
     * silently — no `history.back()` — leaving the sentinel entry for an
     * imminent route navigation to consume via replace. `'pop'` (default)
     * keeps the ordinary behaviour. Used by overlays whose own controls
     * start navigations (the mobile navigation drawer's links).
     */
    closeDisposition?: () => 'pop' | 'keep';
  },
): { open: boolean | undefined; onOpenChange: (open: boolean) => void } {
  /*
   * Bypass is resolved HERE — at the registration level — so a bypassed
   * overlay never acquires a history slot or pushes a sentinel, no matter
   * which root (Dialog, Drawer/Vaul) renders it. The flag is read through
   * a ref: the hook itself must stay unconditional (stable hook order),
   * only its registration side effects switch off. A bypassed overlay
   * owns its history some other way (the media viewer's real `?file=`
   * entry): one Back press then pops exactly that entry.
   */
  const bypassed = useOverlayHistoryBypassed();
  const bypassedRef = React.useRef(bypassed);
  bypassedRef.current = bypassed;

  const [id] = React.useState(() => `bms-overlay-${++sequence}`);
  const registeredRef = React.useRef(false);
  const onOpenChangeRef = React.useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  const closeDispositionRef = React.useRef(options?.closeDisposition);
  closeDispositionRef.current = options?.closeDisposition;
  const openRef = React.useRef(open);
  openRef.current = open;

  // Only consulted when the root is uncontrolled (`open` undefined).
  const [internalOpen, setInternalOpen] = React.useState(() => defaultOpen ?? false);
  const effectiveOpen = open !== undefined ? open : internalOpen;

  const register = React.useCallback(() => {
    if (bypassedRef.current) return;
    if (registeredRef.current) return;
    registeredRef.current = true;
    acquire(id, () => {
      // Invoked by a Back press: the sentinel entry is already popped, so
      // unregister WITHOUT touching history, then close through the normal
      // paths (internal state for uncontrolled roots, `onOpenChange` for
      // controlled parents).
      registeredRef.current = false;
      release(id, false);
      setInternalOpen(false);
      onOpenChangeRef.current?.(false);
      queueMicrotask(() => {
        if (openRef.current === true) register();
      });
    });
  }, [id]);

  const unregister = React.useCallback(
    (popSentinel: boolean) => {
      // Bypassed overlays never register, so this is naturally a no-op for
      // them — and it still cleans up a registration made before a bypass
      // flip, leaving no stale history slot behind.
      if (!registeredRef.current) return;
      registeredRef.current = false;
      const shouldPop = popSentinel && closeDispositionRef.current?.() !== 'keep';
      release(id, shouldPop);
    },
    [id],
  );

  /*
   * If a controlled parent ignores a close request and keeps `open` true,
   * the overlay is still on screen and must stay registered — otherwise
   * the next Back would close the overlay UNDER it. Re-check after the
   * parent has had its render to honour (or refuse) the close. (For
   * uncontrolled roots `openRef` is undefined, so this never re-arms a
   * close we issued ourselves.)
   */
  const recheckIfKeptOpen = React.useCallback(() => {
    queueMicrotask(() => {
      if (openRef.current === true) register();
    });
  }, [register]);

  // Controlled `open` is the source of truth (mount-open, parent-driven
  // open/close). Uncontrolled roots (open === undefined) skip this and are
  // driven purely by the guarded callback below.
  React.useEffect(() => {
    if (open === true) register();
    else if (open === false) unregister(true);
  }, [open, register, unregister]);

  // Unmount (route change, conditional render): drop the registration. The
  // release only pops history when the sentinel is still current, so a
  // navigation that already superseded it is never undone.
  React.useEffect(() => () => unregister(true), [unregister]);

  const guardedOnOpenChange = React.useCallback(
    (next: boolean) => {
      setInternalOpen(next);
      if (next) {
        register();
      } else {
        unregister(true);
      }
      onOpenChangeRef.current?.(next);
      if (!next) recheckIfKeptOpen();
    },
    [register, unregister, recheckIfKeptOpen],
  );

  return { open: effectiveOpen, onOpenChange: guardedOnOpenChange };
}
