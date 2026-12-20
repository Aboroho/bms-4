import type { Page } from '@playwright/test';

/**
 * Browser-side instrumentation for the performance suite.
 *
 * Everything is collected with standard Performance APIs so the numbers are
 * reproducible in any Chromium: navigation timing (TTFB, DOMContentLoaded,
 * load), buffered LCP/CLS/long tasks, resource timing (count, duplicates,
 * encoded bytes) and the React Profiler aggregate installed by
 * `NEXT_PUBLIC_PERF_PROFILER=1`.
 */
export type BrowserMetrics = {
  url: string;
  navigation: {
    ttfbMs: number;
    domContentLoadedMs: number;
    loadMs: number;
    transferSize: number;
    decodedBodySize: number;
  };
  lcpMs: number | null;
  cls: number;
  longTaskCount: number;
  longTaskMs: number;
  requests: {
    total: number;
    documents: number;
    scripts: number;
    styles: number;
    fetchAndXhr: number;
    duplicates: Array<{ url: string; count: number }>;
    encodedBytes: number;
    slowest: Array<{ url: string; durationMs: number; transferSize: number; initiatorType: string }>;
  };
  react: {
    commits: number;
    actualDurationMs: number;
    baseDurationMs: number;
    maxCommitMs: number;
    components: Array<{ id: string; commits: number; actualDurationMs: number; maxCommitMs: number }>;
    samples: Array<{ id: string; phase: string; actualDurationMs: number; commitTimeMs: number }>;
  } | null;
  commits: {
    total: number;
    commitPhaseMs: number;
    maxCommitMs: number;
    samples: number[];
  } | null;
  eventTiming: {
    events: number;
    maxMs: number | null;
    inpCandidateMs: number | null;
  };
  consoleErrors: string[];
  httpErrors: Array<{ status: number; url: string }>;
  failedRequests: Array<{ url: string; failure: string }>;
  abortedRequests: number;
  responseStatus: number | null;
};

export async function installMetrics(page: Page): Promise<void> {
  await page.addInitScript(() => {
    type Bucket = { lcp: number; cls: number; longTasks: number[]; events: Array<{ duration: number; interactionId: number }> };
    const bucket: Bucket = { lcp: 0, cls: 0, longTasks: [], events: [] };
    (window as unknown as { __BMS_METRICS__: Bucket }).__BMS_METRICS__ = bucket;
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) bucket.lcp = Math.max(bucket.lcp, entry.startTime);
      }).observe({ type: 'largest-contentful-paint', buffered: true } as PerformanceObserverInit);
    } catch {
      /* LCP not supported */
    }
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as Array<PerformanceEntry & { value: number; hadRecentInput: boolean }>) {
          if (!entry.hadRecentInput) bucket.cls += entry.value;
        }
      }).observe({ type: 'layout-shift', buffered: true } as PerformanceObserverInit);
    } catch {
      /* CLS not supported */
    }
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) bucket.longTasks.push(entry.duration);
      }).observe({ type: 'longtask', buffered: true } as PerformanceObserverInit);
    } catch {
      /* longtask not supported */
    }
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as Array<PerformanceEntry & { interactionId?: number }>) {
          bucket.events.push({ duration: entry.duration, interactionId: entry.interactionId ?? 0 });
        }
      }).observe({ type: 'event', buffered: true, durationThreshold: 16 } as PerformanceObserverInit);
    } catch {
      /* Event Timing not supported */
    }
  });
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('requestfailed', (request) => {
    failedRequests.push({ url: request.url(), failure: request.failure()?.errorText ?? 'unknown' });
  });
  page.on('response', (response) => {
    if (response.status() >= 400) httpErrors.push({ status: response.status(), url: response.url() });
  });
}

let consoleErrors: string[] = [];
let failedRequests: Array<{ url: string; failure: string }> = [];
let httpErrors: Array<{ status: number; url: string }> = [];

