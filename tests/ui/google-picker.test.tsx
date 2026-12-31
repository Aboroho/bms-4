import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import {
  __resetGooglePickerInternalsForTests,
  isGooglePickerSessionActive,
  useGooglePicker,
  type OpenPickerInput,
  type PickedWorkbook,
  type PickerPhase,
} from '@/features/order-spreadsheet-sync/ui/hooks/use-google-picker';

/**
 * Google Picker lifecycle: the script must load lazily, exactly once, with
 * finite initialization timeouts, full retry support and no permanent
 * rejected cache; exactly one Picker can exist; multi-selection goes through
 * the official PickerBuilder feature; picked/cancel/unexpected actions all
 * reset the session; unmount closes everything.
 *
 * jsdom performs no network requests and never fires events for injected
 * scripts, so every test dispatches `load`/`error` on the element manually —
 * exactly what the browser does.
 */

const SCRIPT_SELECTOR = 'script[data-bms-google-picker="true"]';

type FakeBuilder = {
  calls: string[];
  callback: ((response: { action: string; docs?: Array<{ id?: string; name?: string }> }) => void) | null;
  instances: Array<{ setVisible: ReturnType<typeof vi.fn> }>;
};

function installFakePickerApi() {
  const fake: FakeBuilder = { calls: [], callback: null, instances: [] };
  const viewCalls: string[] = [];
  class DocsView {
    setIncludeFolders(include: boolean) {
      viewCalls.push(`includeFolders:${String(include)}`);
      return this;
    }
    setMimeTypes(mime: string) {
      viewCalls.push(`mime:${mime}`);
      return this;
    }
  }
  class PickerBuilder {
    constructor() {
      fake.instances.push({ setVisible: vi.fn() });
    }
    enableFeature(feature: { value: string }) {
      fake.calls.push(`feature:${feature.value}`);
      return this;
    }
    setAppId(appId: string) {
      fake.calls.push(`appId:${appId}`);
      return this;
    }
    setOAuthToken(token: string) {
      fake.calls.push(`token:${token}`);
      return this;
    }
    setDeveloperKey(key: string) {
      fake.calls.push(`key:${key}`);
      return this;
    }
    addView() {
      fake.calls.push('view');
      return this;
    }
    setCallback(callback: FakeBuilder['callback']) {
      fake.callback = callback;
      return this;
    }
    build() {
      fake.calls.push('build');
      return fake.instances[fake.instances.length - 1]!;
    }
  }
  (window as unknown as { gapi?: unknown }).gapi = { load: vi.fn((_name: string, options: { callback: () => void }) => options.callback()) };
  (window as unknown as { google?: unknown }).google = {
    picker: { DocsView, Feature: { MULTISELECT_ENABLED: { value: 'MULTISELECT_ENABLED' } }, PickerBuilder },
  };
  return { fake, viewCalls };
}

function seedScriptElement(): HTMLScriptElement {
  const script = document.createElement('script');
  script.dataset.bmsGooglePicker = 'true';
  document.head.appendChild(script);
  return script;
}

function PickerHarness(props: { input: OpenPickerInput; latest?: (state: { phase: PickerPhase; lastError: string }) => void }) {
  const [lastError, setLastError] = React.useState('');
  const { openPicker, closePicker, phase } = useGooglePicker();
  React.useEffect(() => {
    props.latest?.({ phase, lastError });
  });
  return (
    <div>
      <button type="button" data-testid="open" onClick={() => openPicker(props.input).catch((error: unknown) => setLastError(error instanceof Error ? error.message : String(error)))}>
        Open
      </button>
      <button type="button" data-testid="close" onClick={closePicker}>
        Close
      </button>
      <span data-testid="picker-phase">{phase}</span>
      <span data-testid="picker-error">{lastError}</span>
    </div>
  );
}

function baseInput(): OpenPickerInput {
  return {
    apiKey: 'dev-key',
    accessToken: 'token',
    projectNumber: '123456',
    onPicked: vi.fn(),
    onCancelled: vi.fn(),
  };
}

/**
 * Opens the picker through the REAL script lifecycle: click → script element
 * appears → its load event fires → the picker module builds and becomes
 * visible (phase 'open').
 */
