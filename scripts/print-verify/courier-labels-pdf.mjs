/**
 * Real-browser Chromium print-to-PDF verification of the courier-label
 * printing pipeline.
 *
 * Bundles `courier-label-fixture.tsx` (the REAL renderer, layout engine and
 * print-document code), evaluates it inside Chromium, prints each scenario to
 * PDF with `preferCSSPageSize` (the browser honours the document's own `@page`
 * rule — no scaling is applied by the test) and then inspects the PDF:
 *
 *   - the page count must equal the number of label pages the pipeline
 *     produced (single labels, multiple labels, continuation pages and a large
 *     bulk job), and
 *   - EVERY page's MediaBox must be exactly the configured label size in
 *     points (mm × 72 / 25.4), proving each label page is exactly one
 *     correctly sized physical page with no merging, shrinking, stretching or
 *     blank pages.
 *
 * This verifies browser PDF generation. It is NOT a physical printer test.
 *
 * Usage: node scripts/print-verify/courier-labels-pdf.mjs
 */
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');

const PT_PER_MM = 72 / 25.4;
const TOLERANCE_PT = 0.75; // PDF rounding, not layout slack.

function parsePdf(buffer) {
  const text = buffer.toString('latin1');
  const pageCount = (text.match(/\/Type\s*\/Page\b(?!s)/g) ?? []).length;
  const mediaBoxes = [...text.matchAll(/\/MediaBox\s*\[\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\]/g)].map(
    (match) => ({ widthPt: Number(match[3]) - Number(match[1]), heightPt: Number(match[4]) - Number(match[2]) }),
  );
  return { pageCount, mediaBoxes };
}

let failures = 0;
function check(name, condition, detail) {
  if (condition) console.log(`  ✓ ${name}`);
  else {
    failures += 1;
    console.error(`  ✗ ${name} — ${detail}`);
  }
}

/**
 * Launches Chromium: the Playwright-managed browser when installed, otherwise
 * an explicit binary (CHROMIUM_EXECUTABLE) or an @sparticuz/chromium binary
 * extracted from npm (useful where browser CDNs are unreachable).
 */
async function launchChromium() {
  try {
    return await chromium.launch();
  } catch {
    // fall through to an explicit or npm-shipped binary
  }
  let executablePath = process.env.CHROMIUM_EXECUTABLE;
  if (!executablePath) {
    try {
      const sparticuz = (await import('@sparticuz/chromium')).default;
      executablePath = await sparticuz.executablePath();
    } catch {
      if (existsSync('/tmp/chromium')) executablePath = '/tmp/chromium';
    }
  }
  if (!executablePath || !existsSync(executablePath)) {
    throw new Error('No Chromium executable available. Run `npx playwright install chromium` or set CHROMIUM_EXECUTABLE.');
  }
  const libDirs = ['/tmp/al2023/lib', '/tmp/lib'].filter((dir) => existsSync(dir));
  if (libDirs.length > 0) {
    process.env.LD_LIBRARY_PATH = [...libDirs, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':');
  }
  return chromium.launch({ executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
}

async function main() {
  const bundle = await build({
    entryPoints: [path.join(here, 'courier-label-fixture.tsx')],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'chrome110',
    jsx: 'automatic',
    alias: { '@': path.join(repoRoot, 'src') },
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'silent',
  });
  const code = bundle.outputFiles[0].text;

  const browser = await launchChromium();
  const scenarios = ['single', 'three', 'continuation', 'custom-size-bottom-barcode', 'barcode-disabled', 'bulk-60'];

  for (const scenario of scenarios) {
    console.log(`\nScenario: ${scenario}`);
    const page = await browser.newPage();
    await page.setContent('<!doctype html><html><head></head><body></body></html>');
    await page.addScriptTag({ content: code });
    const result = await page.evaluate((name) => {
      const verify = window.__courierLabelVerify;
      return verify.buildCourierLabelPrintHtml(name);
    }, scenario);
    await page.setContent(result.html, { waitUntil: 'load' });
    const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
    const { pageCount, mediaBoxes } = parsePdf(pdf);
    const expectedWidthPt = result.widthMm * PT_PER_MM;
    const expectedHeightPt = result.heightMm * PT_PER_MM;

    check(
      `page count is ${result.expectedPages}`,
      pageCount === result.expectedPages,
      `PDF has ${pageCount} page(s)`,
    );
    const wrongBoxes = mediaBoxes.filter(
      (box) =>
        Math.abs(box.widthPt - expectedWidthPt) > TOLERANCE_PT ||
        Math.abs(box.heightPt - expectedHeightPt) > TOLERANCE_PT,
    );
    check(
      `every MediaBox is ${result.widthMm}×${result.heightMm} mm (${expectedWidthPt.toFixed(2)}×${expectedHeightPt.toFixed(2)} pt)`,
      mediaBoxes.length >= pageCount && wrongBoxes.length === 0,
      `${mediaBoxes.length} boxes, wrong: ${JSON.stringify(wrongBoxes.slice(0, 3))}`,
    );
    if (scenario === 'continuation') {
      check('long item list continued onto multiple pages', result.expectedPages > 1, `only ${result.expectedPages} page`);
    }
    await page.close();
  }

  // Large bulk job through the CHUNKED mounting path (the real printDocumentChunked DOM).
  console.log('\nScenario: chunked bulk job (120 labels through mountPagesInChunks)');
  {
    const page = await browser.newPage();
    await page.setContent('<!doctype html><html><head></head><body></body></html>');
    await page.addScriptTag({ content: code });
    const result = await page.evaluate(async () => {
      const verify = window.__courierLabelVerify;
      return verify.buildCourierLabelChunkedDocument(120);
    });
    const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
    const { pageCount, mediaBoxes } = parsePdf(pdf);
    const expectedWidthPt = result.widthMm * PT_PER_MM;
    const expectedHeightPt = result.heightMm * PT_PER_MM;
    check(`page count is ${result.expectedPages}`, pageCount === result.expectedPages, `PDF has ${pageCount} page(s)`);
    const wrongBoxes = mediaBoxes.filter(
      (box) =>
        Math.abs(box.widthPt - expectedWidthPt) > TOLERANCE_PT ||
        Math.abs(box.heightPt - expectedHeightPt) > TOLERANCE_PT,
    );
    check(
      `every MediaBox is ${result.widthMm}×${result.heightMm} mm`,
      mediaBoxes.length >= pageCount && wrongBoxes.length === 0,
      `${mediaBoxes.length} boxes, wrong: ${JSON.stringify(wrongBoxes.slice(0, 3))}`,
    );
    // No trailing blank page: exactly one page per label page, no more.
    check('no unexpected trailing blank page', pageCount === result.expectedPages, `${pageCount} vs ${result.expectedPages}`);
    await page.close();
  }

  await browser.close();
  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log('\nAll courier-label PDF checks passed (browser PDF generation, not a physical printer test).');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
