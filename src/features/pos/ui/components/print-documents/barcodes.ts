import JsBarcode from 'jsbarcode';
import { renderEan13Svg } from '@/lib/ean13-svg';
import { can } from '@/lib/auth/authorize';

/**
 * Barcode artwork for printed documents.
 *
 * Artwork is produced synchronously and memoised, never in a component effect:
 * a label is ready as soon as it has been rendered, and the same value is not
 * encoded twice for the preview and the print document.
 */

export type BarcodeArtwork = {
  /** Serialised SVG markup, ready for `dangerouslySetInnerHTML`. */
  svg: string;
  /** Module count including quiet zones; used for scannability checks. */
  modules: number;
  /** Horizontal module size in mm at the requested print width. */
  moduleWidthMm: number;
  /** Non-fatal scannability concern (e.g. very narrow bars). */
  warning: string | null;
  error: null;
};

export type BarcodeFailure = { svg: null; modules: number; moduleWidthMm: number; warning: string | null; error: string };

export type BarcodeResult = BarcodeArtwork | BarcodeFailure;

/** Code 128 needs at least ~0.15 mm per module to stay printable; below that bars merge. */
export const MIN_CODE128_MODULE_MM = 0.15;
/** Recommended module size for reliable scanning. */
export const RECOMMENDED_CODE128_MODULE_MM = 0.25;

const cache = new Map<string, BarcodeResult>();
const CACHE_LIMIT = 4000;

/** Test/debug hook: how many artwork entries are currently memoised. */
export function barcodeCacheSize(): number {
  return cache.size;
}

export function clearBarcodeCache(): void {
  cache.clear();
}

function remember(key: string, result: BarcodeResult): BarcodeResult {
  if (cache.size >= CACHE_LIMIT) cache.clear();
  cache.set(key, result);
  return result;
}

/**
 * Renders a Code 128 barcode to standalone SVG markup.
 *
 * The artwork is encoded once at module width 1 and scaled by the document, so
 * the same string can serve a 40 mm label and a 300 mm label without regrowth.
 * `quietZoneModules` keeps the mandatory light margin; text is rendered by the
 * document (not inside the SVG) so scaling can never stretch the digits.
 */
export function renderCode128Svg(value: string): BarcodeResult {
  const trimmed = value.trim();
  if (!trimmed) {
    return { svg: null, modules: 0, moduleWidthMm: 0, warning: null, error: 'No consignment ID to encode.' };
  }
  const key = `code128:${trimmed}`;
  const cached = cache.get(key);
  if (cached) return cached;

  if (typeof document === 'undefined') {
    return { svg: null, modules: 0, moduleWidthMm: 0, warning: null, error: 'Barcode rendering needs a browser.' };
  }

  try {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    JsBarcode(svg, trimmed, {
      format: 'CODE128',
      width: 1,
      height: 40,
      displayValue: false,
      // The quiet zone is applied by the document in real millimetres, so the
      // encoded artwork itself carries no padding and can be scaled exactly.
      margin: 0,
      background: '#ffffff',
      lineColor: '#000000',
      valid: () => {},
    });
    // jsbarcode writes a CSS length ("266px"); the viewBox carries the same
    // number in module units. Reading either one keeps the scannability check
    // honest instead of silently treating every barcode as a single module.
    const viewBoxWidth = Number.parseFloat((svg.getAttribute('viewBox') ?? '').split(/\s+/)[2] ?? '');
    const attributeWidth = Number.parseFloat(svg.getAttribute('width') ?? '');
    const modules = Math.round(Number.isFinite(viewBoxWidth) ? viewBoxWidth : attributeWidth) || 1;
    const markup = new XMLSerializer()
      .serializeToString(svg)
      // Bars fill exactly the millimetre box the document gives them; the
      // human-readable value is rendered as document text, never as SVG.
      .replace('<svg ', '<svg preserveAspectRatio="none" ');
    return remember(key, { svg: markup, modules, moduleWidthMm: 0, warning: null, error: null });
  } catch {
    const failure: BarcodeFailure = {
      svg: null,
      modules: 0,
      moduleWidthMm: 0,
      warning: null,
      error: 'Barcode unavailable for this value.',
    };
    return remember(key, failure);
  }
}

/** Applies the printed width to cached artwork and checks bar density. */
export function fitCode128ToWidth(artwork: BarcodeArtwork, widthMm: number): BarcodeResult {
  if (widthMm <= 0) {
    return { svg: null, modules: 0, moduleWidthMm: 0, warning: null, error: 'The barcode area has no width on this label.' };
  }
  const moduleWidthMm = widthMm / artwork.modules;
  if (moduleWidthMm < MIN_CODE128_MODULE_MM) {
    return {
      svg: null,
      modules: artwork.modules,
      moduleWidthMm,
      warning: null,
      error: `The value needs ${artwork.modules} modules, which would be ${moduleWidthMm.toFixed(2)} mm wide. Widen the label or the barcode area.`,
    };
  }
  const warning = moduleWidthMm < RECOMMENDED_CODE128_MODULE_MM
    ? `Very narrow bars (${moduleWidthMm.toFixed(2)} mm per module). Test-scan before using this size.`
    : null;
  return { ...artwork, moduleWidthMm, warning };
}

/** EAN-13 artwork for price tags: pure string output, cached per label size. */
export function renderPriceTagBarcodeSvg(
  barcode: string,
  options: { widthPx: number; heightPx: number; showNumber: boolean; fontSizePx: number },
): BarcodeResult {
  const key = `ean13:${barcode}:${options.widthPx}:${options.heightPx}:${options.showNumber ? 1 : 0}:${options.fontSizePx}`;
  const cached = cache.get(key);
  if (cached) return cached;
  try {
    const svg = renderEan13Svg(barcode, {
      width: Math.max(60, Math.round(options.widthPx)),
      totalHeight: Math.max(24, Math.round(options.heightPx)),
      displayValue: options.showNumber,
      fontSize: Math.max(6, Math.round(options.fontSizePx)),
      marginX: 0,
      marginY: 0,
    });
    // EAN-13 is 95 modules plus the 7-module quiet zone on each side.
    const modules = 95 + 14;
    const moduleWidthMm = 0;
    return remember(key, { svg, modules, moduleWidthMm, warning: null, error: null });
  } catch {
    return remember(key, {
      svg: null,
      modules: 0,
      moduleWidthMm: 0,
      warning: null,
      error: 'Invalid or missing EAN-13 barcode for this product.',
    });
  }
}
