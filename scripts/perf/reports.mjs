#!/usr/bin/env node
/**
 * Report scaling measurement.
 *
 * Runs every report over a wide date range through the production HTTP API,
 * recording latency, payload size and row count, then cross-checks the
 * optimised sales aggregate against an independent SQL `numeric` aggregation
 * using exact decimal-string arithmetic.
 *
 *   PERF_BASE_URL=http://127.0.0.1:3101 PERF_DATABASE_URL=... node scripts/perf/reports.mjs
 */
import pg from 'pg';
import { assertDisposableDatabase } from './guard.mjs';

const BASE = process.env.PERF_BASE_URL ?? 'http://127.0.0.1:3101';
const EMAIL = process.env.PERF_EMAIL ?? 'admin@bms.local';
const PASSWORD = process.env.PERF_PASSWORD ?? 'Admin@12345';
const RUNS = Number(process.env.PERF_REPORT_RUNS ?? 3);
const { dbName, host } = assertDisposableDatabase(process.env.PERF_DATABASE_URL);
const db = new pg.Client({ connectionString: process.env.PERF_DATABASE_URL });
await db.connect();

const round = (value) => Math.round(value * 10) / 10;
const percentile = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
};

async function signIn() {
  const response = await fetch(`${BASE}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });
  if (!response.ok) throw new Error(`sign-in failed: ${response.status}`);
  return (response.headers.getSetCookie?.() ?? []).map((cookie) => cookie.split(';', 1)[0]).join('; ');
}

const cookie = await signIn();
async function getJson(path) {
  const started = performance.now();
  const response = await fetch(`${BASE}${path}`, { headers: { cookie, accept: 'application/json' } });
  const text = await response.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  return { ms: performance.now() - started, status: response.status, bytes: text.length, body };
}

const catalogue = await getJson('/api/v1/queries/reports/catalogue');
const slugs = (catalogue.body?.data?.reports ?? []).map((report) => report.slug);
if (slugs.length === 0) throw new Error('no reports returned by the catalogue');

const results = [];
for (const slug of slugs) {
  const query = `/api/v1/queries/reports/run?slug=${slug}&from=2020-01-01&to=2030-12-31&store=all`;
  const runs = [];
  let last = null;
  for (let index = 0; index < RUNS; index += 1) {
    last = await getJson(query);
    runs.push(last.ms);
    if (last.status !== 200) break;
  }
  const table = last?.body?.data?.table;
  results.push({
    slug,
    status: last?.status ?? null,
    p50Ms: round(percentile(runs, 50)),
    maxMs: round(Math.max(...runs)),
    rows: table?.rows?.length ?? null,
    payloadBytes: last?.bytes ?? null,
    columns: (table?.columns ?? []).map((column) => column.key),
    totals: table?.totals ?? null,
    headline: last?.body?.data?.headline ?? null,
  });
}

// Independent exact check of the optimised sales aggregate: the same definition,
// executed as plain SQL with `numeric` and summed in Node using scaled BigInt.
function addDecimal(left, right) {
  const parse = (value) => {
    const text = String(value ?? '0');
    const negative = text.startsWith('-');
    const [whole, fraction = ''] = text.replace(/^-/, '').split('.');
    return { negative, whole, fraction };
  };
  const a = parse(left);
  const b = parse(right);
  const scale = Math.max(a.fraction.length, b.fraction.length);
  const toInt = (value) => BigInt(`${value.whole}${value.fraction.padEnd(scale, '0')}`.replace(/^0+(?=\d)/, '') || '0') * (value.negative ? -1n : 1n);
  const total = toInt(a) + toInt(b);
  const negative = total < 0n;
  const digits = (negative ? -total : total).toString().padStart(scale + 1, '0');
  const whole = digits.slice(0, digits.length - scale) || '0';
  const fraction = scale > 0 ? `.${digits.slice(digits.length - scale)}` : '';
  return `${negative ? '-' : ''}${whole}${fraction}`;
}

const salesSql = await db.query(`
  SELECT
    COALESCE(SUM(l."lineTotal" + l."lineDiscount"), 0)::text AS gross,
    COALESCE(SUM(l."lineDiscount"), 0)::text AS discounts,
    COALESCE(SUM(CASE WHEN l."status" IN ('DELIVERED','EXCHANGED') AND l."quantity" > 0 THEN l."lineTotal" ELSE 0 END), 0)::text AS net
  FROM "OrderLine" l
  JOIN "Order" o ON o."id" = l."orderId"
  WHERE o."orderDate" >= '2020-01-01'::date AND o."orderDate" < ('2030-12-31'::date + interval '1 day')
    AND o."status" <> 'CANCELLED'
`);
const salesRow = results.find((entry) => entry.slug === 'sales-by-date');
let exact = null;
if (salesRow && salesRow.totals && salesRow.status === 200) {
  const normalize = (value) => {
    const number = Number(value);
    return Number.isFinite(number) ? number.toFixed(2) : String(value);
  };
  const expected = salesSql.rows[0];
  exact = {
    definition: 'sales-by-date over 2020-01-01..2030-12-31, all stores, all channels',
    expected: { gross: expected.gross, discounts: expected.discounts, net: expected.net },
    reported: { gross: salesRow.totals.gross, discounts: salesRow.totals.discounts, net: salesRow.totals.netSales },
    equal: {
      gross: addDecimal('0', normalize(salesRow.totals.gross)) === normalize(expected.gross),
      discounts: addDecimal('0', normalize(salesRow.totals.discounts)) === normalize(expected.discounts),
      net: addDecimal('0', normalize(salesRow.totals.netSales)) === normalize(expected.net),
    },
  };
  exact.equal.all = exact.equal.gross && exact.equal.discounts && exact.equal.net;
}

await db.end();
console.log(JSON.stringify({ database: dbName, host, baseUrl: BASE, reports: results, salesExactness: exact }, null, 2));
