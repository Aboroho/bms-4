import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Baseline CSP configuration. The policy is set once, in next.config.ts
 * (headers apply to every route via '/:path*'), so this asserts the
 * configured policy string directly — the single source of the effective
 * response header.
 *
 * The Google Picker was removed from the order spreadsheet connector, so
 * `https://apis.google.com` (its script library) must NOT be in the policy
 * anymore: no browser-side Google library is loaded anywhere, and this test
 * keeps the origin from silently creeping back.
 */
const config = readFileSync('next.config.ts', 'utf8');

function policy(): string[] {
  const start = config.indexOf('const contentSecurityPolicy = [');
  const end = config.indexOf('].join', start);
  if (start < 0 || end < 0) throw new Error('contentSecurityPolicy array not found in next.config.ts');
  return config
    .slice(start, end)
    .split('\n')
    .map((line) => line.trim().replace(/,$/, ''))
    .filter((line) => line.length > 1 && (line.startsWith('"') || line.startsWith('`')))
    .map((line) => line.slice(1, -1)); // drop the wrapping quote characters
}

describe('CSP configuration', () => {
  it('keeps the baseline script-src without any Google script origin', () => {
    const scriptSrc = policy().find((line) => line.startsWith('script-src'));
    expect(scriptSrc).toContain("'self'");
    expect(scriptSrc).toContain("'unsafe-inline'");
    // The removed Google Picker library must not come back.
    expect(scriptSrc).not.toContain('apis.google.com');
    expect(scriptSrc).not.toContain('.google.com');
    // 'unsafe-eval' remains dev-only interpolation, never an unconditional source.
    expect(scriptSrc).toMatch(/\$\{isProduction/);
  });

  it('keeps the existing protections with no wildcard or all-Google allowance', () => {
    const lines = policy();
    expect(lines).toContain("default-src 'self'");
    expect(lines).toContain("object-src 'none'");
    expect(lines).toContain("base-uri 'self'");
    expect(lines).toContain("frame-ancestors 'none'");
    expect(lines.find((line) => line.startsWith('frame-src'))).toContain('https:');
    for (const rawLine of lines) {
      // Dev-only interpolation ('unsafe-eval') is evaluated away in the built
      // policy — assert on what production would serve.
      const line = rawLine.replace(/\$\{[^}]*\}/g, '');
      expect(line).not.toMatch(/(^|\s)\*(\s|$|;)/); // no wildcard sources
      expect(line).not.toContain('unsafe-eval');
      expect(line).not.toContain('.google.com');
    }
  });
});