async function openThroughScriptLifecycle(latest?: (state: { phase: PickerPhase; lastError: string }) => void) {
  const input = baseInput();
  const view = render(<PickerHarness input={input} latest={latest} />);
  fireEvent.click(screen.getByTestId('open'));
  await waitFor(() => expect(screen.getByTestId('picker-phase')).toHaveTextContent('initializing'));
  const script = document.querySelector<HTMLScriptElement>(SCRIPT_SELECTOR);
  expect(script?.getAttribute('src')).toBe('https://apis.google.com/js/api.js');
  script?.dispatchEvent(new Event('load'));
  await waitFor(() => expect(screen.getByTestId('picker-phase')).toHaveTextContent('open'));
  expect(isGooglePickerSessionActive()).toBe(true);
  return { input, view };
}

beforeEach(() => {
  vi.useRealTimers();
  __resetGooglePickerInternalsForTests();
  document.querySelectorAll(SCRIPT_SELECTOR).forEach((el) => el.remove());
  installFakePickerApi();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  __resetGooglePickerInternalsForTests();
  document.querySelectorAll(SCRIPT_SELECTOR).forEach((el) => el.remove());
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('Google Picker script loading', () => {
  it('loads the script lazily only when Browse Google Drive is used, then opens through the real lifecycle', async () => {
    expect(document.querySelector(SCRIPT_SELECTOR)).toBeNull();
    await openThroughScriptLifecycle();
    expect(document.querySelectorAll(SCRIPT_SELECTOR)).toHaveLength(1);
  });

  it('does not add the same script twice while an earlier one is still loading', async () => {
    const existing = seedScriptElement(); // still loading: no gapi yet, no events fired
    const input = baseInput();
    render(<PickerHarness input={input} />);
    fireEvent.click(screen.getByTestId('open'));
    await waitFor(() => expect(screen.getByTestId('picker-phase')).toHaveTextContent('initializing'));
    expect(document.querySelectorAll(SCRIPT_SELECTOR)).toHaveLength(1);
    // The in-flight element completes and the flow continues on it.
    existing.dispatchEvent(new Event('load'));
    await waitFor(() => expect(screen.getByTestId('picker-phase')).toHaveTextContent('open'));
  });

  it('resolves immediately when an earlier attempt already finished (loader present, no further events)', async () => {
    seedScriptElement(); // long finished: fires no events, gapi already present
    const input = baseInput();
    render(<PickerHarness input={input} />);
    fireEvent.click(screen.getByTestId('open'));
    await waitFor(() => expect(screen.getByTestId('picker-phase')).toHaveTextContent('open'));
    expect(document.querySelectorAll(SCRIPT_SELECTOR)).toHaveLength(1);
  });

  it('rejects and cleans up on a failed script load, and a retry starts a fresh attempt', async () => {
    let latest: { phase: PickerPhase; lastError: string } = { phase: 'idle', lastError: '' };
    render(<PickerHarness input={baseInput()} latest={(s) => (latest = s)} />);
    fireEvent.click(screen.getByTestId('open'));
    await waitFor(() => expect(screen.getByTestId('picker-phase')).toHaveTextContent('initializing'));
    document.querySelector<HTMLScriptElement>(SCRIPT_SELECTOR)?.dispatchEvent(new Event('error'));
    await waitFor(() => expect(latest.lastError).toContain('Could not load the Google Picker library'));
    // The failed element is gone; the cached promise was reset; no stuck state.
    expect(document.querySelector(SCRIPT_SELECTOR)).toBeNull();
    expect(isGooglePickerSessionActive()).toBe(false);
    await waitFor(() => expect(screen.getByTestId('picker-phase')).toHaveTextContent('idle'));

    // Retry: a NEW element is created and succeeds.
    fireEvent.click(screen.getByTestId('open'));
    await waitFor(() => expect(screen.getByTestId('picker-phase')).toHaveTextContent('initializing'));
    const script = document.querySelector<HTMLScriptElement>(SCRIPT_SELECTOR);
    expect(script).toBeTruthy();
    script?.dispatchEvent(new Event('load'));
    await waitFor(() => expect(screen.getByTestId('picker-phase')).toHaveTextContent('open'));
  });

  it('times out script loading with a finite budget, removes the dead element and stays retryable', async () => {
    vi.useFakeTimers();
    render(<PickerHarness input={baseInput()} />);
    fireEvent.click(screen.getByTestId('open'));
    const script = document.querySelector<HTMLScriptElement>(SCRIPT_SELECTOR);
    expect(script).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(screen.getByTestId('picker-error')).toHaveTextContent('took too long');
    expect(document.querySelector(SCRIPT_SELECTOR)).toBeNull();
    expect(isGooglePickerSessionActive()).toBe(false);
    expect(screen.getByTestId('picker-phase')).toHaveTextContent('idle');
  });

  it('rejects when the script loads but the loader is missing (blocked/mangled response)', async () => {
    (window as unknown as { gapi?: unknown }).gapi = undefined;
    render(<PickerHarness input={baseInput()} />);
    fireEvent.click(screen.getByTestId('open'));
    await waitFor(() => expect(screen.getByTestId('picker-phase')).toHaveTextContent('initializing'));
    document.querySelector<HTMLScriptElement>(SCRIPT_SELECTOR)?.dispatchEvent(new Event('load'));
    await waitFor(() => expect(screen.getByTestId('picker-error')).toHaveTextContent('Could not load the Google Picker library'));
    expect(isGooglePickerSessionActive()).toBe(false);
  });

  it('times out Picker module initialization with a finite budget and clears the session', async () => {
    vi.useFakeTimers();
    (window as unknown as { gapi?: unknown }).gapi = { load: vi.fn(() => undefined) }; // module never initializes
    delete (window as unknown as { google?: unknown }).google; // no cached picker module either
    render(<PickerHarness input={baseInput()} />);
    fireEvent.click(screen.getByTestId('open'));
    document.querySelector<HTMLScriptElement>(SCRIPT_SELECTOR)?.dispatchEvent(new Event('load'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(screen.getByTestId('picker-error')).toHaveTextContent('did not initialize in time');
    expect(isGooglePickerSessionActive()).toBe(false);
  });

  it('keeps initialization timeouts away from the user’s selection time (no timer once open)', async () => {
    vi.useFakeTimers();
    render(<PickerHarness input={baseInput()} />);
    fireEvent.click(screen.getByTestId('open'));
    document.querySelector<HTMLScriptElement>(SCRIPT_SELECTOR)?.dispatchEvent(new Event('load'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(screen.getByTestId('picker-phase')).toHaveTextContent('open');
    // The user can take "hours" over the selection: no initialization timer
    // may auto-close the Picker once it is open.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    });
    expect(screen.getByTestId('picker-phase')).toHaveTextContent('open');
    expect(screen.getByTestId('picker-error')).toBeEmptyDOMElement();
    expect(isGooglePickerSessionActive()).toBe(true);
  });
});

describe('Google Picker lifecycle and multi-selection', () => {
  it('configures multi-selection on the builder and keeps the required setters and spreadsheet-only view', async () => {
    const { fake, viewCalls } = installFakePickerApi();
    await openThroughScriptLifecycle();
    expect(fake.calls).toContain('feature:MULTISELECT_ENABLED');
    expect(fake.calls).toContain('appId:123456');
    expect(fake.calls).toContain('token:token');
    expect(fake.calls).toContain('key:dev-key');
    expect(viewCalls).toContain('includeFolders:false');
    expect(viewCalls.some((call) => call.startsWith('mime:application/vnd.google-apps.spreadsheet'))).toBe(true);
  });

  it('delivers deduplicated workbooks on pick, ends the session and hides the window', async () => {
    const { fake } = installFakePickerApi();
    const { input } = await openThroughScriptLifecycle();
    const onPicked = input.onPicked as ReturnType<typeof vi.fn>;
    fake.callback!({ action: 'picked', docs: [{ id: 'a', name: 'Alpha' }, { id: 'a', name: 'Alpha again' }, { id: 'b' }] });
    await waitFor(() => expect(onPicked).toHaveBeenCalled());
    expect(onPicked.mock.calls[0]![0]).toEqual([
      { id: 'a', name: 'Alpha' },
      { id: 'b', name: 'b' },
    ]);
    expect(isGooglePickerSessionActive()).toBe(false);
    await waitFor(() => expect(screen.getByTestId('picker-phase')).toHaveTextContent('idle'));
    expect(fake.instances[0]!.setVisible).toHaveBeenLastCalledWith(false);
  });

  it('ends the session on cancel and reports it', async () => {
    const { fake } = installFakePickerApi();
    const { input } = await openThroughScriptLifecycle();
    fake.callback!({ action: 'cancel' });
    await waitFor(() => expect(input.onCancelled).toHaveBeenCalled());
    expect(isGooglePickerSessionActive()).toBe(false);
    await waitFor(() => expect(screen.getByTestId('picker-phase')).toHaveTextContent('idle'));
  });

  it('handles unexpected callback actions without leaving the session stuck', async () => {
    const { fake } = installFakePickerApi();
    const { input } = await openThroughScriptLifecycle();
    fake.callback!({ action: 'some-future-action' });
    await waitFor(() => expect(screen.getByTestId('picker-phase')).toHaveTextContent('idle'));
    expect(isGooglePickerSessionActive()).toBe(false);
    expect(input.onPicked).not.toHaveBeenCalled();
    expect(input.onCancelled).not.toHaveBeenCalled();
  });

  it('never opens a second Picker while a session is active', async () => {
    const { fake } = installFakePickerApi();
    const { input } = await openThroughScriptLifecycle();
    // A repeated/concurrent open (double click, second caller) is a no-op.
    fireEvent.click(screen.getByTestId('open'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(fake.instances).toHaveLength(1);
    expect(screen.getByTestId('picker-error')).toBeEmptyDOMElement();
    expect(isGooglePickerSessionActive()).toBe(true);
    // Still usable: the first session completes normally.
    fake.callback!({ action: 'picked', docs: [{ id: 'a', name: 'Alpha' }] });
    await waitFor(() => expect((input.onPicked as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1));
    expect(screen.getByTestId('picker-error')).toBeEmptyDOMElement();
  });

  it('fails fast with actionable configuration errors before touching the network', async () => {
    render(<PickerHarness input={{ ...baseInput(), projectNumber: null }} />);
    fireEvent.click(screen.getByTestId('open'));
    await waitFor(() => expect(screen.getByTestId('picker-error')).toHaveTextContent('project number is missing'));
    expect(document.querySelector(SCRIPT_SELECTOR)).toBeNull();
    expect(isGooglePickerSessionActive()).toBe(false);

    cleanup();
    __resetGooglePickerInternalsForTests();
    render(<PickerHarness input={{ ...baseInput(), accessToken: '' }} />);
    fireEvent.click(screen.getByTestId('open'));
    await waitFor(() => expect(screen.getByTestId('picker-error')).toHaveTextContent('no access token was issued'));
    expect(document.querySelector(SCRIPT_SELECTOR)).toBeNull();
    expect(isGooglePickerSessionActive()).toBe(false);
  });

  it('ends the session when the component unmounts (dialog closed mid-pick)', async () => {
    const { fake } = installFakePickerApi();
    const { input, view } = await openThroughScriptLifecycle();
    view.unmount();
    expect(isGooglePickerSessionActive()).toBe(false);
    expect(fake.instances[0]!.setVisible).toHaveBeenLastCalledWith(false);
    expect(input.onPicked).not.toHaveBeenCalled();
  });

  it('closes the live Picker on demand (connection change in the editor)', async () => {
    const { fake } = installFakePickerApi();
    await openThroughScriptLifecycle();
    fireEvent.click(screen.getByTestId('close'));
    expect(isGooglePickerSessionActive()).toBe(false);
    expect(screen.getByTestId('picker-phase')).toHaveTextContent('idle');
    expect(fake.instances[0]!.setVisible).toHaveBeenLastCalledWith(false);
  });
});

describe('PickedWorkbook accumulation contract', () => {
  it('hands every picked spreadsheet to the caller so later selections are never discarded', async () => {
    const { fake } = installFakePickerApi();
    const collected: PickedWorkbook[][] = [];
    const input = baseInput();
    input.onPicked = (workbooks) => collected.push(workbooks);
    const view = render(<PickerHarness input={input} />);
    fireEvent.click(screen.getByTestId('open'));
    await waitFor(() => expect(screen.getByTestId('picker-phase')).toHaveTextContent('initializing'));
    document.querySelector<HTMLScriptElement>(SCRIPT_SELECTOR)?.dispatchEvent(new Event('load'));
    await waitFor(() => expect(screen.getByTestId('picker-phase')).toHaveTextContent('open'));
    fake.callback!({ action: 'picked', docs: [{ id: 'a', name: 'Alpha' }] });
    await waitFor(() => expect(collected).toHaveLength(1));
    // A subsequent session (fresh open) adds more; the caller accumulates —
    // the hook never discards earlier picks.
    fireEvent.click(screen.getByTestId('open'));
    await waitFor(() => expect(screen.getByTestId('picker-phase')).toHaveTextContent('open'));
    fake.callback!({ action: 'picked', docs: [{ id: 'b', name: 'Beta' }] });
    await waitFor(() => expect(collected).toHaveLength(2));
    expect(collected[0]).toEqual([{ id: 'a', name: 'Alpha' }]);
    expect(collected[1]).toEqual([{ id: 'b', name: 'Beta' }]);
    view.unmount();
  });
});
