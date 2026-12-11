import * as SecureStore from 'expo-secure-store';

/**
 * Bearer-token storage.
 *
 * Better Auth issues session tokens (7-day expiry, 24h update age); we keep
 * them in the device keychain/keystore rather than JS-visible storage. A
 * module-level cache avoids repeated async reads on every request.
 */
const TOKEN_KEY = 'roms.auth.token';

let cachedToken: string | null = null;
let hydrated = false;
let hydratePromise: Promise<void> | null = null;

export async function loadToken(): Promise<string | null> {
  if (hydrated) return cachedToken;
  if (!hydratePromise) {
    hydratePromise = (async () => {
      try {
        cachedToken = await SecureStore.getItemAsync(TOKEN_KEY);
      } catch {
        cachedToken = null;
      } finally {
        hydrated = true;
      }
    })();
  }
  await hydratePromise;
  return cachedToken;
}

export async function saveToken(token: string): Promise<void> {
  cachedToken = token;
  hydrated = true;
  await SecureStore.setItemAsync(TOKEN_KEY, token);
}

export async function clearToken(): Promise<void> {
  cachedToken = null;
  hydrated = true;
  await SecureStore.deleteItemAsync(TOKEN_KEY);
}

/** Synchronous access for the fetch layer after initial hydration. */
export function peekToken(): string | null {
  return hydrated ? cachedToken : null;
}
