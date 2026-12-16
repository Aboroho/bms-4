import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { NavigationProgress } from '@/components/shared/navigation-progress';

const navigationState = vi.hoisted(() => ({ pathname: '/orders', search: '' }));

vi.mock('next/navigation', () => ({
  usePathname: () => navigationState.pathname,
  useSearchParams: () => new URLSearchParams(navigationState.search),
}));

function progressBar() {
  const bar = document.querySelector<HTMLElement>('[data-navigation-progress]');
  if (!bar) throw new Error('Navigation progress bar was not rendered.');
  return bar;
}

function progressFill() {
  const fill = progressBar().firstElementChild as HTMLElement | null;
  if (!fill) throw new Error('Navigation progress fill was not rendered.');
  return fill;
}

function commitRoute(pathname: string, search = '') {
  navigationState.pathname = pathname;
  navigationState.search = search;
  window.history.replaceState({}, '', `${pathname}${search}`);
}

function addNavigationLink(href: string, label: string) {
  const anchor = document.createElement('a');
  anchor.href = href;
  anchor.textContent = label;
  anchor.dataset.progressTestLink = '';
  anchor.addEventListener('click', (event) => event.preventDefault());
  document.body.appendChild(anchor);
  return anchor;
}

beforeEach(() => {
  vi.useFakeTimers();
  commitRoute('/orders');
});
afterEach(() => {
  cleanup();
  document.querySelectorAll('[data-progress-test-link]').forEach((link) => link.remove());
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('navigation progress', () => {
  it('shows partial progress for a slow forward navigation and completes only after the route commits', () => {
    const view = render(<NavigationProgress />);
    fireEvent.click(addNavigationLink('/customers', 'Customers'));
    act(() => vi.advanceTimersByTime(119));
    expect(progressBar()).toHaveAttribute('data-navigation-progress', 'idle');

    act(() => vi.advanceTimersByTime(1));
    expect(progressBar()).toHaveAttribute('data-navigation-progress', 'loading');
    expect(progressFill().style.transform).toBe('scaleX(0.68)');

    commitRoute('/customers');
    view.rerender(<NavigationProgress />);
    expect(progressBar()).toHaveAttribute('data-navigation-progress', 'complete');
    expect(progressFill().style.transform).toBe('scaleX(1)');
    act(() => vi.advanceTimersByTime(160));
    expect(progressBar()).toHaveAttribute('data-navigation-progress', 'idle');
  });

  it('cancels the delayed start when browser Back restores a cached route quickly', () => {
    const view = render(<NavigationProgress />);

    window.history.pushState({}, '', '/customers');
    commitRoute('/customers');
    view.rerender(<NavigationProgress />);

    window.history.replaceState({}, '', '/orders');
    fireEvent(window, new PopStateEvent('popstate'));
    commitRoute('/orders');
    view.rerender(<NavigationProgress />);
    act(() => vi.advanceTimersByTime(200));

    expect(progressBar()).toHaveAttribute('data-navigation-progress', 'idle');
    expect(progressFill().style.transform).toBe('scaleX(0)');
  });

  it('keeps browser Back and Forward loading below full progress until each route commits', () => {
    const view = render(<NavigationProgress />);

    window.history.pushState({}, '', '/customers');
    commitRoute('/customers');
    view.rerender(<NavigationProgress />);

    window.history.replaceState({}, '', '/orders');
    fireEvent(window, new PopStateEvent('popstate'));
    act(() => vi.advanceTimersByTime(120));
    expect(progressBar()).toHaveAttribute('data-navigation-progress', 'loading');
    expect(progressFill().style.transform).toBe('scaleX(0.68)');

    commitRoute('/orders');
    view.rerender(<NavigationProgress />);
    expect(progressBar()).toHaveAttribute('data-navigation-progress', 'complete');
    act(() => vi.advanceTimersByTime(160));
    expect(progressBar()).toHaveAttribute('data-navigation-progress', 'idle');

    window.history.replaceState({}, '', '/customers');
    fireEvent(window, new PopStateEvent('popstate'));
    act(() => vi.advanceTimersByTime(120));
    expect(progressBar()).toHaveAttribute('data-navigation-progress', 'loading');
    expect(progressFill().style.transform).toBe('scaleX(0.68)');

    commitRoute('/customers');
    view.rerender(<NavigationProgress />);
    expect(progressBar()).toHaveAttribute('data-navigation-progress', 'complete');
    act(() => vi.advanceTimersByTime(160));
    expect(progressBar()).toHaveAttribute('data-navigation-progress', 'idle');
  });

  it('tracks query-only route transitions without flashing on an instant update', () => {
    const view = render(<NavigationProgress />);
    fireEvent.click(addNavigationLink('/orders?status=OPEN', 'Open orders'));
    commitRoute('/orders', '?status=OPEN');
    view.rerender(<NavigationProgress />);
    act(() => vi.advanceTimersByTime(200));
    expect(progressBar()).toHaveAttribute('data-navigation-progress', 'idle');
  });
});
