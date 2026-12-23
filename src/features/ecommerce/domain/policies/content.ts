/**
 * Content safety for CMS-managed storefront content.
 *
 * - Static page content is sanitized server-side before storage: scripts,
 *   styles, iframes, event-handler attributes and javascript:/data: URLs are
 *   removed. The result is conservative, safe HTML — never arbitrary
 *   executable markup.
 * - Banner destination URLs must be http(s) or site-relative paths; anything
 *   else (javascript:, data:, protocol-relative //evil) is rejected.
 */

const ALLOWED_TAGS = new Set([
  'p', 'br', 'strong', 'b', 'em', 'i', 'u', 's', 'ul', 'ol', 'li',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'a', 'span', 'div',
  'table', 'thead', 'tbody', 'tr', 'th', 'td', 'hr',
]);
const ALLOWED_ATTRIBUTES: Record<string, Set<string>> = {
  a: new Set(['href', 'title', 'rel', 'target']),
};

function escapeText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function safeHref(value: string): string | null {
  const trimmed = value.trim();
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('/')) return trimmed;
  return null;
}

/**
 * Sanitizes untrusted HTML with a strict allowlist. Unknown tags are removed
 * (their text content is kept), attributes outside the allowlist are dropped,
 * and links are restricted to http(s)/relative URLs with rel="noopener".
 */
export function sanitizeEcommerceHtml(input: string): string {
  // Drop dangerous elements INCLUDING their content first.
  let html = input.replace(/<\s*(script|style|iframe|object|embed|form|link|meta)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '');
  html = html.replace(/<\s*(script|style|iframe|object|embed|form|link|meta)[^>]*\/?\s*>/gi, '');
  // Remove comments (can hide conditional markup).
  html = html.replace(/<!--[\s\S]*?-->/g, '');

  const output: string[] = [];
  const tagPattern = /<\s*(\/?)\s*([a-zA-Z0-9]+)([^>]*)>/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = tagPattern.exec(html)) !== null) {
    const [full, closing, rawTag, rawAttrs] = match;
    output.push(escapeText(html.slice(lastIndex, match.index)));
    lastIndex = match.index + full.length;
    const tag = rawTag!.toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) continue; // tag dropped; inner text already handled
    if (closing) {
      output.push(`</${tag}>`);
      continue;
    }
    const allowed = ALLOWED_ATTRIBUTES[tag];
    const attrs: string[] = [];
    if (allowed && rawAttrs) {
      const attrPattern = /([a-zA-Z-]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
      let attrMatch: RegExpExecArray | null;
      while ((attrMatch = attrPattern.exec(rawAttrs)) !== null) {
        const name = attrMatch[1]!.toLowerCase();
        if (!allowed.has(name)) continue;
        const value = attrMatch[3] ?? attrMatch[4] ?? '';
        if (name === 'href') {
          const href = safeHref(value);
          if (!href) continue;
          attrs.push(`href="${escapeText(href)}"`);
        } else if (name === 'target') {
          if (value === '_blank') attrs.push('target="_blank"');
        } else if (name === 'rel') {
          continue; // enforced below
        } else {
          attrs.push(`${name}="${escapeText(value)}"`);
        }
      }
    }
    if (tag === 'a') attrs.push('rel="noopener noreferrer"');
    const selfClosing = tag === 'br' || tag === 'hr';
    output.push(selfClosing ? `<${tag}>` : `<${tag}${attrs.length ? ` ${attrs.join(' ')}` : ''}>`);
  }
  output.push(escapeText(html.slice(lastIndex)));
  return output.join('');
}

/**
 * Validates a banner CTA/destination URL. Only http(s) absolute URLs or
 * single-slash site-relative paths are accepted — never javascript:, data:,
 * protocol-relative or backslash tricks.
 */
export function isSafeBannerUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (/[\s<>\\]/.test(trimmed)) return false;
  if (/^https?:\/\/[^\s]+$/i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.username && !parsed.password;
    } catch {
      return false;
    }
  }
  return trimmed.startsWith('/') && !trimmed.startsWith('//');
}

/** Slug for CMS pages: lowercase letters, digits and single hyphens. */
export function normalizePageSlug(value: string): string | null {
  const slug = value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (!slug || slug.length > 160) return null;
  return slug;
}

/** Strips ALL markup for review text — reviews are plain text only. */
export function sanitizePlainText(input: string, maxLength: number): string {
  return input.replace(/<[^>]*>/g, '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, maxLength);
}
