import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * CSP configuration for the Google Picker workbook flow. The policy is set
 * once, in next.config.ts (headers apply to every route via '/:path*'), so
 * this asserts the configured policy string directly — the single source of
 * the effective response header.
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

describe('CSP configuration for Google Picker', () => {
  it('allows the Picker library origin in script-src, in both dev and production forms', () => {
    const scriptSrc = policy().find((line) => line.startsWith('script-src'));
    expect(scriptSrc).toContain("'self'");
    expect(scriptSrc).toContain("'unsafe-inline'");
    expect(scriptSrc).toContain('https://apis.google.com');
    // 'unsafe-eval' remains dev-only interpolation, never an unconditional source.
    expect(scriptSrc).toMatch(/\$\{isProduction/);
  });

  it('keeps the existing protections and adds no wildcard or all-Google allowance', () => {
    const lines = policy();
    expect(lines).toContain("default-src 'self'");
    expect(lines).toContain("object-src 'none'");
    expect(lines).toContain("base-uri 'self'");
    expect(lines).toContain("frame-ancestors 'none'");
    // The Picker iframe (docs.google.com et al.) is covered by the pre-existing frame-src.
    expect(lines.find((line) => line.startsWith('frame-src'))).toContain('https:');
    for (const rawLine of lines) {
      // Dev-only interpolation ('unsafe-eval') is evaluated away in the built
      // policy — assert on what production would serve.
      const line = rawLine.replace(/\$\{[^}]*\}/g, '');
      expect(line).not.toMatch(/(^|\s)\*(\s|$|;)/); // no wildcard sources
      expect(line).not.toContain('unsafe-eval');
      // Exactly one Google origin is allowed: the Picker library itself.
      const withoutPickerOrigin = line.split('https://apis.google.com').join('');
      expect(withoutPickerOrigin).not.toContain('.google.com');
    }
  });
});
