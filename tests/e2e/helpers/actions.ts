import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import type { APIRequestContext } from '@playwright/test';

/**
 * Backend-authorization probe (Stage 2/14).
 *
 * Invokes the application's real Server Actions over HTTP using the caller's
 * authenticated session cookies — i.e. exactly what a malicious client can do
 * after bypassing the UI. Action IDs are resolved from the production build
 * (.next/static chunks contain createServerReference("<id>", …, "<name>")).
 *
 * The server performs its own authentication, permission, store-scope,
 * validation and business-rule checks; this helper never talks to the
 * database directly.
 */

export interface ActionResultLike<T = unknown> {
  ok: boolean;
  data?: T;
  error?: string;
  code?: string;
  fieldErrors?: Record<string, string[]>;
  details?: unknown;
}

let idCache: Record<string, string> | null = null;

function scanDir(dir: string, ids: Record<string, string>): void {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      scanDir(full, ids);
      continue;
    }
    if (!entry.endsWith('.js')) continue;
    const text = readFileSync(full, 'utf8');
    const re = /createServerReference\)\(\s*"([a-f0-9]{40,})"[^)]*?"([A-Za-z0-9_]+)"\s*\)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      if (!ids[m[2]]) ids[m[2]] = m[1];
    }
  }
}

export function actionId(actionName: string): string {
  if (!idCache) {
    const ids: Record<string, string> = {};
    const root = path.resolve(process.cwd(), '.next/static');
    scanDir(root, ids);
    idCache = ids;
  }
  const id = idCache[actionName];
  if (!id) {
    throw new Error(`Action "${actionName}" not found in build (is .next up to date?)`);
  }
  return id;
}

export function knownActions(): string[] {
  actionId('createOrderAction'); // forces scan
  return Object.keys(idCache!).sort();
}

/**
 * POST a Server Action with the given session. `page.request` shares the
 * browser context's cookie jar, so pass `page.request` after signing in.
 */
export async function callAction<T = unknown>(
  request: APIRequestContext,
  actionName: string,
  args: unknown[],
  options: { baseURL?: string } = {},
): Promise<ActionResultLike<T>> {
  const base = options.baseURL ?? process.env.E2E_BASE ?? 'http://127.0.0.1:3100';
  const id = actionId(actionName);
  const res = await request.post(`${base}/overview`, {
    headers: {
      'Next-Action': id,
      'Content-Type': 'text/plain;charset=UTF-8',
      Accept: 'text/x-component',
      Origin: base,
    },
    data: JSON.stringify(args),
    failOnStatusCode: false,
  });
  const text = await res.text();
  return parseActionResult<T>(text, actionName, res.status());
}

/**
 * The flight response wraps the action's return value. guardedAction returns
 * { ok, data } / { ok:false, error } as JSON — find the JSON object in the
 * stream. Unauthenticated calls may yield a redirect or an error boundary.
 */
function parseActionResult<T>(text: string, actionName: string, status: number): ActionResultLike<T> {
  if (status >= 500) {
    return { ok: false, error: `HTTP ${status} from ${actionName}`, code: 'SERVER_ERROR' };
  }
  // The flight stream carries the ActionResult JSON as a top-level object
  // starting at '{"ok":…'. Extract it with brace matching (string-aware).
  const start = text.indexOf('{"ok":');
  if (start >= 0) {
    const json = extractJsonObject(text, start);
    if (json) {
      try {
        return JSON.parse(json) as ActionResultLike<T>;
      } catch {
        /* fall through */
      }
    }
  }
  if (/redirect/i.test(text) || text.trim().length === 0) {
    return { ok: false, error: `no action result (HTTP ${status})`, code: 'UNAUTHENTICATED_OR_REDIRECT' };
  }
  return { ok: false, error: text.slice(0, 300), code: 'UNPARSED' };
}

/** Brace-matched JSON object extraction that respects strings and escapes. */
function extractJsonObject(text: string, start: number): string | null {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}
