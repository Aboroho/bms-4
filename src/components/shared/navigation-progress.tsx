'use client';

import * as React from 'react';
import { usePathname, useSearchParams } from 'next/navigation';

const START_DELAY = 120;
const COMPLETE_DURATION = 160;
const NAVIGATION_TIMEOUT = 10_000;

type ProgressPhase = 'idle' | 'loading' | 'complete';
type TimerRef = { current: number | null };

function clearTimer(timer: TimerRef) {
  if (timer.current !== null) {
    window.clearTimeout(timer.current);
    timer.current = null;
  }
}

function currentLocationKey() {
  return `${window.location.pathname}?${new URLSearchParams(window.location.search).toString()}`;
}

/**
 * One top-of-viewport progress bar for link, programmatic-history, and
 * browser Back/Forward transitions. A short delay avoids flashing on instant
 * route restores; while a route is pending, the indicator stays below 100% and
 * only completes after the URL has committed.
 */
export function NavigationProgress() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const routeKey = `${pathname}?${searchParams.toString()}`;
  const [phase, setPhaseState] = React.useState<ProgressPhase>('idle');
  const phaseRef = React.useRef<ProgressPhase>('idle');
  const previousRouteRef = React.useRef(routeKey);
  const pendingRef = React.useRef(false);
  const startTimerRef = React.useRef<number | null>(null);
  const completeTimerRef = React.useRef<number | null>(null);
  const timeoutTimerRef = React.useRef<number | null>(null);

  const setPhase = React.useCallback((nextPhase: ProgressPhase) => {
    phaseRef.current = nextPhase;
    setPhaseState(nextPhase);
  }, []);

  const begin = React.useCallback(() => {
    clearTimer(startTimerRef);
    clearTimer(completeTimerRef);
    clearTimer(timeoutTimerRef);
    pendingRef.current = true;

    if (phaseRef.current === 'complete') setPhase('idle');
    if (phaseRef.current !== 'loading') {
      startTimerRef.current = window.setTimeout(() => {
        startTimerRef.current = null;
        if (pendingRef.current) setPhase('loading');
      }, START_DELAY);
    }

    timeoutTimerRef.current = window.setTimeout(() => {
      timeoutTimerRef.current = null;
      pendingRef.current = false;
      clearTimer(startTimerRef);
      setPhase('idle');
    }, NAVIGATION_TIMEOUT);
  }, [setPhase]);

  React.useEffect(() => {
    if (previousRouteRef.current === routeKey) return;
    previousRouteRef.current = routeKey;
    if (!pendingRef.current) {
      clearTimer(startTimerRef);
      if (phaseRef.current !== 'idle') setPhase('idle');
      return;
    }

    pendingRef.current = false;
    clearTimer(startTimerRef);
    clearTimer(timeoutTimerRef);
    if (phaseRef.current === 'loading') {
      setPhase('complete');
      completeTimerRef.current = window.setTimeout(() => {
        completeTimerRef.current = null;
        setPhase('idle');
      }, COMPLETE_DURATION);
    } else {
      // The route committed inside the grace period (common with cached Back).
      // Cancel the pending start instead of showing a late, completed bar.
      clearTimer(completeTimerRef);
      setPhase('idle');
    }
  }, [routeKey, setPhase]);

  React.useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) return;
      const target = event.target;
      const anchor = target instanceof Element ? target.closest('a') : null;
      if (!anchor || !anchor.href || (anchor.target && anchor.target !== '_self') || anchor.hasAttribute('download')) return;
      const url = new URL(anchor.href);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;
      begin();
    };
    const onPopState = () => {
      if (currentLocationKey() !== previousRouteRef.current) begin();
    };

    document.addEventListener('click', onClick, true);
    window.addEventListener('popstate', onPopState);
    return () => {
      document.removeEventListener('click', onClick, true);
      window.removeEventListener('popstate', onPopState);
      clearTimer(startTimerRef);
      clearTimer(completeTimerRef);
      clearTimer(timeoutTimerRef);
    };
  }, [begin]);

  const loading = phase === 'loading';
  const complete = phase === 'complete';
  return (
    <div
      aria-hidden
      data-navigation-progress={phase}
      className="pointer-events-none fixed inset-x-0 top-0 z-[100] h-0.5 overflow-hidden"
    >
      <div
        className="h-full origin-left bg-primary transition-[transform,opacity]"
        style={{
          transform: loading ? 'scaleX(0.68)' : complete ? 'scaleX(1)' : 'scaleX(0)',
          opacity: phase === 'idle' ? 0 : 1,
          transitionDuration: loading ? '420ms' : complete ? `${COMPLETE_DURATION}ms` : '180ms',
          transitionTimingFunction: loading ? 'cubic-bezier(0.16, 1, 0.3, 1)' : 'ease-out',
        }}
      />
    </div>
  );
}
