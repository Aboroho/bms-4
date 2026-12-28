import 'server-only';

import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { isIP, type TcpNetConnectOpts } from 'node:net';
import { isPublicIpAddress } from '@/lib/public-ip';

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

/** Public-address classification lives in `@/lib/public-ip` (shared with the media import path); the name is kept for existing callers. */
export function isPublicEcommerceWebhookIp(address: string): boolean {
  return isPublicIpAddress(address);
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
