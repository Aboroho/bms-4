'use client';

import * as React from 'react';

/**
 * Google Picker integration for workbook selection.
 *
 * The Picker runs under the Google account of the SELECTED BMS Sheets
 * connection: the short-lived OAuth access token comes from a narrow
 * server action (never persisted, never in storage), and the developer key
 * is the operator's public browser API key. No OAuth client secret or
 * refresh token ever reaches the browser.
 *
 * Lifecycle contract (this hook owns ALL of it):
 *  1. `https://apis.google.com/js/api.js` loads lazily on the first
 *     "Browse Google Drive" click, exactly once, with a finite timeout and
 *     full retry support — a failed attempt resets the module cache and
 *     removes the dead script element.
 *  2. The `picker` module initializes through `gapi.load` with its own
 *     finite timeout. Both timeouts bound INITIALIZATION only — the user
 *     can take any amount of time to choose a spreadsheet once the Picker
 *     is on screen; it is never closed for being "slow".
 *  3. Exactly ONE Picker session can exist at any moment: repeated clicks
 *     or concurrent calls can never stack a second Picker.
 *  4. The session ends on `picked`, `cancel`, an unexpected callback
 *     action, an initialization failure, `closePicker()`, or component
 *     unmount — hiding the window and resetting all state, so the UI can
 *     never get stuck showing a spinner for a Picker that is gone.
 */

export type PickedWorkbook = { id: string; name: string };

type PickerDocument = { id?: string; name?: string; mimeType?: string };

type PickerDocsView = {
  setIncludeFolders(include: boolean): PickerDocsView;
  setMimeTypes(mimeTypes: string): PickerDocsView;
};

/** Marker type for `google.picker.Feature` members (e.g. MULTISELECT_ENABLED). */
type PickerFeature = { readonly value: string };

type PickerInstance = { setVisible(visible: boolean): void };

type PickerResponse = { action: string; docs?: PickerDocument[] };

type PickerBuilderInstance = {
  enableFeature(feature: PickerFeature): PickerBuilderInstance;
  setAppId(appId: string): PickerBuilderInstance;
  setOAuthToken(token: string): PickerBuilderInstance;
  setDeveloperKey(key: string): PickerBuilderInstance;
  addView(view: PickerDocsView): PickerBuilderInstance;
  setCallback(callback: (response: PickerResponse) => void): PickerBuilderInstance;
  build(): PickerInstance;
};

type GooglePickerApi = {
  DocsView: new () => PickerDocsView;
  Feature: { MULTISELECT_ENABLED: PickerFeature };
  PickerBuilder: new () => PickerBuilderInstance;
};

type GapiApi = {
  load: (name: string, options: { callback: () => void }) => void;
};

declare global {
  interface Window {
    gapi?: GapiApi;
    google?: { picker: GooglePickerApi };
  }
}

const PICKER_SCRIPT_SELECTOR = 'script[data-bms-google-picker="true"]';
const PICKER_SCRIPT_SRC = 'https://apis.google.com/js/api.js';
/** Initialization budgets. They never bound the user's selection time. */
const SCRIPT_LOAD_TIMEOUT_MS = 15_000;
const PICKER_MODULE_TIMEOUT_MS = 10_000;

let pickerScriptPromise: Promise<void> | null = null;
/** The live Picker session (module-level: exactly one at a time, ever). */
let activePickerSession: { hide: () => void } | null = null;
const sessionListeners = new Set<() => void>();

/** Picker lifecycle phases: libraries loading → window on screen → gone. */
export type PickerPhase = 'idle' | 'initializing' | 'open';
let activePickerPhase: PickerPhase = 'idle';

/**
 * True while a Picker session is initializing or on screen. The hosting
 * dialog keeps its outside-dismiss handlers armed during this window so
 * clicking inside the Google iframe can never close the BMS modal.
 */
export function isGooglePickerSessionActive(): boolean {
  return activePickerSession !== null;
}

