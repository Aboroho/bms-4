/**
 * Allowlist HTML sanitizer shared by every surface that stores or renders
 * user-authored formatted content (CMS static pages, product rich
 * descriptions). Never render unsanitized user HTML — sanitize on write and
 * only ever render the sanitized result.
 *
 * Conservative by design: unknown tags are removed (text kept), attributes
 * outside the per-tag allowlist are dropped, links are restricted to
 * http(s)/relative URLs and always carry rel="noopener noreferrer". Images are
 * only allowed when the caller opts in (`allowImages`) and only from the
 * first-party upload path or http(s) — never data:/javascript: URLs.
 */

const BASE_TAGS = [
  'p', 'br', 'strong', 'b', 'em', 'i', 'u', 's', 'ul', 'ol', 'li',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'a', 'span', 'div',
  'table', 'thead', 'tbody', 'tr', 'th', 'td', 'hr',
] as const;
const IMAGE_TAGS = ['img', 'figure', 'figcaption'] as const;

const ALLOWED_ATTRIBUTES: Record<string, Set<string>> = {
  a: new Set(['href', 'title', 'rel', 'target']),
  img: new Set(['src', 'alt', 'title', 'width', 'height', 'class']),
  p: new Set(['class']),
  h1: new Set(['class']),
  h2: new Set(['class']),
  h3: new Set(['class']),
  figure: new Set(['class']),
};

/** Class tokens a sanitized document may carry (editor alignment). */
const ALLOWED_CLASSES = new Set(['rt-align-left', 'rt-align-center', 'rt-align-right', 'rt-w-25', 'rt-w-50', 'rt-w-75', 'rt-w-100']);

export type SanitizeRichHtmlOptions = {
  /** Allow img/figure/figcaption with safe src only. Default false. */
  allowImages?: boolean;
  /**
   * Skip re-escaping text segments and attribute values. ONLY for HTML that
   * was already fully escaped by the trusted renderer (see
   * features/catalogue/domain/rich-content.ts) — never for raw user input.
   * Prevents double-escaping (&lt; becoming &amp;lt;) of entities.
   */
  preserveEntities?: boolean;
};

function escapeText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function safeHref(value: string): string | null {
  const trimmed = value.trim();
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('/')) return trimmed;
  return null;
}

function safeImageSrc(value: string): string | null {
  const trimmed = value.trim();
  // Uploaded assets served from this origin, or plain http(s). Never data:
  // URLs — base64 images must not be embedded in stored content.
  if (trimmed.startsWith('/api/uploads/') || trimmed.startsWith('/media/')) return trimmed;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      return url.protocol === 'http:' || url.protocol === 'https:' ? trimmed : null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Sanitizes untrusted HTML with a strict allowlist.
 */
export function sanitizeRichHtml(input: string, options: SanitizeRichHtmlOptions = {}): string {
  const allowedTags = new Set<string>(options.allowImages ? [...BASE_TAGS, ...IMAGE_TAGS] : [...BASE_TAGS]);
  // Drop dangerous elements INCLUDING their content first.
  let html = input.replace(/<\s*(script|style|iframe|object|embed|form|link|meta)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '');
  html = html.replace(/<\s*(script|style|iframe|object|embed|form|link|meta)[^>]*\/?\s*>/gi, '');
  // Remove comments (can hide conditional markup).
  html = html.replace(/<!--[\s\S]*?-->/g, '');

  const preserveEntities = options.preserveEntities === true;
  const output: string[] = [];
  const tagPattern = /<\s*(\/?)\s*([a-zA-Z0-9]+)([^>]*)>/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = tagPattern.exec(html)) !== null) {
    const [full, closing, rawTag, rawAttrs] = match;
    const textSegment = html.slice(lastIndex, match.index);
    output.push(preserveEntities ? textSegment : escapeText(textSegment));
    lastIndex = match.index + full.length;
    const tag = rawTag!.toLowerCase();
    if (!allowedTags.has(tag)) continue;
    if (closing) {
      if (tag !== 'br' && tag !== 'hr' && tag !== 'img') output.push(`</${tag}>`);
      continue;
    }
    const allowed = ALLOWED_ATTRIBUTES[tag];
    const attrs: string[] = [];
    let hasSrc = false;
    if (allowed && rawAttrs) {
      const attrPattern = /([a-zA-Z-]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
      let attrMatch: RegExpExecArray | null;
      while ((attrMatch = attrPattern.exec(rawAttrs)) !== null) {
        const name = attrMatch[1]!.toLowerCase();
        if (!allowed.has(name)) continue;
        const value = attrMatch[3] ?? attrMatch[4] ?? '';
        const encode = (text: string) => (preserveEntities ? text : escapeText(text));
        if (name === 'href') {
          const href = safeHref(value);
          if (!href) continue;
          attrs.push(`href="${encode(href)}"`);
        } else if (name === 'src') {
          const src = safeImageSrc(value);
          if (!src) continue;
          hasSrc = true;
          attrs.push(`src="${encode(src)}"`);
        } else if (name === 'alt' || name === 'title') {
          attrs.push(`${name}="${encode(value)}"`);
        } else if (name === 'width' || name === 'height') {
          if (/^\d{1,5}$/.test(value)) attrs.push(`${name}="${value}"`);
        } else if (name === 'class') {
          const classes = value.split(/\s+/).filter((token) => ALLOWED_CLASSES.has(token));
          if (classes.length) attrs.push(`class="${classes.join(' ')}"`);
        } else if (name === 'target') {
          if (value === '_blank') attrs.push('target="_blank"');
        } else if (name === 'rel') {
          continue; // enforced below
        } else {
          attrs.push(`${name}="${encode(value)}"`);
        }
      }
    }
    // An image whose src was rejected (data:, javascript:, …) is dropped
    // entirely — never emitted as a broken, src-less <img>.
    if (tag === 'img' && !hasSrc) continue;
    if (tag === 'a') attrs.push('rel="noopener noreferrer"');
    const selfClosing = tag === 'br' || tag === 'hr' || tag === 'img';
    output.push(selfClosing ? `<${tag}${attrs.length ? ` ${attrs.join(' ')}` : ''}>` : `<${tag}${attrs.length ? ` ${attrs.join(' ')}` : ''}>`);
  }
  const tail = html.slice(lastIndex);
  output.push(preserveEntities ? tail : escapeText(tail));
  return output.join('');
}

/** Strips ALL markup for plain-text surfaces (review bodies, summaries). */
export function stripHtmlToText(input: string, maxLength: number): string {
  return input.replace(/<[^>]*>/g, '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, maxLength);
}
