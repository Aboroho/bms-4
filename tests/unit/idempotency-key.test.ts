import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateIdempotencyKey } from '@/lib/utils';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('generateIdempotencyKey', () => {
  it('uses randomUUID when the browser provides it', () => {
    const randomUUID = vi.fn(() => 'browser-uuid');
    vi.stubGlobal('crypto', { randomUUID });

    expect(generateIdempotencyKey()).toBe('browser-uuid');
    expect(randomUUID).toHaveBeenCalledOnce();
  });

  it('falls back to getRandomValues when randomUUID is unavailable', () => {
    vi.stubGlobal('crypto', {
      getRandomValues: (bytes: Uint8Array) => {
        bytes.set(Array.from({ length: bytes.length }, (_, index) => index));
        return bytes;
      },
    });

    expect(generateIdempotencyKey()).toBe('000102030405060708090a0b0c0d0e0f');
  });

  it('still creates distinct retry keys when Web Crypto is unavailable', () => {
    vi.stubGlobal('crypto', undefined);
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    vi.spyOn(Math, 'random').mockReturnValue(0.5);

    const first = generateIdempotencyKey();
    const second = generateIdempotencyKey();

    expect(first).toMatch(/^fallback-[a-z0-9]+-[a-z0-9]+-[a-z0-9]+$/);
    expect(second).toMatch(/^fallback-[a-z0-9]+-[a-z0-9]+-[a-z0-9]+$/);
    expect(first).not.toBe(second);
  });

  it('survives a broken randomUUID implementation', () => {
    vi.stubGlobal('crypto', {
      randomUUID: () => {
        throw new Error('randomUUID is blocked');
      },
    });

    expect(generateIdempotencyKey()).toMatch(/^fallback-/);
  });
});
