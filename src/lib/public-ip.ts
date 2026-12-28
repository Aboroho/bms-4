import { isIP } from 'node:net';

/**
 * Public-address classification for outbound fetches (SSRF defence).
 *
 * An address is public only when it is a globally routable unicast address:
 * loopback, private (RFC 1918), link-local, CGNAT, documentation,
 * benchmarking, multicast, reserved and unspecified ranges are all rejected,
 * for IPv4 and IPv6 alike. IPv4-mapped IPv6 addresses are classified by the
 * embedded IPv4 address. Anything unparseable is treated as non-public
 * (fail closed).
 */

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

/** True only for globally routable unicast IPv4/IPv6 addresses. */
export function isPublicIpAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !isNonPublicIpv4(address);
  if (family === 6) return !isNonPublicIpv6(address);
  return false;
}
