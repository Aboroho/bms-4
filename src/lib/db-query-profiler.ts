import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';

export type QueryProfileRow = {
  fingerprint: string;
  shape: string;
  calls: number;
  totalMs: number;
  averageMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  /** Calls at or above the configured slow-query threshold. */
  slowCount: number;
};

export type RuntimeProfileRow = {
  operation: string;
  calls: number;
  totalMs: number;
  averageMs: number;
  maxMs: number;
};

/**
 * One server operation (page render, server action, API request or a measured
 * query function). Query totals are attributed by async context, so nested
 * helpers do not have to thread a profiler through their signatures.
 */
export type RequestProfile = {
  /** Low-cardinality label, e.g. `orders/list` — never ids, phones or search text. */
  label: string;
  startedAt: string;
  durationMs: number;
  queryCount: number;
  queryMs: number;
  slowQueryCount: number;
  cacheMs: number;
  /** Free-form numeric measurements added by the caller (rows, bytes, ...). */
  measurements: Record<string, number>;
};

type QueryAccumulator = {
  fingerprint: string;
  shape: string;
  calls: number;
  totalMs: number;
  maxMs: number;
  slowCount: number;
  durations: number[];
};

type RuntimeAccumulator = {
  operation: string;
  calls: number;
  totalMs: number;
  maxMs: number;
};

type RequestContext = {
  label: string;
  startedAt: number;
  startedAtIso: string;
  queryCount: number;
  queryMs: number;
  slowQueryCount: number;
  cacheMs: number;
  measurements: Record<string, number>;
};

const MAX_QUERY_SHAPES = 300;
const MAX_DURATION_SAMPLES = 256;
const MAX_REQUEST_PROFILES = 200;
const MAX_MEASUREMENT_KEYS = 12;
let queryGroups = new Map<string, QueryAccumulator>();
let runtimeGroups = new Map<string, RuntimeAccumulator>();
let droppedQueryShapes = 0;
let summaryTimer: ReturnType<typeof setInterval> | null = null;
let slowQueryThresholdMs = 100;
let slowRequestThresholdMs = 1_500;
let requestProfiles: RequestProfile[] = [];
const requestStorage = new AsyncLocalStorage<RequestContext>();

/** Replace bound/literal values before retaining or logging a SQL shape. Query
 * parameters are never read or emitted. Prisma SQL contains identifiers and
 * placeholders; this keeps output useful for locating a model/query path while
 * avoiding customer values, secrets, and other request data. */
export function safeSqlShape(sql: string): string {
  return sql
    .replace(/\$([A-Za-z_][A-Za-z0-9_]*)?\$[\s\S]*?\$\1\$/g, "'?'")
    .replace(/'(?:''|[^'])*'/g, "'?'")
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/\$\d+/g, '$?')
    .replace(/\b\d+(?:\.\d+)?\b/g, '?')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
}

function fingerprint(shape: string): string {
  return createHash('sha256').update(shape).digest('hex').slice(0, 12);
}

function percentile(values: number[], percentileValue: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.max(0, Math.ceil(percentileValue * sorted.length) - 1)];
}

