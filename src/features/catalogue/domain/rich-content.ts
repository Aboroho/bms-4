import { DomainError } from '@/lib/errors';
import { sanitizeRichHtml } from '@/lib/rich-text/sanitize';

/**
 * Rich product descriptions.
 *
 * The editor stores a structured TipTap JSON document in
 * `Product.descriptionContent`. HTML is NEVER accepted from the client: this
 * module renders the stored document to HTML on the server and passes the
 * result through the shared allowlist sanitizer, which is what gets persisted
 * as `descriptionHtml` and rendered on the storefront. The legacy plain-text
 * `description` column is preserved untouched for backward compatibility.
 *
 * Images inside content must be regular uploaded assets (/api/uploads/...) or
 * http(s) URLs. data: URLs are rejected — base64 images are never embedded in
 * product content.
 */

export const MAX_RICH_CONTENT_BYTES = 200_000;
export const MAX_RICH_TEXT_LENGTH = 50_000;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type RichNode = { type: string; attrs?: Record<string, Json>; content?: RichNode[]; marks?: Array<{ type: string; attrs?: Record<string, Json> }>; text?: string };

const ALLOWED_NODE_TYPES = new Set([
  'doc', 'paragraph', 'text', 'heading', 'bulletList', 'orderedList', 'listItem',
  'blockquote', 'horizontalRule', 'hardBreak', 'image',
]);
const ALLOWED_MARK_TYPES = new Set(['bold', 'italic', 'underline', 'strike', 'link']);
const ALIGNMENTS = new Set(['left', 'center', 'right']);
const MAX_DEPTH = 12;

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function sanitizeLinkHref(value: Json | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('/')) return trimmed;
  return null;
}

function sanitizeImageSrc(value: Json | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.startsWith('/api/uploads/')) return trimmed;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      return url.protocol === 'http:' || url.protocol === 'https:' ? trimmed : null;
    } catch {
      return null;
    }
  }
  return null; // rejects data:, javascript:, anything else
}

/**
 * Validates and normalizes an untrusted editor document into the allowlisted
 * node shape. Unknown nodes/marks are dropped, depth and size are capped, and
 * unsafe link/image URLs are rejected (images are dropped, links unwrapped).
 * Throws VALIDATION when the document is structurally unusable or oversized.
 */
