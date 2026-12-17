import { createHash } from 'node:crypto';

export type QueryProfileRow = {
  fingerprint: string;
  shape: string;
  calls: number;
  totalMs: number;
  averageMs: number;
  p95Ms: number;
  maxMs: number;
};

export type RuntimeProfileRow = {
  operation: string;
  calls: number;
  totalMs: number;
  averageMs: number;
  maxMs: number;
};

type QueryAccumulator = {
  fingerprint: string;
  shape: string;
  calls: number;
  totalMs: number;
  maxMs: number;
  durations: number[];
};

type RuntimeAccumulator = {
  operation: string;
  calls: number;
  totalMs: number;
  maxMs: number;
};

const MAX_QUERY_SHAPES = 300;
const MAX_DURATION_SAMPLES = 128;
let queryGroups = new Map<string, QueryAccumulator>();
let runtimeGroups = new Map<string, RuntimeAccumulator>();
let droppedQueryShapes = 0;
let summaryTimer: ReturnType<typeof setInterval> | null = null;
let slowQueryThresholdMs = 100;

/**
 * Replace bound/literal values before retaining or logging a SQL shape. Query
 * parameters are never read or emitted. Prisma SQL contains identifiers and
 * placeholders; this keeps output useful for locating a model/query path while
 * avoiding customer values, secrets, and other request data.
 */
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
    metric = { fingerprint: id, shape, calls: 0, totalMs: 0, maxMs: 0, durations: [] };
    queryGroups.set(id, metric);
  }
  metric.calls += 1;
  metric.totalMs += durationMs;
  metric.maxMs = Math.max(metric.maxMs, durationMs);
  if (metric.durations.length === MAX_DURATION_SAMPLES) metric.durations.shift();
  metric.durations.push(durationMs);

  if (durationMs >= slowQueryThresholdMs) {
    console.warn(`[db-slow-query] durationMs=${Math.round(durationMs)} fingerprint=${id} shape=${shape}`);
  }
}

/** Record an application-level duration using a safe, low-cardinality label. */
export function recordRuntimeOperation(operation: string, durationMs: number): void {
  if (!Number.isFinite(durationMs) || durationMs < 0) return;
  const safeOperation = operation.replace(/[^A-Za-z0-9/_ -]/g, '').slice(0, 80) || 'unknown';
  let metric = runtimeGroups.get(safeOperation);
  if (!metric) {
    metric = { operation: safeOperation, calls: 0, totalMs: 0, maxMs: 0 };
    runtimeGroups.set(safeOperation, metric);
  }
  metric.calls += 1;
  metric.totalMs += durationMs;
  metric.maxMs = Math.max(metric.maxMs, durationMs);
}

export function getQueryProfileSnapshot(limit = 10): QueryProfileRow[] {
  return [...queryGroups.values()]
    .map((metric) => ({
      fingerprint: metric.fingerprint,
      shape: metric.shape,
      calls: metric.calls,
      totalMs: Math.round(metric.totalMs * 100) / 100,
      averageMs: Math.round((metric.totalMs / metric.calls) * 100) / 100,
      p95Ms: Math.round(percentile(metric.durations, 0.95) * 100) / 100,
      maxMs: Math.round(metric.maxMs * 100) / 100,
    }))
    .sort((left, right) => right.totalMs - left.totalMs)
    .slice(0, Math.max(1, Math.min(100, Math.floor(limit))));
}

export function getRuntimeProfileSnapshot(limit = 10): RuntimeProfileRow[] {
  return [...runtimeGroups.values()]
    .map((metric) => ({
      operation: metric.operation,
      calls: metric.calls,
      totalMs: Math.round(metric.totalMs * 100) / 100,
      averageMs: Math.round((metric.totalMs / metric.calls) * 100) / 100,
      maxMs: Math.round(metric.maxMs * 100) / 100,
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

export function startDbQueryProfiler(options: { slowQueryMs: number; intervalMs: number }): void {
  slowQueryThresholdMs = Number.isFinite(options.slowQueryMs) ? Math.max(1, options.slowQueryMs) : 100;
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
  droppedQueryShapes = 0;
}
