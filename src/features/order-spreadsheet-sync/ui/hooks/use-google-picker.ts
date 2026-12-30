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
 */

export type PickedWorkbook = { id: string; name: string };

type PickerDocument = { id?: string; name?: string; mimeType?: string };

type PickerDocsView = {
  setIncludeFolders(include: boolean): PickerDocsView;
  setMimeTypes(mimeTypes: string): PickerDocsView;
  enableMultipleSelection?: (enabled: boolean) => PickerDocsView;
};

type PickerInstance = { setVisible(visible: boolean): void };

type PickerResponse = { action: string; docs?: PickerDocument[] };

type PickerBuilderInstance = {
  setOAuthToken(token: string): PickerBuilderInstance;
  setDeveloperKey(key: string): PickerBuilderInstance;
  addView(view: PickerDocsView): PickerBuilderInstance;
  setCallback(callback: (response: PickerResponse) => void): PickerBuilderInstance;
  build(): PickerInstance;
};

type GooglePickerApi = {
  DocsView: new () => PickerDocsView;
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

let pickerScriptPromise: Promise<void> | null = null;

function loadPickerScript(): Promise<void> {
  pickerScriptPromise ??= new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-bms-google-picker="true"]');
    if (existing) {
      resolve();
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://apis.google.com/js/api.js';
    script.async = true;
    script.dataset.bmsGooglePicker = 'true';
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Could not load the Google Picker library. Check the connection and try again.'));
    document.head.appendChild(script);
  });
  return pickerScriptPromise;
}

function waitForPickerModule(): Promise<GooglePickerApi> {
  return new Promise((resolve, reject) => {
    const gapi = window.gapi;
    if (!gapi) {
      reject(new Error('Google Picker is unavailable in this browser.'));
      return;
    }
    gapi.load('picker', {
      callback: () => {
        if (window.google?.picker) resolve(window.google.picker);
        else reject(new Error('Google Picker did not initialize.'));
      },
    });
  });
}

export function useGooglePicker() {
  const openPicker = React.useCallback(
    async (input: {
      apiKey: string;
      accessToken: string;
      onPicked: (workbooks: PickedWorkbook[]) => void;
      onCancelled?: () => void;
    }) => {
      await loadPickerScript();
      const picker = await waitForPickerModule();
      const view = new picker.DocsView().setIncludeFolders(false).setMimeTypes('application/vnd.google-apps.spreadsheet');
      view.enableMultipleSelection?.(true);
      const instance = new picker.PickerBuilder()
        .setOAuthToken(input.accessToken)
        .setDeveloperKey(input.apiKey)
        .addView(view)
        .setCallback((response) => {
          if (response.action === 'picked') {
            const workbooks = (response.docs ?? [])
              .filter((doc): doc is PickerDocument & { id: string } => Boolean(doc.id))
              .map((doc) => ({ id: doc.id, name: doc.name ?? doc.id }));
            input.onPicked(workbooks);
          } else if (response.action === 'cancel') {
            input.onCancelled?.();
          }
        })
        .build();
      instance.setVisible(true);
    },
    [],
  );
  return { openPicker };
}
