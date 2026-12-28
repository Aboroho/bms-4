import 'server-only';

import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP, type TcpNetConnectOpts } from 'node:net';

import { DomainError } from '@/lib/errors';
import { isPublicIpAddress } from '@/lib/public-ip';

/**
 * SSRF-safe fetching for media URL imports.
 *
 * Every hop (the original URL and each redirect) is resolved and classified
 * BEFORE any connection, and the connection itself is pinned to the exact
 * validated address via a custom `lookup` — so a hostname that re-resolves
 * differently between the check and the connect (DNS rebinding) cannot change
 * the destination. TLS still validates against the original hostname
 * (SNI + certificate `servername`), never against the pinned IP. Redirects
 * are followed manually (never automatically), each re-validated from
 * scratch, with a strict hop limit. Bodies are streamed with the size cap
 * enforced while reading; `Content-Length` is never trusted.
 */

export type SafeFetchTarget = {
  url: URL;
  hostname: string;
  address: string;
  family: 4 | 6;
};

export type SafeFetchResolution = { address: string; family: number };
export type SafeFetchResolver = (hostname: string) => Promise<SafeFetchResolution[]>;

export type SafeFetchOptions = {
  resolver?: SafeFetchResolver;
  isPublicAddress?: (address: string) => boolean;
};

export type SafeFetchResult = {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
  finalUrl: URL;
};

const DNS_TIMEOUT_MS = 5_000;
const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_REDIRECTS = 3;

const RESERVED_HOSTNAMES = new Set(['localhost', 'home.arpa']);
const RESERVED_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa', '.test', '.invalid', '.example', '.onion'];

function isReservedHostname(hostname: string): boolean {
  return RESERVED_HOSTNAMES.has(hostname) || RESERVED_SUFFIXES.some((suffix) => hostname.endsWith(suffix));
}

async function defaultResolver(hostname: string): Promise<SafeFetchResolution[]> {
  return dnsLookup(hostname, { all: true, verbatim: true });
}

/**
 * Validates a URL and pins its destination address. Throws DomainError:
 * VALIDATION for malformed/non-http(s)/credentialed/unresolvable URLs, and
 * MEDIA_IMPORT_BLOCKED for reserved names or any non-public destination.
 */
export async function resolveSafeFetchTarget(rawUrl: string, options: SafeFetchOptions = {}): Promise<SafeFetchTarget> {
  const isPublic = options.isPublicAddress ?? isPublicIpAddress;
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new DomainError('Enter a valid http(s) URL to import.', 'VALIDATION');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new DomainError('Only http(s) URLs can be imported.', 'VALIDATION');
  }
  if (url.username || url.password) {
    throw new DomainError('URLs with embedded credentials cannot be imported.', 'VALIDATION');
  }
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!hostname || isReservedHostname(hostname)) {
    throw new DomainError('That URL points to a non-public host and cannot be imported.', 'MEDIA_IMPORT_BLOCKED');
  }

  const literalFamily = isIP(hostname);
  if (literalFamily) {
    if (!isPublic(hostname)) {
      throw new DomainError('That URL points to a non-public address and cannot be imported.', 'MEDIA_IMPORT_BLOCKED');
    }
    return { url, hostname, address: hostname, family: literalFamily === 6 ? 6 : 4 };
  }

  const resolver = options.resolver ?? defaultResolver;
  let addresses: SafeFetchResolution[];
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    addresses = await Promise.race([
      resolver(hostname),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('DNS lookup timed out')), DNS_TIMEOUT_MS);
        timer.unref?.();
      }),
    ]);
  } catch {
    throw new DomainError('The URL host could not be resolved.', 'VALIDATION');
  } finally {
    if (timer) clearTimeout(timer);
  }

  if (!addresses.length) {
    throw new DomainError('The URL host could not be resolved.', 'VALIDATION');
  }
  // If ANY answer is non-public the name is unsafe to use at all: a client
  // that re-resolved could be handed the private answer (rebinding).
  if (addresses.some((entry) => !isPublic(entry.address))) {
    throw new DomainError('That URL resolves to a non-public address and cannot be imported.', 'MEDIA_IMPORT_BLOCKED');
  }
  const selected = addresses[0];
  const family = isIP(selected.address);
  if (family !== 4 && family !== 6) {
    throw new DomainError('The URL host could not be resolved.', 'VALIDATION');
  }
  return { url, hostname, address: selected.address, family };
}