function setSession(session: { hide: () => void } | null, phase: PickerPhase): void {
  activePickerSession = session;
  activePickerPhase = session ? phase : 'idle';
  for (const listener of sessionListeners) listener();
}

/** Hides the on-screen window (if any) and clears the session state. */
function endPickerSession(): void {
  const session = activePickerSession;
  if (!session) return;
  session.hide();
  setSession(null, 'idle');
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(message));
      },
    );
  });
}

function attachScriptLifecycle(script: HTMLScriptElement, resolve: () => void, reject: (error: Error) => void): void {
  const onLoad = () => {
    cleanup();
    // Resolve only when the loader is really available: a captive portal or
    // error page can deliver a 200 response whose `load` event is useless.
    if (window.gapi?.load) resolve();
    else onError();
  };
  const onError = () => {
    cleanup();
    // Remove the failed element so a retry can insert a fresh one; the
    // cached promise is dropped below, never left permanently rejected.
    script.remove();
    reject(new Error('Could not load the Google Picker library. Check the network and try again.'));
  };
  const cleanup = () => {
    script.removeEventListener('load', onLoad);
    script.removeEventListener('error', onError);
  };
  script.addEventListener('load', onLoad);
  script.addEventListener('error', onError);
}

function loadPickerScript(): Promise<void> {
  if (!pickerScriptPromise) {
    const attempt = new Promise<void>((resolve, reject) => {
      const existing = document.querySelector<HTMLScriptElement>(PICKER_SCRIPT_SELECTOR);
      if (existing) {
        // Do not add the same script twice: an earlier attempt (this or a
        // sibling component) may still be in flight — attach to its
        // lifecycle instead. A script that finished long ago fires no
        // events, so resolve immediately when the loader is present.
        if (window.gapi?.load) {
          resolve();
          return;
        }
        attachScriptLifecycle(existing, resolve, reject);
        return;
      }
      const script = document.createElement('script');
      script.src = PICKER_SCRIPT_SRC;
      script.async = true;
      script.dataset.bmsGooglePicker = 'true';
      attachScriptLifecycle(script, resolve, reject);
      document.head.appendChild(script);
    });
    pickerScriptPromise = attempt;
    // A failed attempt resets the module cache so the next click starts a
    // clean attempt instead of awaiting a permanently rejected promise.
    void attempt.catch(() => {
      if (pickerScriptPromise === attempt) pickerScriptPromise = null;
    });
  }
  return pickerScriptPromise;
}

async function ensurePickerScript(): Promise<void> {
  try {
    await withTimeout(
      loadPickerScript(),
      SCRIPT_LOAD_TIMEOUT_MS,
      'The Google Picker library took too long to load. Check the network and try again.',
    );
  } catch (error) {
    // A timed-out in-flight attempt must not poison the next one: drop the
    // cache and clear any script element that never finished loading (safe:
    // a successfully loaded script always exposes `window.gapi` and would
    // have resolved before this).
    pickerScriptPromise = null;
    document.querySelector<HTMLScriptElement>(PICKER_SCRIPT_SELECTOR)?.remove();
    throw error;
  }
}

function waitForPickerModule(): Promise<GooglePickerApi> {
  const loaded = window.google?.picker;
  if (loaded) return Promise.resolve(loaded);
  const gapi = window.gapi;
  if (!gapi?.load) {
    return Promise.reject(new Error('Google Picker is unavailable in this browser.'));
  }
  return withTimeout(
    new Promise<GooglePickerApi>((resolve, reject) => {
      let settled = false;
      gapi.load('picker', {
        callback: () => {
          if (settled) return;
          settled = true;
          if (window.google?.picker) resolve(window.google.picker);
          else reject(new Error('Google Picker did not initialize.'));
        },
      });
    }),
    PICKER_MODULE_TIMEOUT_MS,
    'Google Picker did not initialize in time. Try again.',
  );
}

export type OpenPickerInput = {
  apiKey: string;
  accessToken: string;
  /** Numeric Google Cloud project number for setAppId; required for drive.file-authorized Pickers. */
  projectNumber?: string | null;
  onPicked: (workbooks: PickedWorkbook[]) => void;
  onCancelled?: () => void;
};

