import { create } from 'zustand';
import { apiQuery, ApiError, getSessionRequest, setUnauthorizedHandler, signInRequest, signOutRequest } from '@/api/client';
import { clearToken, loadToken, saveToken } from '@/api/token';
import type { Me } from '@/api/types';

/**
 * Session state.
 *
 * The bearer token lives in SecureStore (via `api/token`); this store keeps the
 * hydrated session in memory, loads `me` on startup, and reacts to global 401s
 * by tearing the session down so the router can bounce the user to login.
 */
export type AuthStatus = 'loading' | 'signedOut' | 'signedIn';

type AuthState = {
  status: AuthStatus;
  token: string | null;
  me: Me | null;
  /** Set when a 401 invalidated an existing session (distinct from fresh sign-out). */
  sessionExpired: boolean;
  /** In-flight flag to prevent duplicate sign-in submissions. */
  submitting: boolean;
  hydrate: () => Promise<void>;
  signIn: (email: string, password: string) => Promise<{ mustChangePassword: boolean }>;
  signOut: () => Promise<void>;
  refreshMe: () => Promise<void>;
  setMe: (me: Me) => void;
  acknowledgeExpiry: () => void;
};

function extractError(error: unknown, fallback: string): ApiError {
  if (error instanceof ApiError) return error;
  return new ApiError(0, 'UNKNOWN', (error as Error)?.message ?? fallback);
}

export const useAuth = create<AuthState>((set, get) => ({
  status: 'loading',
  token: null,
  me: null,
  sessionExpired: false,
  submitting: false,

  hydrate: async () => {
    setUnauthorizedHandler(() => {
      const { status } = get();
      if (status === 'signedIn') {
        set({ status: 'signedOut', token: null, me: null, sessionExpired: true });
      }
    });
    try {
      const token = await loadToken();
      if (!token) {
        set({ status: 'signedOut' });
        return;
      }
      const session = await getSessionRequest();
      if (session === null) {
        await clearToken();
        set({ status: 'signedOut', token: null, me: null });
        return;
      }
      if (session.token) await saveToken(session.token);
      const me = await apiQuery<Me>('me');
      set({ status: 'signedIn', token: session.token ?? token, me });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        await clearToken();
        set({ status: 'signedOut', token: null, me: null, sessionExpired: true });
      } else if (error instanceof ApiError && error.status === 0) {
        // Offline with a cached token: keep the session; queries will retry.
        set({ status: 'signedIn', token: await loadToken() });
      } else {
        await clearToken();
        set({ status: 'signedOut', token: null, me: null });
      }
    }
  },

  signIn: async (email, password) => {
    if (get().submitting) throw new ApiError(429, 'IN_PROGRESS', 'Sign-in already in progress.');
    set({ submitting: true });
    try {
      const { token } = await signInRequest(email, password);
      await saveToken(token);
      const me = await apiQuery<Me>('me');
      set({ status: 'signedIn', token, me, sessionExpired: false });
      return { mustChangePassword: me.mustChangePassword };
    } catch (error) {
      throw extractError(error, 'Sign-in failed.');
    } finally {
      set({ submitting: false });
    }
  },

  signOut: async () => {
    await signOutRequest();
    await clearToken();
    set({ status: 'signedOut', token: null, me: null, sessionExpired: false });
  },

  refreshMe: async () => {
    try {
      const me = await apiQuery<Me>('me');
      set({ me });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return; // handled globally
      throw error;
    }
  },

  setMe: (me) => set({ me }),
  acknowledgeExpiry: () => set({ sessionExpired: false }),
}));
