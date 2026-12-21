import { describe, expect, it } from 'vitest';
import { buildPrintShellHtml, resolvePrintPageCss } from '@/features/pos/ui/components/printing/print-document';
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