export function normalizeRichContent(input: unknown): RichNode {
  if (input === null || input === undefined) {
    throw new DomainError('Rich content is required.', 'VALIDATION');
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(input);
  } catch {
    throw new DomainError('Rich content must be a JSON document.', 'VALIDATION');
  }
  if (serialized.length > MAX_RICH_CONTENT_BYTES) {
    throw new DomainError('Rich description content is too large.', 'VALIDATION', {
      fieldErrors: { descriptionContent: ['Rich description content is too large.'] },
    });
  }
  if (typeof input !== 'object' || input === null || (input as RichNode).type !== 'doc') {
    throw new DomainError('Rich content must be a document.', 'VALIDATION', {
      fieldErrors: { descriptionContent: ['Rich content must be a document.'] },
    });
  }
  let textLength = 0;

  const normalizeNode = (node: unknown, depth: number): RichNode | null => {
    if (depth > MAX_DEPTH || typeof node !== 'object' || node === null) return null;
    const raw = node as RichNode;
    if (typeof raw.type !== 'string' || !ALLOWED_NODE_TYPES.has(raw.type)) return null;

    if (raw.type === 'text') {
      if (typeof raw.text !== 'string' || raw.text.length === 0) return null;
      textLength += raw.text.length;
      if (textLength > MAX_RICH_TEXT_LENGTH) {
        throw new DomainError('Rich description text is too long.', 'VALIDATION', {
          fieldErrors: { descriptionContent: ['Rich description text is too long.'] },
        });
      }
      const marks = Array.isArray(raw.marks)
        ? raw.marks.flatMap((mark) => {
            if (!mark || typeof mark.type !== 'string' || !ALLOWED_MARK_TYPES.has(mark.type)) return [];
            if (mark.type === 'link') {
              const href = sanitizeLinkHref(mark.attrs?.href);
              if (!href) return [];
              return [{ type: 'link', attrs: { href } }];
            }
            return [{ type: mark.type }];
          })
        : undefined;
      return { type: 'text', text: raw.text, ...(marks && marks.length ? { marks } : {}) };
    }

    if (raw.type === 'image') {
      const src = sanitizeImageSrc(raw.attrs?.src);
      if (!src) return null; // unsafe image dropped entirely
      const attrs: Record<string, Json> = { src };
      if (typeof raw.attrs?.alt === 'string') attrs.alt = raw.attrs.alt.slice(0, 200);
      if (typeof raw.attrs?.title === 'string') attrs.title = raw.attrs.title.slice(0, 300);
      if (typeof raw.attrs?.alignment === 'string' && ALIGNMENTS.has(raw.attrs.alignment)) attrs.alignment = raw.attrs.alignment;
      const width = raw.attrs?.widthPct;
      if (typeof width === 'number' && [25, 50, 75, 100].includes(width)) attrs.widthPct = width;
      return { type: 'image', attrs };
    }

    if (raw.type === 'horizontalRule' || raw.type === 'hardBreak') return { type: raw.type };

    const attrs: Record<string, Json> = {};
    if (raw.type === 'heading') {
      const level = raw.attrs?.level;
      attrs.level = typeof level === 'number' && [1, 2, 3].includes(level) ? level : 2;
    }
    if (raw.type === 'paragraph' || raw.type === 'heading') {
      const textAlign = raw.attrs?.textAlign;
      if (typeof textAlign === 'string' && ALIGNMENTS.has(textAlign)) attrs.textAlign = textAlign;
    }
    if (raw.type === 'orderedList') {
      const start = raw.attrs?.start;
      if (typeof start === 'number' && Number.isInteger(start) && start >= 1 && start <= 9999) attrs.start = start;
    }
    const content = Array.isArray(raw.content)
      ? raw.content.map((child) => normalizeNode(child, depth + 1)).filter((child): child is RichNode => child !== null)
      : [];
    return { type: raw.type, ...(Object.keys(attrs).length ? { attrs } : {}), ...(content.length ? { content } : {}) };
  };

  const doc = input as RichNode;
  const content = Array.isArray(doc.content)
    ? doc.content.map((child) => normalizeNode(child, 1)).filter((child): child is RichNode => child !== null)
    : [];
  return { type: 'doc', content };
}

/** True when the normalized document contains no visible content at all. */
export function isRichContentEmpty(doc: RichNode): boolean {
  const walk = (node: RichNode): boolean => {
    if (node.type === 'image' || node.type === 'horizontalRule') return false;
    if (node.type === 'text') return (node.text ?? '').trim().length === 0;
    return (node.content ?? []).every(walk);
  };
  return (doc.content ?? []).every(walk);
}

function renderMarks(text: string, marks: RichNode['marks']): string {
  let html = escapeHtml(text);
  for (const mark of marks ?? []) {
    if (mark.type === 'bold') html = `<strong>${html}</strong>`;
    else if (mark.type === 'italic') html = `<em>${html}</em>`;
    else if (mark.type === 'underline') html = `<u>${html}</u>`;
    else if (mark.type === 'strike') html = `<s>${html}</s>`;
    else if (mark.type === 'link') {
      const href = sanitizeLinkHref(mark.attrs?.href);
      if (href) html = `<a href="${escapeHtml(href)}" rel="noopener noreferrer">${html}</a>`;
    }
  }
  return html;
}

function alignmentClass(attrs: Record<string, Json> | undefined): string {
  const alignment = attrs?.textAlign ?? attrs?.alignment;
  return typeof alignment === 'string' && ALIGNMENTS.has(alignment) ? ` class="rt-align-${alignment}"` : '';
}

