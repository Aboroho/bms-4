'use client';

import * as React from 'react';

/**
 * Local-only draft recovery for the two big creation forms (Create Order and
 * Create Purchase). Drafts live in localStorage keyed per form, are restored
 * once on mount (never merged into an in-progress edit), and are cleared as soon
 * as the record is saved. Nothing is ever written to the server.
 */
export function useLocalDraft<T>(
  key: string,
  value: T,
  restore: (draft: T | null) => void,
  options: {
    enabled?: boolean;
    maxAgeMs?: number;
    /**
     * When provided, only values for which this returns true are written.
     * Lets a form persist "meaningful" states only, so a pristine (or just
     * discarded-and-reset) form never resurrects a draft on the next visit.
     */
    shouldPersist?: (value: T) => boolean;
  } = {},
) {
  const { enabled = true, maxAgeMs = 1000 * 60 * 60 * 12, shouldPersist } = options;
  const shouldPersistRef = React.useRef(shouldPersist);
  shouldPersistRef.current = shouldPersist;
  const [restored, setRestored] = React.useState(false);
  const [hasDraft, setHasDraft] = React.useState(false);

  // Restore once, then stop reading so typing is never overwritten.
  React.useEffect(() => {
    if (!enabled || restored) return;
    try {
      const raw = localStorage.getItem(key);
      if (!raw) {
        setRestored(true);
        return;
      }
      const parsed = JSON.parse(raw) as { savedAt?: number; data?: T };
      if (!parsed?.data || (parsed.savedAt && Date.now() - parsed.savedAt > maxAgeMs)) {
        localStorage.removeItem(key);
        setRestored(true);
        return;
      }
      restore(parsed.data);
      setHasDraft(true);
    } catch {
      /* ignore unreadable drafts */
    }
    setRestored(true);
    // restore is intentionally not a dependency: it must run once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, key, maxAgeMs, restored]);

  // Persist on change (debounced by React's own batching).
  React.useEffect(() => {
    if (!enabled || !restored) return;
    if (shouldPersistRef.current && !shouldPersistRef.current(value)) return;
    try {
      localStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), data: value }));
    } catch {
      /* storage full or unavailable */
    }
    // The value object identity changes each render; persist the serialised form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(value), enabled, restored, key]);

  const clear = React.useCallback(() => {
    try {
      localStorage.removeItem(key);
    } catch {
      /* ignore */
    }
    setHasDraft(false);
  }, [key]);

  return { hasDraft, clear };
}