/**
 * React commit capture for production builds.
 *
 * React strips `<Profiler onRender>` from ordinary production bundles, but
 * react-dom still talks to `window.__REACT_DEVTOOLS_GLOBAL_HOOK__` when it is
 * present before the bundle loads. This hook records each commit and the time
 * from the start of the commit phase to `onPostCommitFiberRoot` (mutation +
 * layout), which is what a production build can report honestly. The Profiler
 * `actualDuration` is only available in a profiling React build and is reported
 * separately by `readMetrics().react`.
 */
export async function installCommitProfiler(page: Page): Promise<void> {
  await page.addInitScript(() => {
    type CommitStore = { total: number; spans: number[]; startedAt: number | null };
    const store: CommitStore = { total: 0, spans: [], startedAt: null };
    (window as unknown as { __BMS_COMMITS__: CommitStore }).__BMS_COMMITS__ = store;
    let nextId = 1;
    const hook = {
      supportsFiber: true,
      renderers: new Map<number, unknown>(),
      checkDCE() {},
      inject(renderer: unknown) {
        const id = nextId++;
        hook.renderers.set(id, renderer);
        return id;
      },
      onCommitFiberRoot() {
        store.total += 1;
        store.startedAt = performance.now();
      },
      onPostCommitFiberRoot() {
        if (store.startedAt !== null && store.spans.length < 2000) {
          store.spans.push(Math.round((performance.now() - store.startedAt) * 100) / 100);
        }
        store.startedAt = null;
      },
      onCommitFiberUnmount() {},
      onScheduleFiberRoot() {},
      getFiberRoots() {
        return new Set();
      },
      setStrictMode() {},
      setProfilingHooks() {},
    };
    (window as unknown as { __REACT_DEVTOOLS_GLOBAL_HOOK__: unknown }).__REACT_DEVTOOLS_GLOBAL_HOOK__ = hook;
  });
}

export async function resetCommitCapture(page: Page): Promise<void> {
  await page
    .evaluate(() => {
      const store = (window as unknown as { __BMS_COMMITS__?: { total: number; spans: number[]; startedAt: number | null } }).__BMS_COMMITS__;
      if (store) {
        store.total = 0;
        store.spans = [];
        store.startedAt = null;
      }
    })
    .catch(() => {});
}

export function resetEventCapture(): void {
  consoleErrors = [];
  failedRequests = [];
  httpErrors = [];
}

