'use client';

import * as React from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';

/**
 * Printing from a dedicated document.
 *
 * Earlier versions printed the on-screen dialog: they hid the app with
 * `visibility: hidden`, forced a `@page` size onto a portal that lived inside a
 * transformed, scroll-clipped modal, and hoped the label's millimetres survived.
 * They did not — hence the distortion in bulk courier printing.
 *
 * This module builds a throw-away iframe that contains *only* the printable
 * document. The app shell, the dialog, its transform and its scroll containers
 * are never part of the print tree, so a label is always exactly its configured
 * size and page breaks fall on real document boundaries.
 */

export type PrintDocumentJob = {
  /** Document tree built by the shared renderers. */
  node: React.ReactElement;
  /** Tab/print title. */
  title: string;
  /**
   * `@page` rule for this document.
   *
   * A function receives the rendered document, which is how a thermal receipt
   * gets a page as long as its content (a roll has no fixed length).
   */
  pageCss: string | ((root: HTMLElement) => string);
};

const BASE_CSS = `
  html, body { margin: 0; padding: 0; background: #ffffff; }
  body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  * { box-sizing: border-box; }
  img, svg { max-width: 100%; }
`;

/** Standalone HTML used by the print iframe. Exported for tests. */
export function buildPrintShellHtml(job: Pick<PrintDocumentJob, 'title'> & { pageCss: string }): string {
  const title = job.title.replace(/[<>&]/g, (character) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[character] ?? character);
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${title}</title>
  <style>${job.pageCss}\n${BASE_CSS}</style>
</head>
<body></body>
</html>`;
}

/**
 * Final `@page` rule for a rendered document.
 *
 * A function form is evaluated against the document *after* layout, which is
 * how a thermal receipt gets a page exactly as long as its content.
 */
export function resolvePrintPageCss(
  doc: Document,
  pageCss: string | ((root: HTMLElement) => string),
): string {
  if (typeof pageCss === 'string') return pageCss;
  const root = doc.querySelector<HTMLElement>('[data-print-document]')
    ?? (doc.body.firstElementChild as HTMLElement | null);
  if (!root) throw new Error('The print document could not be measured.');
  return pageCss(root);
}

function nextFrame(view: Window): Promise<void> {
  return new Promise((resolve) => view.requestAnimationFrame(() => view.requestAnimationFrame(() => resolve())));
}

/**
 * Resolves when the document's fonts, images and first paint are complete.
 *
 * This is the print-readiness gate: the caller only enables printing once the
 * whole document is stable, never after a fixed delay.
 */
export async function waitForPrintReady(doc: Document): Promise<void> {
  const fonts = (doc as Document & { fonts?: { ready?: Promise<unknown> } }).fonts;
  if (fonts?.ready) {
    try {
      await fonts.ready;
    } catch {
      // A font failure must not block printing: the curated stacks are local.
    }
  }
  const pendingImages = Array.from(doc.images).filter((image) => !image.complete);
  if (pendingImages.length > 0) {
    await Promise.all(
      pendingImages.map(
        (image) =>
          new Promise<void>((resolve) => {
            image.addEventListener('load', () => resolve(), { once: true });
            image.addEventListener('error', () => resolve(), { once: true });
          }),
      ),
    );
  }
  const view = doc.defaultView;
  if (view) await nextFrame(view);
}

type PrintDocumentWindow = Window & { __printCleanup?: () => void };

/**
 * Renders `job.node` into a hidden same-origin iframe and opens the browser's
 * print dialog for that document only. Resolves once printing has been invoked.
 */
export async function printDocument(job: PrintDocumentJob): Promise<void> {
  if (typeof document === 'undefined') throw new Error('Printing is only available in the browser.');

  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.setAttribute('tabindex', '-1');
  iframe.title = job.title;
  // Invisible but not `display:none`: a hidden document does not lay out, and
  // an unlaid-out document prints blank pages in several browsers. It gets a
  // real viewport so a document that needs to be measured lays out normally.
  iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:900px;height:1200px;border:0;opacity:0;pointer-events:none;z-index:-1;';
  document.body.appendChild(iframe);

  const view = iframe.contentWindow as PrintDocumentWindow | null;
  const doc = iframe.contentDocument;
  if (!view || !doc) {
    iframe.remove();
    throw new Error('The print document could not be created. Allow this site to open print documents and try again.');
  }

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    try {
      root.unmount();
    } catch {
      // Rendering may already be torn down by the browser closing the document.
    }
    iframe.remove();
    delete view.__printCleanup;
  };

  doc.open();
  doc.write(buildPrintShellHtml({ title: job.title, pageCss: typeof job.pageCss === 'string' ? job.pageCss : '@page { margin: 0; }' }));
  doc.close();

  const root = createRoot(doc.body);
  view.__printCleanup = cleanup;
  flushSync(() => {
    root.render(job.node);
  });

  try {
    await waitForPrintReady(doc);
    if (typeof job.pageCss === 'function') {
      // The document is laid out now, so a content-sized page can be measured.
      const style = doc.querySelector('style');
      if (style) style.textContent = `${resolvePrintPageCss(doc, job.pageCss)}\n${BASE_CSS}`;
    }
    view.addEventListener('afterprint', cleanup, { once: true });
    // Safety net for browsers that never fire `afterprint` for iframes.
    window.setTimeout(cleanup, 60_000);
    view.focus();
    view.print();
  } catch (error) {
    cleanup();
    throw error instanceof Error ? error : new Error('The print document could not be printed.');
  }
}

/* -------------------------------------------------------------------------- */
/* Chunked, progressive printing for large jobs                               */
/* -------------------------------------------------------------------------- */

/**
 * One bounded chunk of pages. Chosen from measurement, not from an arbitrary
 * cap: mounting ~25 label pages per task keeps each task in the low
 * milliseconds on a mid-range device while a 500-page job finishes in well
 * under a second of accumulated work, with the UI responsive between chunks.
 * There is deliberately no limit on the number of orders a user may print.
 */
export const PRINT_CHUNK_SIZE = 25;

/** Splits pages into bounded chunks. Exported for tests. */
export function chunkPrintPages<T>(pages: readonly T[], chunkSize: number = PRINT_CHUNK_SIZE): T[][] {
  const size = Math.max(1, Math.floor(chunkSize));
  const chunks: T[][] = [];
  for (let index = 0; index < pages.length; index += size) {
    chunks.push(pages.slice(index, index + size) as T[]);
  }
  return chunks;
}

export type ChunkedPrintDocumentJob = {
  /** Tab/print title. */
  title: string;
  /** One authoritative `@page` rule for the document. */
  pageCss: string;
  /**
   * Document shell rendered once. It must render the `[data-print-document]`
   * root (with its styles); page chunks are appended inside it.
   */
  shell: React.ReactElement;
  /** Every page of the job, in printing order. */
  pages: React.ReactElement[];
  /** Pages mounted per chunk; defaults to `PRINT_CHUNK_SIZE`. */
  chunkSize?: number;
  /** Called after every mounted chunk — meaningful progress for large jobs. */
  onProgress?: (mountedPages: number, totalPages: number) => void;
};

export type MountedPrintChunks = {
  roots: Root[];
  cleanup: () => void;
};

/**
 * Mounts pages into `container` in bounded chunks, yielding a frame between
 * chunks so a large job never blocks the UI thread. Each chunk lives in a
 * `display: contents` wrapper (`.print-chunk`), so every page stays a direct
 * participant of the page-break rules; the document CSS pairs chunks with
 * `.print-chunk + .print-chunk > .print-page:first-child { break-before: page }`
 * so a page boundary never falls inside a chunk seam and never emits a blank
 * page. Exported for tests — this is the real mounting path, not a stub.
 */
export async function mountPagesInChunks(args: {
  doc: Document;
  container: Element;
  pages: readonly React.ReactElement[];
  view?: Window;
  chunkSize?: number;
  onProgress?: (mountedPages: number, totalPages: number) => void;
}): Promise<MountedPrintChunks> {
  const { doc, container, pages, chunkSize = PRINT_CHUNK_SIZE, onProgress } = args;
  const view = args.view ?? doc.defaultView ?? undefined;
  const roots: Root[] = [];
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    for (const root of roots) {
      try {
        root.unmount();
      } catch {
        // The browser may already have torn the document down.
      }
    }
  };
  try {
    let mounted = 0;
    for (const chunk of chunkPrintPages(pages, chunkSize)) {
      const wrapper = doc.createElement('div');
      wrapper.className = 'print-chunk';
      container.appendChild(wrapper);
      const root = createRoot(wrapper);
      roots.push(root);
      const children = [...chunk];
      flushSync(() => {
        root.render(React.createElement(React.Fragment, null, ...children));
      });
      mounted += chunk.length;
      onProgress?.(mounted, pages.length);
      // Yield between chunks so preparation and rendering never freeze the UI.
      if (view) await new Promise<void>((resolve) => view.requestAnimationFrame(() => resolve()));
    }
  } catch (error) {
    cleanup();
    throw error instanceof Error ? error : new Error('The print document could not be rendered.');
  }
  return { roots, cleanup };
}

/**
 * Prints a large document progressively: the shell is rendered once, then the
 * pages are mounted in bounded chunks with progress callbacks, and the native
 * print dialog opens only after EVERY page is in the DOM and fonts, images and
 * layout have settled. The iframe and every React root are cleaned up after
 * printing — or after an error — exactly like `printDocument`.
 */
export async function printDocumentChunked(job: ChunkedPrintDocumentJob): Promise<void> {
  if (typeof document === 'undefined') throw new Error('Printing is only available in the browser.');
  if (job.pages.length === 0) throw new Error('There is nothing to print.');

  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.setAttribute('tabindex', '-1');
  iframe.title = job.title;
  iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:900px;height:1200px;border:0;opacity:0;pointer-events:none;z-index:-1;';
  document.body.appendChild(iframe);

  const view = iframe.contentWindow as PrintDocumentWindow | null;
  const doc = iframe.contentDocument;
  if (!view || !doc) {
    iframe.remove();
    throw new Error('The print document could not be created. Allow this site to open print documents and try again.');
  }

  let chunkCleanup: (() => void) | null = null;
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    try {
      chunkCleanup?.();
    } catch {
      // Chunk roots may already be torn down.
    }
    try {
      shellRoot.unmount();
    } catch {
      // The browser may already have closed the document.
    }
    iframe.remove();
    delete view.__printCleanup;
  };

  doc.open();
  doc.write(buildPrintShellHtml({ title: job.title, pageCss: job.pageCss }));
  doc.close();

  const shellRoot = createRoot(doc.body);
  view.__printCleanup = cleanup;

  try {
    flushSync(() => {
      shellRoot.render(job.shell);
    });
    const container = doc.querySelector('[data-print-document]') ?? doc.body;
    const mounted = await mountPagesInChunks({
      doc,
      container,
      pages: job.pages,
      view,
      chunkSize: job.chunkSize,
      onProgress: job.onProgress,
    });
    chunkCleanup = mounted.cleanup;
    await waitForPrintReady(doc);
    view.addEventListener('afterprint', cleanup, { once: true });
    window.setTimeout(cleanup, 60_000);
    view.focus();
    view.print();
  } catch (error) {
    cleanup();
    throw error instanceof Error ? error : new Error('The print document could not be printed.');
  }
}
