import { describe, expect, it } from 'vitest';
import {
  buildRichDescription,
  isRichContentEmpty,
  normalizeRichContent,
  renderRichContentToHtml,
  richContentToPlainText,
} from '@/features/catalogue/domain/rich-content';
import { sanitizeRichHtml } from '@/lib/rich-text/sanitize';
import { DomainError } from '@/lib/errors';

/**
 * Rich product description pipeline: the editor document (TipTap JSON) is the
 * only accepted format, HTML is rendered server-side from an allowlist and
 * passed through the sanitizer before storage. Legacy plain-text descriptions
 * keep working; unsafe content is dropped, never stored.
 */

const doc = (content: unknown[]) => ({ type: 'doc', content });
const para = (text: string, marks?: unknown[]) => ({ type: 'paragraph', content: [{ type: 'text', text, ...(marks ? { marks } : {}) }] });

describe('normalizeRichContent', () => {
  it('accepts a valid document and keeps formatting marks', () => {
    const normalized = normalizeRichContent(doc([para('Hello', [{ type: 'bold' }, { type: 'underline' }])]));
    expect(normalized.type).toBe('doc');
    expect(normalized.content?.[0]?.content?.[0]?.marks).toEqual([{ type: 'bold' }, { type: 'underline' }]);
  });

  it('rejects non-document input and oversized documents', () => {
    expect(() => normalizeRichContent('plain string')).toThrow(DomainError);
    expect(() => normalizeRichContent({ type: 'paragraph' })).toThrow(DomainError);
    expect(() => normalizeRichContent(null)).toThrow(DomainError);
    const huge = doc(Array.from({ length: 5000 }, () => para('x'.repeat(100))));
    expect(() => normalizeRichContent(huge)).toThrow(/too large/i);
  });

  it('drops unknown node and mark types instead of storing them', () => {
    const normalized = normalizeRichContent(doc([
      { type: 'script', content: [{ type: 'text', text: 'alert(1)' }] },
      para('Safe', [{ type: 'blink' }, { type: 'italic' }]),
    ]));
    expect(JSON.stringify(normalized)).not.toContain('script');
    expect(JSON.stringify(normalized)).not.toContain('blink');
    expect(JSON.stringify(normalized)).toContain('italic');
  });

  it('keeps uploaded images and http(s) images but never data: URLs', () => {
    const normalized = normalizeRichContent(doc([
      { type: 'image', attrs: { src: '/api/uploads/abc.png', alt: 'A bag', alignment: 'center', widthPct: 50, title: 'Our tote' } },
      { type: 'image', attrs: { src: 'https://cdn.example.com/pic.jpg' } },
      { type: 'image', attrs: { src: 'data:image/png;base64,AAAA' } },
      { type: 'image', attrs: { src: 'javascript:alert(1)' } },
    ]));
    const images = normalized.content ?? [];
    expect(images).toHaveLength(2);
    expect(images[0]?.attrs).toEqual({ src: '/api/uploads/abc.png', alt: 'A bag', title: 'Our tote', alignment: 'center', widthPct: 50 });
    expect(JSON.stringify(normalized)).not.toContain('data:');
    expect(JSON.stringify(normalized)).not.toContain('javascript:');
  });

  it('unwraps unsafe link marks but keeps safe ones', () => {
    const normalized = normalizeRichContent(doc([
      para('bad', [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }]),
      para('good', [{ type: 'link', attrs: { href: 'https://example.com/x' } }]),
      para('rel', [{ type: 'link', attrs: { href: '/pages/about' } }]),
    ]));
    expect(JSON.stringify(normalized)).not.toContain('javascript:');
    expect(JSON.stringify(normalized)).toContain('https://example.com/x');
    expect(JSON.stringify(normalized)).toContain('/pages/about');
  });
});

