import * as React from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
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
  scale = 1;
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
  fake.scale = 1;
  document.documentElement.style.removeProperty('--vv-height');
  document.documentElement.style.removeProperty('--vv-top');
  delete document.documentElement.dataset.keyboardOpen;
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

describe('useVisualViewport keyboard attribute (document target)', () => {
  const layoutHeight = () => window.innerHeight;

  /** Focus a text input the way a tap does: focusin, then the element. */
  function focusTextInput() {
    const input = document.createElement('input');
    input.type = 'text';
    input.setAttribute('data-testid', 'keyboard-input');
    document.body.appendChild(input);
    input.focus();
    document.dispatchEvent(new Event('focusin', { bubbles: true }));
    return input;
  }

  function blurTextInput(input: HTMLInputElement) {
    input.blur();
    document.dispatchEvent(new Event('focusout', { bubbles: true }));
    input.remove();
  }

  it('sets data-keyboard-open for a focused input on a keyboard-sized shrink, and clears it when the keyboard closes', async () => {
    render(<DocHarness />);
    await waitFor(() => expect(document.documentElement.style.getPropertyValue('--vv-height')).toBe('800px'));
    expect(document.documentElement.hasAttribute('data-keyboard-open')).toBe(false);

    const input = focusTextInput();

    // A small shrink (mobile URL bar style) is not a keyboard, even focused.
    fake.height = layoutHeight() - 50;
    fake.dispatchEvent(new Event('resize'));
    await waitFor(() =>
      expect(document.documentElement.style.getPropertyValue('--vv-height')).toBe(`${layoutHeight() - 50}px`),
    );
    expect(document.documentElement.hasAttribute('data-keyboard-open')).toBe(false);

    // Ordinary page scrolling moves offsetTop, not the height — no keyboard.
    fake.offsetTop = 120;
    fake.dispatchEvent(new Event('scroll'));
    await waitFor(() => expect(document.documentElement.style.getPropertyValue('--vv-top')).toBe('120px'));
    expect(document.documentElement.hasAttribute('data-keyboard-open')).toBe(false);

    // Keyboard-sized shrink with a typeable element focused: the attribute
    // appears (CSS hides the bottom nav).
    fake.height = layoutHeight() - 300;
    fake.dispatchEvent(new Event('resize'));
    await waitFor(() => expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('true'));

    // Scrolling while the keyboard is open keeps the nav hidden.
    fake.offsetTop = 150;
    fake.dispatchEvent(new Event('scroll'));
    await waitFor(() => expect(document.documentElement.style.getPropertyValue('--vv-top')).toBe('150px'));
    expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('true');

    // Keyboard closes: the attribute is removed and the nav returns.
    fake.height = layoutHeight();
    fake.dispatchEvent(new Event('resize'));
    await waitFor(() => expect(document.documentElement.hasAttribute('data-keyboard-open')).toBe(false));
    blurTextInput(input);
  });

  it('never sets the attribute when the same shrink happens without a focused text entry (toolbar movement during scrolling)', async () => {
    render(<DocHarness />);
    await waitFor(() => expect(document.documentElement.style.getPropertyValue('--vv-height')).toBe('800px'));

    // No input focused: this is exactly what Android Chrome reports while the
    // browser toolbar collapses and re-expands during a scroll — a
    // keyboard-sized transient shrink with nothing typeable focused.
    fake.height = layoutHeight() - 300;
    fake.dispatchEvent(new Event('resize'));
    await waitFor(() =>
      expect(document.documentElement.style.getPropertyValue('--vv-height')).toBe(`${layoutHeight() - 300}px`),
    );
    expect(document.documentElement.hasAttribute('data-keyboard-open')).toBe(false);

    // The scroll events that ride along with the toolbar movement must not
    // change the answer either.
    fake.offsetTop = 80;
    fake.dispatchEvent(new Event('scroll'));
    await waitFor(() => expect(document.documentElement.style.getPropertyValue('--vv-top')).toBe('80px'));
    expect(document.documentElement.hasAttribute('data-keyboard-open')).toBe(false);

    // A focused BUTTON is not a keyboard surface either.
    const button = document.createElement('button');
    document.body.appendChild(button);
    button.focus();
    document.dispatchEvent(new Event('focusin', { bubbles: true }));
    fake.dispatchEvent(new Event('resize'));
    await waitFor(() => expect(document.activeElement).toBe(button));
    expect(document.documentElement.hasAttribute('data-keyboard-open')).toBe(false);
    button.remove();
  });

  it('drops the attribute when focus leaves the input while the shrink persists, and re-arms when another input takes it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<DocHarness />);
      await vi.advanceTimersByTimeAsync(0);
      await waitFor(() => expect(document.documentElement.style.getPropertyValue('--vv-height')).toBe('800px'));

      const first = focusTextInput();
      fake.height = layoutHeight() - 300;
      fake.dispatchEvent(new Event('resize'));
      await waitFor(() => expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('true'));

      // Focus moves AWAY (e.g. the user tapped Done/outside): after the
      // bounded re-check the keyboard is treated as closed even though the
      // shrink may not have settled yet.
      blurTextInput(first);
      await vi.advanceTimersByTimeAsync(400);
      expect(document.documentElement.hasAttribute('data-keyboard-open')).toBe(false);

      // Another input takes focus (user switched fields): the keyboard is
      // considered open again without waiting for a new resize.
      const second = focusTextInput();
      await vi.advanceTimersByTimeAsync(20);
      expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('true');
      blurTextInput(second);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not mistake a pinch-zoom shrink for a keyboard', async () => {
    render(<DocHarness />);
    await waitFor(() => expect(document.documentElement.style.getPropertyValue('--vv-height')).toBe('800px'));
    const input = focusTextInput();
    fake.scale = 2;
    fake.height = layoutHeight() - 300;
    fake.dispatchEvent(new Event('resize'));
    await waitFor(() =>
      expect(document.documentElement.style.getPropertyValue('--vv-height')).toBe(`${layoutHeight() - 300}px`),
    );
    expect(document.documentElement.hasAttribute('data-keyboard-open')).toBe(false);
    blurTextInput(input);
  });

  it('never sets the attribute for the element-target (chat) instance', async () => {
    const { getByTestId } = render(<ElementHarness />);
    const input = focusTextInput();
    await waitFor(() => expect(getByTestId('vv-element').style.getPropertyValue('--chat-vv-height')).toBe('800px'));
    fake.height = layoutHeight() - 300;
    fake.dispatchEvent(new Event('resize'));
    await waitFor(() =>
      expect(getByTestId('vv-element').style.getPropertyValue('--chat-vv-height')).toBe(`${layoutHeight() - 300}px`),
    );
    expect(document.documentElement.hasAttribute('data-keyboard-open')).toBe(false);
    blurTextInput(input);
  });

  it('removes the attribute on unmount', async () => {
    const { unmount } = render(<DocHarness />);
    const input = focusTextInput();
    fake.height = layoutHeight() - 300;
    fake.dispatchEvent(new Event('resize'));
    await waitFor(() => expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('true'));
    unmount();
    expect(document.documentElement.hasAttribute('data-keyboard-open')).toBe(false);
    blurTextInput(input);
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