export function useGooglePicker() {
  const [phase, setPhase] = React.useState<PickerPhase>('idle');

  React.useEffect(() => {
    const sync = () => setPhase(activePickerPhase);
    sync();
    sessionListeners.add(sync);
    return () => {
      sessionListeners.delete(sync);
      // Unmount safety: a Picker must never outlive the component that
      // opened it (dialog closed, editor replaced, connection switched).
      endPickerSession();
    };
  }, []);

  const openPicker = React.useCallback(async (input: OpenPickerInput): Promise<void> => {
    // Fail fast with an actionable message instead of a cryptic Picker
    // error: Google requires AppId = numeric project number when the
    // OAuth token was granted the narrow drive.file scope.
    if (!input.projectNumber) {
      throw new Error(
        'Google Picker is not configured: the Google Cloud project number is missing. An administrator must set it in Settings \u2192 Integrations \u2192 Google (numeric project number, not the project ID).',
      );
    }
    if (!input.accessToken) {
      throw new Error('Google Picker is not authorized: no access token was issued. Reconnect the Google account and try again.');
    }
    // Exactly one session: repeated clicks while a Picker is initializing
    // or on screen can never create a duplicate Picker.
    if (isGooglePickerSessionActive()) return;

    let instance: PickerInstance | null = null;
    setSession(
      {
        hide: () => {
          instance?.setVisible(false);
        },
      },
      'initializing',
    );
    try {
      await ensurePickerScript();
      const picker = await waitForPickerModule();
      // The session can have ended while the libraries were loading
      // (unmount, closePicker) — never stack a Picker onto a dead session.
      if (!isGooglePickerSessionActive()) return;
      const view = new picker.DocsView().setIncludeFolders(false).setMimeTypes('application/vnd.google-apps.spreadsheet');
      // Accumulated + deduplicated by spreadsheet id: the builder's
      // MULTISELECT_ENABLED feature delivers every chosen workbook in one
      // `picked` response, and nothing a later selection makes is ever lost
      // from this map within the session.
      const picked = new Map<string, PickedWorkbook>();
      instance = new picker.PickerBuilder()
        // Multi-selection is a BUILDER feature (google.picker.Feature.
        // MULTISELECT_ENABLED) — DocsView has no supported multi-select API.
        .enableFeature(picker.Feature.MULTISELECT_ENABLED)
        .setAppId(input.projectNumber)
        .setOAuthToken(input.accessToken)
        .setDeveloperKey(input.apiKey)
        .addView(view)
        .setCallback((response) => {
          if (response.action === 'picked') {
            for (const doc of response.docs ?? []) {
              if (doc.id && !picked.has(doc.id)) picked.set(doc.id, { id: doc.id, name: doc.name ?? doc.id });
            }
            input.onPicked([...picked.values()]);
            endPickerSession();
          } else if (response.action === 'cancel') {
            input.onCancelled?.();
            endPickerSession();
          } else if (response.action !== 'loaded') {
            // Unknown or error action: clean up instead of leaving the
            // session stuck — hide the window and reset the lifecycle so
            // the user can simply try again.
            endPickerSession();
          }
          // `loaded` (and any other benign action) leaves the session open:
          // the Picker is on screen awaiting the user's real choice.
        })
        .build();
      instance.setVisible(true);
      // The window is genuinely on screen now: initialization is complete
      // and the user's (unbounded) selection time begins.
      setSession({ hide: () => instance?.setVisible(false) }, 'open');
    } catch (error) {
      // Initialization failed — clear the session so the UI is never stuck
      // and the user can retry immediately.
      endPickerSession();
      throw error;
    }
  }, []);

  const closePicker = React.useCallback(() => endPickerSession(), []);

  return { openPicker, closePicker, phase };
}

/** Test-only: resets module-level state between tests. Not used in app code. */
export function __resetGooglePickerInternalsForTests(): void {
  pickerScriptPromise = null;
  activePickerSession = null;
  sessionListeners.clear();
}