function rounded(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Keep metric labels bounded and free of user data. Callers pass route/module names. */
export function safeOperationLabel(label: string): string {
  return label.replace(/[^A-Za-z0-9/_ .:-]/g, '').slice(0, 80) || 'unknown';
}

export function recordPrismaQuery(sql: string, durationMs: number): void {
  if (!Number.isFinite(durationMs) || durationMs < 0) return;
  const shape = safeSqlShape(sql);
  const id = fingerprint(shape);
  let metric = queryGroups.get(id);
  if (!metric) {
    if (queryGroups.size >= MAX_QUERY_SHAPES) {
      droppedQueryShapes += 1;
      return;
    }
    metric = { fingerprint: id, shape, calls: 0, totalMs: 0, maxMs: 0, slowCount: 0, durations: [] };
    queryGroups.set(id, metric);
  }
  metric.calls += 1;
  metric.totalMs += durationMs;
  metric.maxMs = Math.max(metric.maxMs, durationMs);
  if (metric.durations.length === MAX_DURATION_SAMPLES) metric.durations.shift();
  metric.durations.push(durationMs);
  const slow = durationMs >= slowQueryThresholdMs;
  if (slow) metric.slowCount += 1;

  const context = requestStorage.getStore();
  if (context) {
    context.queryCount += 1;
    context.queryMs += durationMs;
    if (slow) context.slowQueryCount += 1;
  }

  if (slow) {
    console.warn(`[db-slow-query] durationMs=${Math.round(durationMs)} fingerprint=${id} shape=${shape}`);
  }
}

/** Record an application-level duration using a safe, low-cardinality label. */
export function recordRuntimeOperation(operation: string, durationMs: number): void {
  if (!Number.isFinite(durationMs) || durationMs < 0) return;
  const safeOperation = safeOperationLabel(operation);
  let metric = runtimeGroups.get(safeOperation);
  if (!metric) {
    metric = { operation: safeOperation, calls: 0, totalMs: 0, maxMs: 0 };
    runtimeGroups.set(safeOperation, metric);
  }
  metric.calls += 1;
  metric.totalMs += durationMs;
  metric.maxMs = Math.max(metric.maxMs, durationMs);
}

/** Attribute time spent in Redis/cache operations to the active operation. */
export function recordCacheTime(durationMs: number): void {
  if (!Number.isFinite(durationMs) || durationMs < 0) return;
  const context = requestStorage.getStore();
  if (context) context.cacheMs += durationMs;
}

/**
 * Adds a numeric measurement to the active operation, e.g. rows returned or
 * response bytes. Keys are bounded and must never hold ids or user data.
 */
export function recordRequestMeasurement(key: string, value: number): void {
  const context = requestStorage.getStore();
  if (!context || !Number.isFinite(value)) return;
  const safeKey = key.replace(/[^A-Za-z0-9_ ]/g, '').slice(0, 40) || 'value';
  if (!(safeKey in context.measurements) && Object.keys(context.measurements).length >= MAX_MEASUREMENT_KEYS) return;
  context.measurements[safeKey] = Math.round(value);
}

/**
 * Runs one server operation inside an async-local profiler context.
 *
 * Every SQL statement executed underneath is counted and attributed without
 * logging parameters. Slow operations are logged with the label and timings
 * only, so profiling can run in production without leaking request data.
 */
export async function profileOperation<T>(label: string, fn: () => Promise<T>): Promise<T> {
  const safeLabel = safeOperationLabel(label);
  const startedAt = performance.now();
  const context: RequestContext = {
    label: safeLabel,
    startedAt,
    startedAtIso: new Date().toISOString(),
    queryCount: 0,
    queryMs: 0,
    slowQueryCount: 0,
    cacheMs: 0,
    measurements: {},
  };
  try {
    return await requestStorage.run(context, fn);
  } finally {
    const durationMs = performance.now() - startedAt;
    const profile: RequestProfile = {
      label: safeLabel,
      startedAt: context.startedAtIso,
      durationMs: rounded(durationMs),
      queryCount: context.queryCount,
      queryMs: rounded(context.queryMs),
      slowQueryCount: context.slowQueryCount,
      cacheMs: rounded(context.cacheMs),
      measurements: { ...context.measurements },
    };
    requestProfiles.push(profile);
    if (requestProfiles.length > MAX_REQUEST_PROFILES) requestProfiles.shift();
    if (requestLoggingEnabled() || durationMs >= slowRequestThresholdMs) {
      console.info('[request-profile]', JSON.stringify(profile));
    }
  }
}

function requestLoggingEnabled(): boolean {
  return process.env.REQUEST_PROFILE_LOGGING?.trim().toLowerCase() === 'true';
}

/** Snapshot of the most recent operations, newest first. */
export function getRequestProfileSnapshot(limit = 20): RequestProfile[] {
  return requestProfiles.slice(-Math.max(1, Math.min(MAX_REQUEST_PROFILES, Math.floor(limit)))).reverse();
}

export function getQueryProfileSnapshot(limit = 10): QueryProfileRow[] {
  return [...queryGroups.values()]
    .map((metric) => ({
      fingerprint: metric.fingerprint,
      shape: metric.shape,
      calls: metric.calls,
      totalMs: rounded(metric.totalMs),
      averageMs: rounded(metric.totalMs / metric.calls),
      p50Ms: rounded(percentile(metric.durations, 0.5)),
      p95Ms: rounded(percentile(metric.durations, 0.95)),
      p99Ms: rounded(percentile(metric.durations, 0.99)),
      maxMs: rounded(metric.maxMs),
      slowCount: metric.slowCount,
    }))
    .sort((left, right) => right.totalMs - left.totalMs)
    .slice(0, Math.max(1, Math.min(100, Math.floor(limit))));
}

export function getRuntimeProfileSnapshot(limit = 10): RuntimeProfileRow[] {
  return [...runtimeGroups.values()]
    .map((metric) => ({
      operation: metric.operation,
      calls: metric.calls,
      totalMs: rounded(metric.totalMs),
      averageMs: rounded(metric.totalMs / metric.calls),
      maxMs: rounded(metric.maxMs),
    }))
    .sort((left, right) => right.totalMs - left.totalMs)
    .slice(0, Math.max(1, Math.min(100, Math.floor(limit))));
}

export function flushQueryProfileSummary(): void {
  const queries = getQueryProfileSnapshot(10);
  const operations = getRuntimeProfileSnapshot(10);
  if (queries.length || operations.length || droppedQueryShapes > 0) {
    console.info('[db-query-profile]', JSON.stringify({ queries, operations, droppedQueryShapes }));
  }
  queryGroups = new Map();
  runtimeGroups = new Map();
  droppedQueryShapes = 0;
}

export function startDbQueryProfiler(options: { slowQueryMs: number; intervalMs: number; slowRequestMs?: number }): void {
  slowQueryThresholdMs = Number.isFinite(options.slowQueryMs) ? Math.max(1, options.slowQueryMs) : 100;
  if (Number.isFinite(options.slowRequestMs)) slowRequestThresholdMs = Math.max(50, options.slowRequestMs as number);
  if (summaryTimer) return;
  const intervalMs = Number.isFinite(options.intervalMs) ? Math.max(10_000, options.intervalMs) : 60_000;
  summaryTimer = setInterval(flushQueryProfileSummary, intervalMs);
  summaryTimer.unref?.();
}

export function stopDbQueryProfiler(): void {
  if (summaryTimer) clearInterval(summaryTimer);
  summaryTimer = null;
  queryGroups = new Map();
  runtimeGroups = new Map();
  requestProfiles = [];
  droppedQueryShapes = 0;
}

/** Re-arm thresholds without starting the periodic timer (used by benchmarks/tests). */
export function configureDbQueryProfiler(options: { slowQueryMs?: number; slowRequestMs?: number }): void {
  if (options.slowQueryMs !== undefined && Number.isFinite(options.slowQueryMs)) {
    slowQueryThresholdMs = Math.max(1, options.slowQueryMs);
  }
  if (options.slowRequestMs !== undefined && Number.isFinite(options.slowRequestMs)) {
    slowRequestThresholdMs = Math.max(50, options.slowRequestMs);
  }
}
