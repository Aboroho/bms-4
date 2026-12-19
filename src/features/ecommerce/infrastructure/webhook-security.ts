import 'server-only';

import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { isIP, type TcpNetConnectOpts } from 'node:net';

export type ResolvedEcommerceWebhookTarget = {
  url: URL;
  address: string;
  family: 4 | 6;
};

type ResolvedAddress = { address: string; family: number };
type DnsResolver = (hostname: string) => Promise<ResolvedAddress[]>;

const DNS_TIMEOUT_MS = 3_000;
const WEBHOOK_TIMEOUT_MS = 8_000;
const WEBHOOK_MAX_RESPONSE_BYTES = 64 * 1024;

function ipv4Octets(address: string): number[] | null {
  const parts = address.split('.');
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part))) return null;
  const octets = parts.map(Number);
  return octets.some((part) => part < 0 || part > 255) ? null : octets;
}

function isNonPublicIpv4(address: string): boolean {
  const octets = ipv4Octets(address);
  if (!octets) return true;
  const [a, b, c] = octets;
  return a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224;
}

function ipv6Words(address: string): number[] | null {
  let value = address.toLowerCase().replace(/^\[|\]$/g, '');
  if (value.includes('%')) return null;

  // Convert an IPv4-mapped tail into its two hexadecimal words.
  if (value.includes('.')) {
    const separator = value.lastIndexOf(':');
    if (separator < 0) return null;
    const octets = ipv4Octets(value.slice(separator + 1));
    if (!octets) return null;
    const high = ((octets[0] << 8) | octets[1]).toString(16);
    const low = ((octets[2] << 8) | octets[3]).toString(16);
    value = `${value.slice(0, separator + 1)}${high}:${low}`;
  }

  const sides = value.split('::');
  if (sides.length > 2) return null;
  const left = sides[0] ? sides[0].split(':') : [];
  const right = sides.length === 2 && sides[1] ? sides[1].split(':') : [];
  if (sides.length === 1 && left.length !== 8) return null;
  const missing = 8 - left.length - right.length;
  if (sides.length === 2 && missing < 1) return null;
  const parts = [...left, ...Array.from({ length: Math.max(0, missing) }, () => '0'), ...right];
  if (parts.length !== 8 || parts.some((part) => !/^[0-9a-f]{1,4}$/.test(part))) return null;
  return parts.map((part) => Number.parseInt(part, 16));
}

function isNonPublicIpv6(address: string): boolean {
  const words = ipv6Words(address);
  if (!words) return true;

  const allZeroBeforeLast = words.slice(0, 5).every((word) => word === 0);
  if (allZeroBeforeLast && words[5] === 0xffff) {
    const mappedIpv4 = [words[6] >>> 8, words[6] & 0xff, words[7] >>> 8, words[7] & 0xff].join('.');
    return isNonPublicIpv4(mappedIpv4);
  }

  // Permit only global-unicast space (2000::/3), then reject special-use
  // ranges, including documentation, benchmarking and transition addresses.
  const globalUnicast = (words[0] & 0xe000) === 0x2000;
  if (!globalUnicast) return true;
  if (words[0] === 0x2001 && words[1] <= 0x01ff) return true;
  if (words[0] === 0x2001 && words[1] === 0x0db8) return true;
  if (words[0] === 0x2002) return true;
  if (words[0] === 0x3ffe) return true;
  return false;
}

export function isPublicEcommerceWebhookIp(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !isNonPublicIpv4(address);
  if (family === 6) return !isNonPublicIpv6(address);
  return false;
}

/** Syntactic validation at configuration time; DNS is checked again at delivery. */
export function assertHttpsPublicWebhookUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('invalid webhook URL');
  }
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const isReservedName = hostname === 'localhost' || hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') || hostname.endsWith('.internal') || hostname === 'home.arpa' ||
    hostname.endsWith('.home.arpa') || hostname.endsWith('.test') || hostname.endsWith('.invalid') ||
    hostname.endsWith('.example') || hostname.endsWith('.onion');
  if (
    url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !hostname || isReservedName ||
    (url.port !== '' && url.port !== '443') ||
    (isIP(hostname) !== 0 && !isPublicEcommerceWebhookIp(hostname))
  ) {
    throw new Error('unsafe webhook URL');
  }
  return url;
}

async function resolveAddresses(hostname: string): Promise<ResolvedAddress[]> {
  return dnsLookup(hostname, { all: true, verbatim: true });
}

export async function resolveSafeEcommerceWebhookTarget(
  value: string,
  resolver: DnsResolver = resolveAddresses,
): Promise<ResolvedEcommerceWebhookTarget> {
  const url = assertHttpsPublicWebhookUrl(value);
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const literalFamily = isIP(hostname);
  let addresses: ResolvedAddress[];

  if (literalFamily) {
    addresses = [{ address: hostname, family: literalFamily }];
  } else {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      addresses = await Promise.race([
        resolver(hostname),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('webhook DNS lookup timed out')), DNS_TIMEOUT_MS);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  if (!addresses.length || addresses.some((entry) => !isPublicEcommerceWebhookIp(entry.address))) {
    throw new Error('unsafe webhook DNS result');
  }
  const selected = addresses[0];
  const family = isIP(selected.address);
  if (family !== 4 && family !== 6) throw new Error('invalid webhook DNS result');
  return { url, address: selected.address, family };
}

/**
 * Send to the IP address already checked by resolveSafeEcommerceWebhookTarget.
 * Pinning the socket lookup avoids a second DNS resolution (and DNS rebinding)
 * between the SSRF check and the actual TCP connection. Redirects are not
 * followed; a successful delivery is an HTTP 2xx response.
 */
export function postEcommerceWebhook(
  target: ResolvedEcommerceWebhookTarget,
  payload: string,
  secret: string | null,
): Promise<number> {
  const requestHost = target.url.hostname.replace(/^\[|\]$/g, '');
  const lookupPinned: NonNullable<TcpNetConnectOpts['lookup']> = (_hostname, options, callback) => {
    if (options.all) callback(null, [{ address: target.address, family: target.family }]);
    else callback(null, target.address, target.family);
  };

  return new Promise((resolve, reject) => {
    let responseBytes = 0;
    let settled = false;
    const finish = (error?: Error, status?: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(status ?? 0);
    };
    const timer = setTimeout(() => request.destroy(new Error('webhook request timed out')), WEBHOOK_TIMEOUT_MS);
    timer.unref?.();

    const request = httpsRequest(target.url, {
      method: 'POST',
      agent: false,
      lookup: lookupPinned,
      ...(isIP(requestHost) ? {} : { servername: requestHost }),
      headers: {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(payload),
        'user-agent': 'BMS-Ecommerce-Tracking/1.0',
        ...(secret ? { authorization: `Bearer ${secret}` } : {}),
      },
    }, (response) => {
      response.on('data', (chunk: Buffer | string) => {
        responseBytes += Buffer.byteLength(chunk);
        if (responseBytes > WEBHOOK_MAX_RESPONSE_BYTES) response.destroy(new Error('webhook response too large'));
      });
      response.on('error', (error) => finish(error));
      response.on('end', () => finish(undefined, response.statusCode ?? 0));
      response.resume();
    });
    request.on('error', (error) => finish(error));
    request.end(payload);
  });
}
