import * as React from 'react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import { useVisualViewport } from '@/components/shared/use-visual-viewport';

/**
 * The shared visual-viewport hook behind both the mobile chat shell
 * (element-scoped `--chat-vv-*` variables, unchanged) and the app shell's
 * mobile keyboard handling (document-scoped `--vv-*` variables). jsdom has
 * no `visualViewport`, so a controllable fake stands in for the browser:
 * resizing it is exactly what the on-screen keyboard does to the real one.
 */

class FakeVisualViewport extends EventTarget {
  height = 800;
  width = 390;
  offsetTop = 0;
}

const fake = new FakeVisualViewport();

function installFakeViewport() {
  Object.defineProperty(window, 'visualViewport', { value: fake, configurable: true });
}

function DocHarness() {
  useVisualViewport({ heightVar: '--vv-height', topVar: '--vv-top', target: 'document' });
  return null;
}

function ElementHarness() {
  const ref = useVisualViewport<HTMLDivElement>();
  return <div ref={ref} data-testid="vv-element" />;
}

beforeAll(() => {
  installFakeViewport();
  // Deterministic animation frames: the hook coalesces through rAF, and a
  // zero-delay timer is the same one-write-per-frame contract in tests.
  globalThis.requestAnimationFrame = ((callback: FrameRequestCallback) =>
    setTimeout(() => callback(performance.now()), 0)) as unknown as typeof requestAnimationFrame;
  globalThis.cancelAnimationFrame = ((handle: number) => clearTimeout(handle)) as typeof cancelAnimationFrame;
});

afterEach(() => {
  cleanup();
  fake.height = 800;
  fake.offsetTop = 0;
  document.documentElement.style.removeProperty('--vv-height');
  document.documentElement.style.removeProperty('--vv-top');
});

describe('useVisualViewport (document target, app shell)', () => {
  it('publishes the visible viewport height/top as CSS variables, without React state', async () => {
    render(<DocHarness />);
    await waitFor(() => {
      expect(document.documentElement.style.getPropertyValue('--vv-height')).toBe('800px');
      expect(document.documentElement.style.getPropertyValue('--vv-top')).toBe('0px');
    });
  });

  it('tracks a keyboard-sized shrink and pan via resize/scroll events', async () => {
    render(<DocHarness />);
    await waitFor(() => expect(document.documentElement.style.getPropertyValue('--vv-height')).toBe('800px'));

    fake.height = 420;
    fake.offsetTop = 24;
    fake.dispatchEvent(new Event('resize'));
    await waitFor(() => {
      expect(document.documentElement.style.getPropertyValue('--vv-height')).toBe('420px');
      expect(document.documentElement.style.getPropertyValue('--vv-top')).toBe('24px');
    });

    fake.offsetTop = 96;
    fake.dispatchEvent(new Event('scroll'));
    await waitFor(() => expect(document.documentElement.style.getPropertyValue('--vv-top')).toBe('96px'));
  });

  it('removes the variables on unmount so the plain 100dvh layout is restored', async () => {
    const { unmount } = render(<DocHarness />);
    await waitFor(() => expect(document.documentElement.style.getPropertyValue('--vv-height')).toBe('800px'));
    unmount();
    expect(document.documentElement.style.getPropertyValue('--vv-height')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--vv-top')).toBe('');
  });
});

describe('useVisualViewport (element target, chat defaults)', () => {
  it('writes --chat-vv-* on the attached element only', async () => {
    const { getByTestId } = render(<ElementHarness />);
    const element = getByTestId('vv-element');
    await waitFor(() => {
      expect(element.style.getPropertyValue('--chat-vv-height')).toBe('800px');
      expect(element.style.getPropertyValue('--chat-vv-top')).toBe('0px');
    });
    expect(document.documentElement.style.getPropertyValue('--chat-vv-height')).toBe('');
  });

  it('falls back to the window height when visualViewport is unavailable', async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    delete (window as any).visualViewport;
    try {
      render(<DocHarness />);
      await waitFor(() => {
        expect(document.documentElement.style.getPropertyValue('--vv-height')).toBe(`${window.innerHeight}px`);
        expect(document.documentElement.style.getPropertyValue('--vv-top')).toBe('0px');
      });
    } finally {
      installFakeViewport();
    }
  });
});
