'use client';

const KEY = 'bms-active-store';

export function readStoredStoreId(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function writeStoredStoreId(storeId: string): void {
  try {
    localStorage.setItem(KEY, storeId);
  } catch {
    /* storage unavailable (private mode) — the URL stays the source of truth */
  }
}
