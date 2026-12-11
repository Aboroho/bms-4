import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
}

let fallbackIdempotencySequence = 0;

/**
 * Create an idempotency key without assuming the browser implements randomUUID.
 * Older mobile Safari/WebViews may expose Web Crypto without that newer method;
 * use getRandomValues when available, then a timestamp + process-local sequence
 * fallback for older or restricted browser contexts. These are retry keys, not
 * secrets, so the last-resort fallback does not need cryptographic entropy.
 */
export function generateIdempotencyKey(): string {
  try {
    if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  } catch {
    // A partially implemented Web Crypto API should not prevent a form submit.
  }

  try {
    if (typeof globalThis.crypto?.getRandomValues === 'function') {
      const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
      return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    }
  } catch {
    // Some embedded browsers expose Web Crypto but reject it outside secure contexts.
  }

  fallbackIdempotencySequence += 1;
  const time = Date.now().toString(36);
  const sequence = fallbackIdempotencySequence.toString(36);
  const random = Math.floor(Math.random() * Number.MAX_SAFE_INTEGER).toString(36).padStart(11, '0');
  return `fallback-${time}-${sequence}-${random}`;
}

export function truncate(value: string | null | undefined, length = 60): string {
  if (!value) return '';
  return value.length > length ? `${value.slice(0, length - 1)}…` : value;
}

export function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return count === 1 ? singular : plural;
}

/** Formats a number of bytes for storage/upload hints. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** index;
  return `${value >= 10 || index === 0 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
}

/** Turns an absolute URL path into a safe `next` redirect target. */
export function safeRedirectPath(value: string | null | undefined, fallback = '/overview'): string {
  if (!value) return fallback;
  if (!value.startsWith('/') || value.startsWith('//')) return fallback;
  return value;
}
