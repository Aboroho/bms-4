import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createUserContext, resetDatabase } from '../helpers/factories';
import {
  getPrintDocumentSettings,
  getPrintingSettings,
  readPrintingSettings,
} from '@/features/pos/application/queries';
import {
  resetPrintingDocumentSettings,
  savePrintingDocumentSettings,
} from '@/features/pos/application/commands';
import type { SessionUser } from '@/lib/auth/session';
import {
  DEFAULT_PRINTING_SETTINGS,
  LEGACY_INVOICE_SETTINGS_KEY,
  LEGACY_PRICE_TAG_SETTINGS_KEY,
  PRINTING_SETTINGS_KEY,
} from '@/features/pos/shared';

let prisma: PrismaClient;
let admin: SessionUser;

beforeAll(async () => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isSuperAdmin: true });
});

const stored = async (key: string) =>
  (await prisma.appSetting.findUnique({ where: { key } }))?.value ?? null;

describe('printing settings persistence', () => {
  it('saves one document and reloads exactly what was saved', async () => {
    await savePrintingDocumentSettings(admin, {
      document: 'thermal-invoice',
      settings: { ...DEFAULT_PRINTING_SETTINGS.thermalInvoice, paperWidthMm: 58, contentWidthMm: 52, footerMessage: 'Saved note' },
    });

    const reloaded = await getPrintDocumentSettings('thermal-invoice');
    expect(reloaded.paperWidthMm).toBe(58);
    expect(reloaded.contentWidthMm).toBe(52);
    expect(reloaded.footerMessage).toBe('Saved note');
    // A second document is untouched by the first save.
    expect(await getPrintDocumentSettings('courier-label')).toMatchObject({ labelWidthMm: 100, labelHeightMm: 50 });
  });

  it('never overwrites another document when saving', async () => {
    await savePrintingDocumentSettings(admin, {
      document: 'courier-label',
      settings: { ...DEFAULT_PRINTING_SETTINGS.courierLabel, labelWidthMm: 110, brandName: 'Brand A' },
    });
    await savePrintingDocumentSettings(admin, {
      document: 'price-tag',
      settings: { ...DEFAULT_PRINTING_SETTINGS.priceTag, labelWidthMm: 45 },
    });
    await savePrintingDocumentSettings(admin, {
      document: 'courier-label',
      settings: { ...DEFAULT_PRINTING_SETTINGS.courierLabel, labelWidthMm: 120, brandName: 'Brand B' },
    });

    const all = await getPrintingSettings();
    expect(all.courierLabel.labelWidthMm).toBe(120);
    expect(all.courierLabel.brandName).toBe('Brand B');
    expect(all.priceTag.labelWidthMm).toBe(45);
    expect(all.thermalInvoice).toEqual(DEFAULT_PRINTING_SETTINGS.thermalInvoice);
  });

  it('resets only the selected document', async () => {
    await savePrintingDocumentSettings(admin, {
      document: 'thermal-invoice',
      settings: { ...DEFAULT_PRINTING_SETTINGS.thermalInvoice, fontSizePt: 12 },
    });
    await savePrintingDocumentSettings(admin, {
      document: 'courier-label',
      settings: { ...DEFAULT_PRINTING_SETTINGS.courierLabel, labelWidthMm: 110 },
    });

    await resetPrintingDocumentSettings(admin, 'thermal-invoice');

    expect((await getPrintDocumentSettings('thermal-invoice')).fontSizePt).toBe(
      DEFAULT_PRINTING_SETTINGS.thermalInvoice.fontSizePt,
    );
    expect((await getPrintDocumentSettings('courier-label')).labelWidthMm).toBe(110);
  });

  it('rejects invalid values and keeps the previous configuration', async () => {
    await savePrintingDocumentSettings(admin, {
      document: 'thermal-invoice',
      settings: { ...DEFAULT_PRINTING_SETTINGS.thermalInvoice, paperWidthMm: 58, contentWidthMm: 52 },
    });

    let rejected: unknown = null;
    try {
      await savePrintingDocumentSettings(admin, {
        document: 'thermal-invoice',
        settings: { ...DEFAULT_PRINTING_SETTINGS.thermalInvoice, paperWidthMm: 58, contentWidthMm: 90 },
      });
    } catch (error) {
      rejected = error;
    }
    expect(rejected).toBeInstanceOf(Error);
    expect((rejected as Error).name).toBe('ValidationError');
    expect((rejected as Error).message).toContain('Content width');

    expect((await getPrintDocumentSettings('thermal-invoice')).contentWidthMm).toBeLessThanOrEqual(58);
  });

  it('reads legacy settings without rewriting them', async () => {
    await prisma.appSetting.create({
      data: {
        key: LEGACY_INVOICE_SETTINGS_KEY,
        value: { businessName: 'Legacy Store', thermalPaperWidthMm: 58, thermalContentWidthMm: 48, courierLabelWidthMm: 100 },
      },
    });
    await prisma.appSetting.create({
      data: { key: LEGACY_PRICE_TAG_SETTINGS_KEY, value: { labelWidthMm: 42, labelHeightMm: 21 } },
    });

    const settings = await readPrintingSettings();
    expect(settings.thermalInvoice).toMatchObject({ paperWidthMm: 58, contentWidthMm: 48, businessName: 'Legacy Store' });
    expect(settings.priceTag).toMatchObject({ labelWidthMm: 42, labelHeightMm: 21 });

    // Reading must not silently migrate or rewrite the legacy records.
    expect(await stored(LEGACY_INVOICE_SETTINGS_KEY)).toMatchObject({ businessName: 'Legacy Store' });
    expect(await stored(PRINTING_SETTINGS_KEY)).toBeNull();

    // Once a document is saved, the new key wins and the legacy row stays intact.
    await savePrintingDocumentSettings(admin, {
      document: 'thermal-invoice',
      settings: { ...DEFAULT_PRINTING_SETTINGS.thermalInvoice, paperWidthMm: 80 },
    });
    expect((await getPrintDocumentSettings('thermal-invoice')).paperWidthMm).toBe(80);
    // A document that was never saved keeps falling back to legacy values.
    expect((await getPrintDocumentSettings('price-tag')).labelWidthMm).toBe(42);
  });

  it('survives corrupt stored values', async () => {
    await prisma.appSetting.create({ data: { key: PRINTING_SETTINGS_KEY, value: { thermalInvoice: 'nonsense', courierLabel: { labelWidthMm: -10 } } } });
    const settings = await readPrintingSettings();
    expect(settings.thermalInvoice).toEqual(DEFAULT_PRINTING_SETTINGS.thermalInvoice);
    expect(settings.courierLabel.labelWidthMm).toBe(100);
    expect(settings.normalInvoice.paperSize).toBe('A4');
  });

  it('records an audit entry naming the document and the changed fields', async () => {
    await savePrintingDocumentSettings(admin, {
      document: 'courier-label',
      settings: { ...DEFAULT_PRINTING_SETTINGS.courierLabel, labelWidthMm: 110 },
    });

    const entry = await prisma.activityLog.findFirstOrThrow({
      where: { action: 'PRINT_SETTINGS_UPDATED', entityRef: PRINTING_SETTINGS_KEY },
      orderBy: { createdAt: 'desc' },
    });
    const after = entry.afterData as { document: string; changed: string[] };
    expect(after.document).toBe('courier-label');
    expect(after.changed).toContain('labelWidthMm');
    expect(after.changed).not.toContain('brandName');
  });
});

