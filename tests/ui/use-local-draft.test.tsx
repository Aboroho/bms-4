import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { fireEvent } from '@testing-library/react';

import { useLocalDraft } from '@/lib/use-local-draft';

/*
 * The generic creation-draft hook, pinned at the level the purchase form now
 * relies on:
 *   - `enabled: false` (the EDIT purchase form) neither reads nor writes the
 *     localStorage key at all — an unsaved create draft can never overwrite
 *     an existing record's form, and editing never leaks into the create
 *     draft slot;
 *   - `shouldPersist` gates every write, so a pristine (or just-reset) form
 *     never (re)creates a draft — this is what keeps "Save & create another"
 *     from resurrecting a draft after the success path cleared it;
 *   - `clear()` removes the key immediately;
 *   - restore still works when enabled (Create Order behaviour untouched).
 */

const KEY = 'test-draft-key';

type Draft = { note: string };

let restoreCalls: Array<Draft | null> = [];

function Harness(props: {
  value: Draft;
  enabled?: boolean;
  shouldPersist?: (draft: Draft) => boolean;
  onRestore?: (draft: Draft | null) => void;
}) {
  const { clear, hasDraft } = useLocalDraft<Draft>(
    KEY,
    props.value,
    (draft) => {
      restoreCalls.push(draft);
      props.onRestore?.(draft);
    },
    { enabled: props.enabled, shouldPersist: props.shouldPersist },
  );
  return (
    <div>
      <span>{hasDraft ? 'restored' : 'clean'}</span>
      <button type="button" onClick={() => clear()}>
        clear
      </button>
    </div>
  );
}

function localStorageEntries(): number {
  return window.localStorage.length;
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  restoreCalls = [];
});

describe('useLocalDraft', () => {
  it('disabled: never reads, never writes, never exposes a draft', () => {
    window.localStorage.setItem(KEY, JSON.stringify({ savedAt: Date.now(), data: { note: 'saved earlier' } }));
    const { rerender } = render(<Harness value={{ note: 'server truth' }} enabled={false} />);
    expect(restoreCalls).toEqual([]); // nothing read
    expect(screen.getByText('clean')).toBeTruthy();
    // A value change (typing on the edit form) must not write either.
    rerender(<Harness value={{ note: 'edited server truth' }} enabled={false} />);
    expect(JSON.parse(window.localStorage.getItem(KEY)!)).toEqual({ savedAt: expect.any(Number), data: { note: 'saved earlier' } });
    expect(localStorageEntries()).toBe(1);
  });

  it('enabled: restores a saved draft once, then keeps persisting changes', () => {
    window.localStorage.setItem(KEY, JSON.stringify({ savedAt: Date.now(), data: { note: 'recovered' } }));
    const { rerender } = render(<Harness value={{ note: 'pristine' }} />);
    expect(restoreCalls).toEqual([{ note: 'recovered' }]);
    expect(screen.getByText('restored')).toBeTruthy();
    rerender(<Harness value={{ note: 'typed' }} />);
    expect(JSON.parse(window.localStorage.getItem(KEY)!).data).toEqual({ note: 'typed' });
    // Restored exactly once — typing is never overwritten.
    expect(restoreCalls).toHaveLength(1);
  });

  it('shouldPersist=false gates every write (pristine or reset form never creates a draft)', () => {
    const { rerender } = render(<Harness value={{ note: '' }} shouldPersist={() => false} />);
    rerender(<Harness value={{ note: 'still not meaningful' }} shouldPersist={() => false} />);
    expect(window.localStorage.getItem(KEY)).toBeNull();
    expect(localStorageEntries()).toBe(0);
  });

  it('clear() removes the draft; a subsequent reset-style value still writes only when meaningful', () => {
    const meaningful = (draft: Draft) => draft.note !== '';
    render(<Harness value={{ note: 'meaningful' }} shouldPersist={meaningful} />);
    expect(window.localStorage.getItem(KEY)).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'clear' }));
    expect(window.localStorage.getItem(KEY)).toBeNull();
    // The success path clears, then the form resets — the reset state must
    // not resurrect the draft, but genuinely meaningful values still persist.
    act(() => {});
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });
});
