/**
 * Central runtime configuration.
 *
 * The backend origin comes from `EXPO_PUBLIC_API_URL`, inlined by Expo at
 * bundle time from `.env*` files — no source changes are needed per
 * environment. `localhost` never works from a physical device, so the default
 * points at the Android emulator loopback alias.
 */
const rawBaseUrl =
  process.env.EXPO_PUBLIC_API_URL?.trim() || 'http://10.0.2.2:3000';

/** Backend application origin with no `/api` suffix, no trailing slash. */
export const API_BASE_URL = rawBaseUrl.replace(/\/+$/, '');

/** Versioned API prefix used by all documented queries and actions. */
export const API_V1_BASE = `${API_BASE_URL}/api/v1`;
