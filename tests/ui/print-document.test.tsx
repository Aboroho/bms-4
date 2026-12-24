import { describe, expect, it } from 'vitest';
import * as React from 'react';
import {
  buildPrintShellHtml,
  chunkPrintPages,
  mountPagesInChunks,
  resolvePrintPageCss,
  PRINT_CHUNK_SIZE,
} from '@/features/pos/ui/components/printing/print-document';
import { defaultPrintDocumentSettings, thermalPrintPageCss } from '@/features/pos/shared';

describe('print document shell', () => {
  it('contains only the printable document, its @page rule and base resets', () => {
    const html = buildPrintShellHtml({ title: 'Labels <A&B>', pageCss: '@page { size: 100mm 50mm; margin: 0; }' });
    expect(html).toContain('@page { size: 100mm 50mm; margin: 0; }');
    expect(html).toContain('&lt;A&amp;B&gt;');
    expect(html).toContain('box-sizing: border-box');
    expect(html).not.toContain('sidebar');
    expect(html.endsWith('</html>')).toBe(true);
  });

  it('keeps a static page rule untouched', () => {
    const doc = new DOMParser().parseFromString('<html><body><div data-print-document="courier-label"></div></body></html>', 'text/html');
    expect(resolvePrintPageCss(doc, '@page { size: 100mm 50mm; margin: 0; }')).toBe(
      '@page { size: 100mm 50mm; margin: 0; }',
    );
  });

  it('measures a thermal receipt after layout and states an explicit page height', () => {
    const doc = new DOMParser().parseFromString(
      '<html><body><div data-print-document="thermal-invoice"></div></body></html>',
      'text/html',
    );
    const root = doc.querySelector<HTMLElement>('[data-print-document]')!;
    // jsdom has no layout engine; a stubbed measurement stands in for the browser.
    root.getBoundingClientRect = () => ({ height: 760.5 * (96 / 25.4) }) as DOMRect;

    const thermal = defaultPrintDocumentSettings('thermal-invoice');
    const css = resolvePrintPageCss(doc, (element) => thermalPrintPageCss(thermal, element.getBoundingClientRect().height));
    expect(css).toContain('size: 80mm 761.5mm');
    expect(css).not.toContain('auto');
  });

  it('refuses to print a document without a root element', () => {
    const doc = new DOMParser().parseFromString('<html><body></body></html>', 'text/html');
    expect(() => resolvePrintPageCss(doc, () => '@page {}')).toThrow(/could not be measured/);
  });
});

describe('chunked print rendering', () => {
  it('splits a job into bounded chunks without losing or reordering a page', () => {
    const pages = Array.from({ length: 105 }, (_, index) => index);
    const chunks = chunkPrintPages(pages, 25);
    expect(chunks.map((chunk) => chunk.length)).toEqual([25, 25, 25, 25, 5]);
    expect(chunks.flat()).toEqual(pages);
    // There is no arbitrary cap: a huge job still chunks completely.
    expect(chunkPrintPages(Array.from({ length: 1000 }, (_, index) => index)).flat()).toHaveLength(1000);
    expect(PRINT_CHUNK_SIZE).toBeGreaterThan(0);
  });

  it('mounts every page in bounded chunks, in order, with progress and safe cleanup', async () => {
    const doc = document.implementation.createHTMLDocument('print');
    const container = doc.createElement('div');
    container.setAttribute('data-print-document', 'courier-label');
    doc.body.appendChild(container);

    const pages = Array.from({ length: 60 }, (_, index) =>
      React.createElement('article', { key: index, className: 'print-page', 'data-page': index }, `page-${index}`),
    );
    const progress: [number, number][] = [];
    const mounted = await mountPagesInChunks({
      doc,
      container,
      pages,
      view: window,
      chunkSize: 25,
      onProgress: (done, total) => progress.push([done, total]),
    });

    // Every page is present exactly once, in order, inside bounded chunk wrappers.
    const articles = container.querySelectorAll('article.print-page');
    expect(articles).toHaveLength(60);
    expect(Array.from(articles).map((article) => article.getAttribute('data-page'))).toEqual(
      Array.from({ length: 60 }, (_, index) => String(index)),
    );
    const chunks = container.querySelectorAll(':scope > .print-chunk');
    expect(chunks).toHaveLength(3);
    expect(Array.from(chunks).map((chunk) => chunk.children.length)).toEqual([25, 25, 10]);
    // Progress is reported after every chunk.
    expect(progress).toEqual([[25, 60], [50, 60], [60, 60]]);
    // Cleanup unmounts every chunk root safely, and twice is not an error.
    mounted.cleanup();
    expect(() => mounted.cleanup()).not.toThrow();
  });

  it('reports progress for a job smaller than one chunk', async () => {
    const doc = document.implementation.createHTMLDocument('print');
    const container = doc.createElement('div');
    doc.body.appendChild(container);
    const progress: number[] = [];
    await mountPagesInChunks({
      doc,
      container,
      pages: [React.createElement('article', { key: 0, className: 'print-page' }, 'only')],
      view: window,
      onProgress: (done) => progress.push(done),
    });
    expect(progress).toEqual([1]);
    expect(container.querySelectorAll('article.print-page')).toHaveLength(1);
  });
});
