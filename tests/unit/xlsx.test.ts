import { describe, expect, it } from 'vitest';
import { writeXlsx, readXlsx, XlsxError, detectImageFormat, normalizeSheetName } from '@/lib/xlsx';

/** A real 1×1 PNG. */
const PNG = new Uint8Array(
  Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'),
);
/** Minimal but structurally valid JPEG and GIF headers. */
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
const GIF = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x3b]);

describe('XLSX writer and reader', () => {
  it('round-trips text, numbers, booleans, unicode and XML-special characters', () => {
    const bytes = writeXlsx({
      sheets: [
        {
          name: 'Products',
          rows: [
            ['Key', 'Title', 'Price', 'Barcode', 'Featured', 'Empty'],
            ['P001', 'Leather tote & <bag> "quoted"', 750.5, '2000000000018', true, null],
            ['P002', 'Ünïcode “quote” — 中文', 0, null, false, ''],
          ],
        },
      ],
    });
    const workbook = readXlsx(bytes);
    expect(workbook.sheets).toHaveLength(1);
    expect(workbook.sheets[0].name).toBe('Products');
    expect(workbook.sheets[0].rows[0]).toEqual(['Key', 'Title', 'Price', 'Barcode', 'Featured', 'Empty']);
    // A trailing null cell is not materialised; an explicit empty string is
    // preserved as '', so a blank value and an empty value stay distinct.
    expect(workbook.sheets[0].rows[1]).toEqual(['P001', 'Leather tote & <bag> "quoted"', 750.5, '2000000000018', true]);
    expect(workbook.sheets[0].rows[1][5]).toBeUndefined();
    expect(workbook.sheets[0].rows[2]).toEqual(['P002', 'Ünïcode “quote” — 中文', 0, null, false, '']);
    expect(workbook.sheets[0].rows[2][3]).toBeNull();
    expect(workbook.sheets[0].rows[1][2]).toBe(750.5);
  });

  it('keeps money and 13-digit barcodes exact when written as text', () => {
    const bytes = writeXlsx({ sheets: [{ name: 'Products', rows: [['Cost', 'Barcode'], ['750.00', '2000000000018'], ['0.10', '2000000000025']] }] });
    const rows = readXlsx(bytes).sheets[0].rows;
    // Written as text so Excel cannot drop the trailing zero or use E notation.
    expect(rows[1][0]).toBe('750.00');
    expect(rows[1][1]).toBe('2000000000018');
    expect(rows[2][0]).toBe('0.10');
  });

  it('writes and extracts embedded images with their cell anchor and description', () => {
    const bytes = writeXlsx({
      sheets: [
        { name: 'Products', rows: [['Key'], ['P001']] },
        { name: 'Images', rows: [['Key', 'URL'], ['IMG001', '/api/uploads/a.png'], ['IMG002', '/api/uploads/b.jpg']] },
      ],
      images: [
        { sheetIndex: 1, row: 1, column: 4, data: PNG, format: 'png', description: 'primary-IMG001', widthPx: 80, heightPx: 80 },
        { sheetIndex: 1, row: 2, column: 4, data: JPEG, format: 'jpeg', description: 'gallery-IMG002' },
      ],
    });
    const workbook = readXlsx(bytes);
    expect(workbook.images).toHaveLength(2);
    const [first, second] = workbook.images;
    expect(first.sheetName).toBe('Images');
    expect(first.row).toBe(1);
    expect(first.column).toBe(4);
    expect(first.format).toBe('png');
    expect(first.description).toBe('primary-IMG001');
    expect(Array.from(first.data)).toEqual(Array.from(PNG));
    expect(second.row).toBe(2);
    expect(second.format).toBe('jpeg');
    expect(Array.from(second.data)).toEqual(Array.from(JPEG));
  });

  it('detects an image format from its bytes, not from the part name', () => {
    expect(detectImageFormat(PNG)).toBe('png');
    expect(detectImageFormat(JPEG)).toBe('jpeg');
    expect(detectImageFormat(GIF)).toBe('gif');
    expect(detectImageFormat(new Uint8Array([1, 2, 3, 4]))).toBe('unknown');
  });

  it('sanitises and de-duplicates worksheet names to Excel’s rules', () => {
    const taken = new Set<string>();
    expect(normalizeSheetName('Reference - Categories', 0, taken)).toBe('Reference - Categories');
    expect(normalizeSheetName('Bad:Name/Here', 1, taken)).toBe('Bad Name Here');
    expect(normalizeSheetName('Products', 2, taken)).toBe('Products');
    expect(normalizeSheetName('Products', 3, taken)).toBe('Products (2)');
    expect(normalizeSheetName('x'.repeat(60), 4, taken)).toHaveLength(31);
  });

  it('is byte-identical for the same data, so exports are reproducible', () => {
    const workbook = { sheets: [{ name: 'Products', rows: [['Key'], ['P001']] }] };
    expect(Array.from(writeXlsx(workbook))).toEqual(Array.from(writeXlsx(workbook)));
  });

  it('refuses a malformed workbook with a plain message instead of crashing', () => {
    expect(() => readXlsx(new Uint8Array([1, 2, 3, 4]))).toThrow(XlsxError);
    try {
      readXlsx(new Uint8Array([1, 2, 3, 4]));
    } catch (error) {
      expect((error as XlsxError).message).toBe('That file is not an .xlsx workbook.');
      expect((error as XlsxError).code).toBe('XLSX_NOT_A_ZIP');
    }
    expect(() => readXlsx(new Uint8Array(0))).toThrow(/empty/i);
  });

  it('enforces size and sheet limits before parsing anything', () => {
    const bytes = writeXlsx({ sheets: [{ name: 'Products', rows: [['Key'], ['P001']] }] });
    expect(() => readXlsx(bytes, { maxBytes: 10 })).toThrow(/larger than/i);
    expect(() => readXlsx(bytes, { maxSheets: 0 })).toThrow(/worksheets/i);
    expect(() => writeXlsx({ sheets: [] })).toThrow(/at least one worksheet/i);
  });

  it('writes every declared worksheet of the product transfer layout', async () => {
    const { WORKSHEET_ORDER } = await import('@/features/catalogue/domain/transfer/workbook-schema');
    const { serializeWorkbook } = await import('@/features/catalogue/domain/transfer/workbook-serializer');
    const { emptyTransferWorkbook } = await import('@/features/catalogue/domain/transfer/transfer-model');
    for (const includeCosts of [true, false]) {
      const serialized = serializeWorkbook(emptyTransferWorkbook(), { includeCosts });
      expect(serialized.sheets.map((sheet) => sheet.name)).toEqual(WORKSHEET_ORDER);
      const read = readXlsx(writeXlsx({ sheets: serialized.sheets }));
      expect(read.sheets.map((sheet) => sheet.name)).toEqual(WORKSHEET_ORDER);
    }
  });
});