export async function readMetrics(page: Page, responseStatus: number | null): Promise<BrowserMetrics> {
  const raw = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    const bucket = (window as unknown as { __BMS_METRICS__?: { lcp: number; cls: number; longTasks: number[]; events: Array<{ duration: number; interactionId: number }> } }).__BMS_METRICS__;
    const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
    const profiler = (window as unknown as {
      __BMS_PROFILER__?: {
        commits: Array<{ id: string; phase: string; actualDuration: number; commitTime: number }>;
        byId: Record<string, { commits: number; actualDuration: number; baseDuration: number; maxDuration: number }>;
      };
    }).__BMS_PROFILER__;
    const root = profiler?.byId['app-root'];
    const counts = new Map<string, number>();
    let encodedBytes = 0;
    let documents = 0;
    let scripts = 0;
    let styles = 0;
    let fetchAndXhr = 0;
    for (const resource of resources) {
      encodedBytes += resource.encodedBodySize || 0;
      const key = `${resource.name}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      if (resource.initiatorType === 'script') scripts += 1;
      else if (resource.initiatorType === 'link' || resource.initiatorType === 'css') styles += 1;
      else if (resource.initiatorType === 'fetch' || resource.initiatorType === 'xmlhttprequest') fetchAndXhr += 1;
      else if (resource.initiatorType === 'navigation') documents += 1;
    }
    const slowest = [...resources]
      .sort((left, right) => right.duration - left.duration)
      .slice(0, 10)
      .map((resource) => ({
        url: resource.name,
        durationMs: Math.round(resource.duration * 10) / 10,
        transferSize: resource.transferSize || 0,
        initiatorType: resource.initiatorType,
      }));
    const duplicates = [...counts.entries()]
      .filter(([, count]) => count > 1)
      .map(([url, count]) => ({ url, count }))
      .slice(0, 25);
    return {
      navigation: {
        ttfbMs: nav ? nav.responseStart - nav.requestStart : 0,
        domContentLoadedMs: nav ? nav.domContentLoadedEventEnd - nav.startTime : 0,
        loadMs: nav ? nav.loadEventEnd - nav.startTime : 0,
        transferSize: nav?.transferSize ?? 0,
        decodedBodySize: nav?.decodedBodySize ?? 0,
      },
      lcpMs: bucket && bucket.lcp > 0 ? bucket.lcp : null,
      cls: bucket?.cls ?? 0,
      eventTiming: (() => {
        const events = bucket?.events ?? [];
        const durations = events.map((entry) => entry.duration);
        return {
          events: events.length,
          maxMs: durations.length ? Math.round(Math.max(...durations) * 10) / 10 : null,
          inpCandidateMs: (() => {
            const interactions = durations.filter((duration) => duration >= 16);
            return interactions.length ? Math.round(Math.max(...interactions) * 10) / 10 : null;
          })(),
        };
      })(),
      longTaskCount: bucket?.longTasks.length ?? 0,
      longTaskMs: bucket ? bucket.longTasks.reduce((sum, value) => sum + value, 0) : 0,
      requests: {
        total: resources.length + (nav ? 1 : 0),
        documents: documents + (nav ? 1 : 0),
        scripts,
        styles,
        fetchAndXhr,
        duplicates,
        encodedBytes: encodedBytes + (nav?.encodedBodySize ?? 0),
        slowest,
      },
      react: root
        ? {
            commits: root.commits,
            actualDurationMs: Math.round(root.actualDuration * 100) / 100,
            baseDurationMs: Math.round(root.baseDuration * 100) / 100,
            maxCommitMs: Math.round(root.maxDuration * 100) / 100,
            components: Object.entries(profiler?.byId ?? {})
              .map(([id, entry]) => ({
                id,
                commits: entry.commits,
                actualDurationMs: Math.round(entry.actualDuration * 100) / 100,
                maxCommitMs: Math.round(entry.maxDuration * 100) / 100,
              }))
              .sort((left, right) => right.actualDurationMs - left.actualDurationMs)
              .slice(0, 12),
            samples: (profiler?.commits ?? [])
              .slice(-60)
              .map((entry) => ({
                id: entry.id,
                phase: entry.phase,
                actualDurationMs: Math.round(entry.actualDuration * 100) / 100,
                commitTimeMs: Math.round(entry.commitTime * 100) / 100,
              })),
          }
        : null,
    };
  });

  const commits = await page
    .evaluate(() => {
      const store = (window as unknown as { __BMS_COMMITS__?: { total: number; spans: number[] } }).__BMS_COMMITS__;
      if (!store) return null;
      const spans = store.spans ?? [];
      return {
        total: store.total,
        commitPhaseMs: Math.round(spans.reduce((sum, value) => sum + value, 0) * 100) / 100,
        maxCommitMs: spans.length ? Math.max(...spans) : 0,
        samples: spans.slice(-40),
      };
    })
    .catch(() => null);

  return {
    url: page.url(),
    ...raw,
    commits,
    consoleErrors,
    httpErrors,
    failedRequests,
    abortedRequests: failedRequests.filter((entry) => entry.failure.includes('ERR_ABORTED')).length,
    eventTiming: raw.eventTiming,
    responseStatus,
  };
}

export async function resetReactProfiler(page: Page): Promise<void> {
  await page.evaluate(() => {
    const store = (window as unknown as { __BMS_PROFILER__?: { commits: unknown[]; byId: Record<string, unknown> } }).__BMS_PROFILER__;
    if (store) {
      store.commits = [];
      store.byId = {};
    }
  });
}