describe('renderRichContentToHtml + buildRichDescription', () => {
  it('renders the allowlisted elements with alignment, captions and widths', () => {
    const built = buildRichDescription(doc([
      { type: 'heading', attrs: { level: 2, textAlign: 'center' }, content: [{ type: 'text', text: 'Care' }] },
      para('Wipe clean.', [{ type: 'bold' }]),
      { type: 'bulletList', content: [{ type: 'listItem', content: [para('No bleach')] }] },
      { type: 'blockquote', content: [para('Handmade')] },
      { type: 'horizontalRule' },
      { type: 'image', attrs: { src: '/api/uploads/x.png', alt: 'Tote', title: 'Blue tote', alignment: 'right', widthPct: 25 } },
    ]));
    expect(built.descriptionHtml).toContain('<h2 class="rt-align-center">Care</h2>');
    expect(built.descriptionHtml).toContain('<strong>Wipe clean.</strong>');
    expect(built.descriptionHtml).toContain('<ul><li><p>No bleach</p></li></ul>');
    expect(built.descriptionHtml).toContain('<blockquote><p>Handmade</p></blockquote>');
    expect(built.descriptionHtml).toContain('<hr>');
    expect(built.descriptionHtml).toContain('<figure class="rt-align-right"><img src="/api/uploads/x.png" alt="Tote" class="rt-w-25"><figcaption>Blue tote</figcaption></figure>');
    expect(built.plainText).toContain('Care');
    expect(built.plainText).toContain('Wipe clean.');
  });

  it('escapes HTML embedded in text — injected markup can never survive', () => {
    const built = buildRichDescription(doc([para('<script>alert(1)</script><img src=x onerror=y>')]));
    expect(built.descriptionHtml).not.toContain('<script>');
    expect(built.descriptionHtml).not.toContain('<img');
    expect(built.descriptionHtml).toContain('&lt;script&gt;');
    expect(built.descriptionHtml).toContain('&lt;img');
  });

  it('never embeds base64 images into stored content', () => {
    const built = buildRichDescription(doc([{ type: 'image', attrs: { src: 'data:image/png;base64,QUJD' } }]));
    expect(built.descriptionHtml).not.toContain('base64');
    expect(JSON.stringify(built.descriptionContent)).not.toContain('base64');
  });

  it('adds rel=noopener to links', () => {
    const built = buildRichDescription(doc([para('shop', [{ type: 'link', attrs: { href: 'https://example.com' } }])]));
    expect(built.descriptionHtml).toContain('rel="noopener noreferrer"');
  });

  it('renders an empty-but-valid document as empty HTML and detects emptiness', () => {
    const built = buildRichDescription(doc([{ type: 'paragraph' }]));
    expect(isRichContentEmpty(built.descriptionContent)).toBe(true);
    const withImage = normalizeRichContent(doc([{ type: 'image', attrs: { src: '/api/uploads/a.png' } }]));
    expect(isRichContentEmpty(withImage)).toBe(false);
  });
});

describe('legacy plain-text compatibility', () => {
  it('projects a plain-text version for the legacy description column', () => {
    const built = buildRichDescription(doc([para('Line one.'), para('Line two.')]));
    expect(richContentToPlainText(built.descriptionContent)).toBe('Line one.\nLine two.');
    expect(built.plainText).toBe('Line one.\nLine two.');
  });
});

describe('shared sanitizer', () => {
  it('removes dangerous elements, event attributes and unsafe URLs', () => {
    const dirty = '<p onclick="x()">Hi<script>alert(1)</script><a href="javascript:1">bad</a><a href="https://ok.example">ok</a></p>';
    const clean = sanitizeRichHtml(dirty);
    expect(clean).not.toContain('script');
    expect(clean).not.toContain('onclick');
    expect(clean).not.toContain('javascript:');
    expect(clean).toContain('href="https://ok.example"');
    expect(clean).toContain('rel="noopener noreferrer"');
  });

  it('only allows images when opted in and only safe sources', () => {
    expect(sanitizeRichHtml('<img src="/api/uploads/a.png" onerror="x">')).not.toContain('img');
    const withImages = sanitizeRichHtml('<img src="/api/uploads/a.png" onerror="x" class="rt-w-50 evil">', { allowImages: true });
    expect(withImages).toContain('src="/api/uploads/a.png"');
    expect(withImages).not.toContain('onerror');
    expect(withImages).toContain('class="rt-w-50"');
    expect(withImages).not.toContain('evil');
    expect(sanitizeRichHtml('<img src="data:image/png;base64,x">', { allowImages: true })).not.toContain('img');
  });
});