function lookupPinned(target: SafeFetchTarget): NonNullable<TcpNetConnectOpts['lookup']> {
  return (_hostname, lookupOptions, callback) => {
    if (lookupOptions.all) callback(null, [{ address: target.address, family: target.family }]);
    else callback(null, target.address, target.family);
  };
}

/**
 * One pinned GET: connects only to `target.address` (no second DNS lookup),
 * preserves TLS hostname verification against the original host, enforces a
 * total timeout, and aborts the moment the streamed body exceeds `maxBytes`.
 */
function fetchPinnedOnce(
  target: SafeFetchTarget,
  options: { maxBytes: number; timeoutMs: number; headers?: Record<string, string> },
): Promise<{ status: number; headers: Record<string, string>; body: Buffer }> {
  const transport = target.url.protocol === 'https:' ? httpsRequest : httpRequest;
  const hostIsIpLiteral = isIP(target.hostname) !== 0;

  return new Promise((resolve, reject) => {
    let settled = false;
    const chunks: Buffer[] = [];
    let total = 0;
    const finish = (error?: Error, status?: number, headers?: Record<string, string>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve({ status: status ?? 0, headers: headers ?? {}, body: Buffer.concat(chunks) });
    };
    const tooLarge = () => new DomainError(
      `The downloaded file exceeds the ${options.maxBytes}-byte import limit.`,
      'MEDIA_FILE_TOO_LARGE',
    );

    const request = transport(target.url, {
      method: 'GET',
      agent: false,
      lookup: lookupPinned(target),
      // TLS SNI/certificate verification stays bound to the original hostname.
      ...(hostIsIpLiteral ? {} : { servername: target.hostname }),
      headers: options.headers ?? {},
    }, (response) => {
      const responseHeaders: Record<string, string> = {};
      for (const [name, value] of Object.entries(response.headers)) {
        if (value !== undefined) responseHeaders[name.toLowerCase()] = Array.isArray(value) ? value.join(', ') : value;
      }
      response.on('data', (chunk: Buffer | string) => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buffer.byteLength;
        if (total > options.maxBytes) {
          response.destroy(tooLarge());
          return;
        }
        chunks.push(buffer);
      });
      response.on('error', (error) => finish(error));
      response.on('end', () => finish(undefined, response.statusCode ?? 0, responseHeaders));
      response.resume();
    });
    const timer = setTimeout(() => {
      request.destroy(new DomainError('The URL could not be downloaded in time.', 'MEDIA_IMPORT_FAILED'));
    }, options.timeoutMs);
    timer.unref?.();
    request.on('error', (error) => finish(error instanceof DomainError ? error : new DomainError('The URL could not be downloaded.', 'MEDIA_IMPORT_FAILED')));
    request.end();
  });
}

/**
 * Fetches `rawUrl` with manual redirect following: every hop is re-resolved,
 * re-classified and re-pinned from scratch, at most `maxRedirects` times.
 */
export async function fetchMediaUrl(
  rawUrl: string,
  options: {
    maxBytes: number;
    timeoutMs?: number;
    maxRedirects?: number;
    headers?: Record<string, string>;
    resolver?: SafeFetchResolver;
    isPublicAddress?: (address: string) => boolean;
  },
): Promise<SafeFetchResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRedirects = options.maxRedirects ?? MAX_REDIRECTS;
  let target = await resolveSafeFetchTarget(rawUrl, options);

  for (let hop = 0; ; hop += 1) {
    const response = await fetchPinnedOnce(target, {
      maxBytes: options.maxBytes,
      timeoutMs,
      headers: options.headers,
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.location;
      if (!location) {
        throw new DomainError('The URL redirected without a destination.', 'MEDIA_IMPORT_FAILED');
      }
      if (hop >= maxRedirects) {
        throw new DomainError('The URL redirected too many times.', 'MEDIA_IMPORT_FAILED');
      }
      target = await resolveSafeFetchTarget(new URL(location, target.url).toString(), options);
      continue;
    }
    return { ...response, finalUrl: target.url };
  }
}