/** Renders a NORMALIZED document (see normalizeRichContent) to HTML. */
export function renderRichContentToHtml(doc: RichNode): string {
  const renderChildren = (node: RichNode): string => (node.content ?? []).map(renderNode).join('');

  const renderNode = (node: RichNode): string => {
    switch (node.type) {
      case 'text':
        return renderMarks(node.text ?? '', node.marks);
      case 'hardBreak':
        return '<br>';
      case 'horizontalRule':
        return '<hr>';
      case 'paragraph': {
        const inner = renderChildren(node);
        return `<p${alignmentClass(node.attrs)}>${inner || '<br>'}</p>`;
      }
      case 'heading': {
        const level = node.attrs?.level === 1 ? 1 : node.attrs?.level === 3 ? 3 : 2;
        return `<h${level}${alignmentClass(node.attrs)}>${renderChildren(node)}</h${level}>`;
      }
      case 'bulletList':
        return `<ul>${renderChildren(node)}</ul>`;
      case 'orderedList': {
        const start = typeof node.attrs?.start === 'number' && node.attrs.start !== 1 ? ` start="${node.attrs.start}"` : '';
        return `<ol${start}>${renderChildren(node)}</ol>`;
      }
      case 'listItem':
        return `<li>${renderChildren(node)}</li>`;
      case 'blockquote':
        return `<blockquote>${renderChildren(node)}</blockquote>`;
      case 'image': {
        const src = sanitizeImageSrc(node.attrs?.src);
        if (!src) return '';
        const alt = typeof node.attrs?.alt === 'string' ? node.attrs.alt : '';
        const caption = typeof node.attrs?.title === 'string' && node.attrs.title.trim() ? node.attrs.title.trim() : null;
        const widthPct = typeof node.attrs?.widthPct === 'number' ? node.attrs.widthPct : 100;
        const img = `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" class="rt-w-${widthPct}">`;
        const alignClass = alignmentClass(node.attrs);
        return caption
          ? `<figure${alignClass}>${img}<figcaption>${escapeHtml(caption)}</figcaption></figure>`
          : `<figure${alignClass}>${img}</figure>`;
      }
      case 'doc':
        return renderChildren(node);
      default:
        return renderChildren(node);
    }
  };

  return renderNode(doc);
}

/** Plain-text projection of the document (used for legacy description fallback). */
export function richContentToPlainText(doc: RichNode, maxLength = 10_000): string {
  const parts: string[] = [];
  const walk = (node: RichNode): void => {
    if (node.type === 'text') parts.push(node.text ?? '');
    else if (node.type === 'hardBreak') parts.push('\n');
    else {
      for (const child of node.content ?? []) walk(child);
      if (['paragraph', 'heading', 'listItem', 'blockquote'].includes(node.type)) parts.push('\n');
    }
  };
  walk(doc);
  return parts.join('').replace(/\n{3,}/g, '\n\n').trim().slice(0, maxLength);
}

export type BuiltRichDescription = {
  descriptionContent: RichNode;
  descriptionHtml: string;
  plainText: string;
};

/**
 * Full server-side pipeline for a rich description: validate + normalize the
 * editor document, render HTML, sanitize it with the allowlist sanitizer, and
 * project a plain-text version. The returned HTML is the ONLY HTML ever stored
 * or rendered.
 */
export function buildRichDescription(input: unknown): BuiltRichDescription {
  const doc = normalizeRichContent(input);
  // The renderer already escaped every text node and attribute, so the
  // sanitizer must not escape a second time (preserveEntities) — it still
  // enforces the tag/attribute allowlists on the rendered output.
  const html = sanitizeRichHtml(renderRichContentToHtml(doc), { allowImages: true, preserveEntities: true });
  return { descriptionContent: doc, descriptionHtml: html, plainText: richContentToPlainText(doc) };
}
