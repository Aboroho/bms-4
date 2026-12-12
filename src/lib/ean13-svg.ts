/**
 * Minimal EAN-13 SVG renderer (client-safe, no deps).
 * Renders a valid EAN-13 barcode graphic for a 13-digit numeric string.
 */

const L = ['0001101','0011001','0010011','0111101','0100011','0110001','0101111','0111011','0110111','0001011'];
const G = ['0100111','0110011','0011011','0100001','0011101','0111001','0000101','0010001','0001001','0010111'];
const R = ['1110010','1100110','1101100','1000010','1011100','1001110','1010000','1000100','1001000','1110100'];
const PARITY: Record<string, string> = {
  '0':'LLLLLL','1':'LLGLGG','2':'LLGGLG','3':'LLGGGL','4':'LGLLGG',
  '5':'LGGLLG','6':'LGGGLL','7':'LGLGLG','8':'LGLGGL','9':'LGGLGL',
};

export function computeEan13CheckDigit(twelveDigits: string): string {
  if (!/^\d{12}$/.test(twelveDigits)) throw new Error('EAN-13 payload must be 12 digits.');
  let sum = 0;
  for (let i = 0; i < 12; i += 1) sum += i % 2 === 0 ? Number(twelveDigits[i]) : Number(twelveDigits[i]) * 3;
  return String((10 - (sum % 10)) % 10);
}

export function normalizeEan13(value: string): string {
  const digits = value.replace(/\D/g, '');
  if (!/^\d{13}$/.test(digits)) throw new Error('EAN-13 must be 13 digits.');
  const expected = computeEan13CheckDigit(digits.slice(0, 12));
  if (digits[12] !== expected) throw new Error('Invalid EAN-13 check digit.');
  return digits;
}

export function encodeEan13Bits(value: string): string {
  const code = normalizeEan13(value);
  const first = code[0];
  const left = code.slice(1, 7).split('');
  const right = code.slice(7, 13).split('');
  const pattern = PARITY[first];
  let bits = '101'; // start guard
  left.forEach((d, i) => { bits += (pattern[i] === 'L' ? L : G)[Number(d)]; });
  bits += '01010'; // center guard
  right.forEach((d) => { bits += R[Number(d)]; });
  bits += '101'; // end guard
  return bits; // 95 modules
}

export type Ean13SvgOptions = {
  width?: number; // total SVG width in px
  height?: number; // bar height in px
  /** If provided, the total SVG height (bars + text) is constrained to this value. */
  totalHeight?: number;
  quietModules?: number; // quiet zone on each side in modules (>=7 recommended)
  displayValue?: boolean;
  fontSize?: number;
  fontFamily?: string;
  background?: string;
  lineColor?: string;
  marginX?: number; // extra horizontal margin px
  marginY?: number; // extra vertical margin px
};

export function renderEan13Svg(value: string, options: Ean13SvgOptions = {}): string {
  const code = normalizeEan13(value);
  const bits = encodeEan13Bits(code);
  const quiet = options.quietModules ?? 7;
  const moduleCount = bits.length + quiet * 2; // 95 + 14 = 109
  const fontSize = options.fontSize ?? 14;
  const displayValue = options.displayValue !== false;
  const textHeight = displayValue ? fontSize + 6 : 0;
  const marginX = options.marginX ?? 0;
  const marginY = options.marginY ?? 0;
  const requestedBarHeight = options.height ?? 80;
  const barHeight = options.totalHeight
    ? Math.max(10, Math.round(options.totalHeight - textHeight - marginY * 2))
    : requestedBarHeight;
  const width = options.width ?? 220;
  const innerWidth = Math.max(1, width - marginX * 2);
  const moduleWidth = innerWidth / moduleCount;
  const height = barHeight + textHeight + marginY * 2;
  const bg = options.background ?? '#ffffff';
  const fg = options.lineColor ?? '#000000';
  const fontFamily = options.fontFamily ?? 'ui-monospace, SFMono-Regular, Menlo, monospace';

  const bars: string[] = [];
  let x = marginX + quiet * moduleWidth;
  for (let i = 0; i < bits.length; i += 1) {
    if (bits[i] === '1') {
      // extend contiguous 1s
      let j = i;
      while (j < bits.length && bits[j] === '1') j += 1;
      const w = (j - i) * moduleWidth;
      bars.push(`<rect x="${x.toFixed(3)}" y="${marginY.toFixed(3)}" width="${w.toFixed(3)}" height="${barHeight.toFixed(3)}" fill="${fg}"/>`);
      i = j - 1;
      x += w;
    } else {
      x += moduleWidth;
    }
  }

  // Guard extensions (guards go slightly lower than bars in standard EAN, but simple is fine)
  // Keep it simple and scannable.

  const text = displayValue
    ? `<text x="${(width / 2).toFixed(3)}" y="${(marginY + barHeight + fontSize + 1).toFixed(3)}" text-anchor="middle" font-size="${fontSize}" font-family="${fontFamily}" fill="${fg}">${code}</text>`
    : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="EAN-13 barcode ${code}"><rect width="${width}" height="${height}" fill="${bg}"/>${bars.join('')}${text}</svg>`;
}
