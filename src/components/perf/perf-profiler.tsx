'use client';

import { Profiler, type ProfilerOnRenderCallback } from 'react';

type CommitSample = {
  id: string;
  phase: 'mount' | 'update' | 'nested-update';
  actualDuration: number;
  baseDuration: number;
  startTime: number;
  commitTime: number;
};

type ProfilerStore = {
  commits: CommitSample[];
  byId: Record<string, { commits: number; actualDuration: number; baseDuration: number; maxDuration: number }>;
};

declare global {
  interface Window {
    __BMS_PROFILER__?: ProfilerStore;
  }
}

/**
 * React Profiler probe for the performance suite.
 *
 * Only mounted when the bundle is built with NEXT_PUBLIC_PERF_PROFILER=1 (the
 * performance orchestrator sets it). It wraps the route tree in a `<Profiler>`
 * and keeps bounded aggregates on `window.__BMS_PROFILER__`, which Playwright
 * reads and resets between interactions. There is no network traffic and no
 * production behaviour change when the flag is off.
 */
export function PerfProfiler({ children }: { children: React.ReactNode }) {
  const onRender: ProfilerOnRenderCallback = (id, phase, actualDuration, baseDuration, startTime, commitTime) => {
    if (typeof window === 'undefined') return;
    const store = (window.__BMS_PROFILER__ ??= { commits: [], byId: {} });
    if (store.commits.length < 2000) {
      store.commits.push({ id, phase: phase as CommitSample['phase'], actualDuration, baseDuration, startTime, commitTime });
    }
    const entry = (store.byId[id] ??= { commits: 0, actualDuration: 0, baseDuration: 0, maxDuration: 0 });
    entry.commits += 1;
    entry.actualDuration += actualDuration;
    entry.baseDuration += baseDuration;
    entry.maxDuration = Math.max(entry.maxDuration, actualDuration);
  };

  return (
    <Profiler id="app-root" onRender={onRender}>
      {children}
    </Profiler>
  );
}