describe('text-row label documents persistence', () => {
  it('saves and reloads the rack label and variant label configurations', async () => {
    await savePrintingDocumentSettings(admin, {
      document: 'rack-label',
      settings: { ...DEFAULT_PRINTING_SETTINGS.rackLabel, labelWidthMm: 60, row: { ...DEFAULT_PRINTING_SETTINGS.rackLabel.row, fontSizePt: 12, textColor: '#112233' } },
    });
    await savePrintingDocumentSettings(admin, {
      document: 'variant-label',
      settings: { ...DEFAULT_PRINTING_SETTINGS.variantLabel, labelHeightMm: 30, row1: { ...DEFAULT_PRINTING_SETTINGS.variantLabel.row1, fontSizePt: 8 }, row2: { ...DEFAULT_PRINTING_SETTINGS.variantLabel.row2, textTransform: 'uppercase' } },
    });

    const rack = await getPrintDocumentSettings('rack-label');
    expect(rack.labelWidthMm).toBe(60);
    expect(rack.row.fontSizePt).toBe(12);
    expect(rack.row.textColor).toBe('#112233');

    const variant = await getPrintDocumentSettings('variant-label');
    expect(variant.labelHeightMm).toBe(30);
    expect(variant.row1.fontSizePt).toBe(8);
    expect(variant.row2.textTransform).toBe('uppercase');

    const all = await getPrintingSettings();
    expect(all.rackLabel).toEqual(rack);
    expect(all.variantLabel).toEqual(variant);
    // Older documents stay untouched by the new keys.
    expect(all.priceTag).toEqual(DEFAULT_PRINTING_SETTINGS.priceTag);
  });

  it('resets a text-row document to its defaults without touching the other', async () => {
    await savePrintingDocumentSettings(admin, {
      document: 'rack-label',
      settings: { ...DEFAULT_PRINTING_SETTINGS.rackLabel, labelWidthMm: 80, labelsPerRow: 2, row: { ...DEFAULT_PRINTING_SETTINGS.rackLabel.row, fontSizePt: 14 } },
    });
    await savePrintingDocumentSettings(admin, {
      document: 'variant-label',
      settings: { ...DEFAULT_PRINTING_SETTINGS.variantLabel, labelHeightMm: 32 },
    });

    await resetPrintingDocumentSettings(admin, 'rack-label');

    expect(await getPrintDocumentSettings('rack-label')).toEqual(DEFAULT_PRINTING_SETTINGS.rackLabel);
    expect((await getPrintDocumentSettings('variant-label')).labelHeightMm).toBe(32);
  });

  it('rejects invalid row formatting and keeps the previous configuration', async () => {
    await savePrintingDocumentSettings(admin, {
      document: 'rack-label',
      settings: { ...DEFAULT_PRINTING_SETTINGS.rackLabel, row: { ...DEFAULT_PRINTING_SETTINGS.rackLabel.row, fontSizePt: 11 } },
    });

    await expect(
      savePrintingDocumentSettings(admin, {
        document: 'rack-label',
        settings: { ...DEFAULT_PRINTING_SETTINGS.rackLabel, row: { ...DEFAULT_PRINTING_SETTINGS.rackLabel.row, fontSizePt: 99 } },
      }),
    ).rejects.toBeInstanceOf(Error);

    expect((await getPrintDocumentSettings('rack-label')).row.fontSizePt).toBe(11);
  });
});
