import { describe, expect, it } from 'vitest';

import {
  ORDER_CODE_FIELD_PATH,
  ORDER_SPREADSHEET_FIELDS,
  SPREADSHEET_FIELD_CATEGORIES,
  getSpreadsheetField,
  isKnownSpreadsheetField,
} from '@/features/order-spreadsheet-sync/domain/field-registry';
import {
  parseTemplate,
  singleFieldPath,
  templateFieldPaths,
  templateFieldToken,
  validateTemplate,
} from '@/features/order-spreadsheet-sync/domain/template-parser';
import { renderTemplate, type OrderSnapshotValues } from '@/features/order-spreadsheet-sync/domain/template-renderer';
import {
  MAX_COLUMN_INDEX,
  MAX_MAPPINGS_PER_WORKSHEET,
  columnIndexToLetter,
  columnLetterToIndex,
  isMatchingTemplate,
  validateDestinationMapping,
  type SpreadsheetColumnMapping,
} from '@/features/order-spreadsheet-sync/domain/mapping-policy';
import {
  classifySyncError,
  duplicateOrderCodeConflict,
  retryDelaySeconds,
} from '@/features/order-spreadsheet-sync/domain/sync-policy';
import {
  buildAppendRow,
  buildMappedCells,
  locateOrderRow,
} from '@/features/order-spreadsheet-sync/application/services/spreadsheet-upsert';

describe('order spreadsheet field registry', () => {
  it('exposes a complete, unique, database-free field catalogue', () => {
    expect(ORDER_SPREADSHEET_FIELDS).toHaveLength(48);
    const paths = ORDER_SPREADSHEET_FIELDS.map((field) => field.path);
    expect(new Set(paths).size).toBe(paths.length);
    for (const field of ORDER_SPREADSHEET_FIELDS) {
      expect(field.label.trim().length).toBeGreaterThan(0);
      expect(field.description.trim().length).toBeGreaterThan(0);
      expect(field.example.trim().length).toBeGreaterThan(0);
      expect(SPREADSHEET_FIELD_CATEGORIES).toContain(field.category);
      // Internal database identifiers are never exposed as template fields.
      expect(field.path.split('.')).not.toContain('id');
    }
    expect(SPREADSHEET_FIELD_CATEGORIES).toEqual([
      'Order',
      'Store',
      'Customer',
      'Delivery',
      'Financial',
      'Courier',
      'Order items',
    ]);
  });

  it('allows only the visible order code as the matching key', () => {
    const matchable = ORDER_SPREADSHEET_FIELDS.filter((field) => field.canBeMatchingKey);
    expect(matchable.map((field) => field.path)).toEqual([ORDER_CODE_FIELD_PATH]);
    expect(ORDER_CODE_FIELD_PATH).toBe('order.code');
  });

  it('labels internal-only fields', () => {
    const internal = ORDER_SPREADSHEET_FIELDS.filter((field) => field.internal).map((field) => field.path);
    expect(internal).toEqual(['order.internalNote', 'order.courierNote']);
  });

  it('resolves known fields and rejects everything else', () => {
    expect(getSpreadsheetField('order.code')?.label).toBe('Order code');
    expect(isKnownSpreadsheetField('financial.collectable')).toBe(true);
    expect(isKnownSpreadsheetField('order.store.id')).toBe(false);
    expect(isKnownSpreadsheetField('__proto__')).toBe(false);
    expect(isKnownSpreadsheetField('constructor.prototype')).toBe(false);
  });
});

describe('template parser', () => {
  it('parses literal text and field tokens in order', () => {
    const parsed = parseTemplate('Order {{order.code}} — {{customer.name}}');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.segments).toEqual([
      { type: 'text', value: 'Order ' },
      { type: 'field', path: 'order.code' },
      { type: 'text', value: ' — ' },
      { type: 'field', path: 'customer.name' },
    ]);
    expect(templateFieldPaths('{{order.code}} {{items.summary}}')).toEqual(['order.code', 'items.summary']);
  });

  it('tolerates whitespace inside braces but rejects malformed templates', () => {
    expect(parseTemplate('{{ order.code }}').ok).toBe(true);
    expect(parseTemplate('{{}}').ok).toBe(false);
    expect(parseTemplate('{{ }}').ok).toBe(false);
    expect(parseTemplate('{{order.code').ok).toBe(false);
    expect(parseTemplate('order.code}}').ok).toBe(false);
    expect(parseTemplate('{{a{{b}}}}').ok).toBe(false);
    expect(parseTemplate('{{order.code.toUpperCase()}}').ok).toBe(false);
    expect(parseTemplate('{{order-code}}').ok).toBe(false);
    expect(parseTemplate('{{ORDER.CODE}}').ok).toBe(false);
  });

  it('validates field paths against the registry allowlist', () => {
    expect(validateTemplate('{{order.code}}')).toEqual([]);
    expect(validateTemplate('plain constant')).toEqual([]);
    expect(validateTemplate('{{order.secretField}}').join(' ')).toContain('Unknown field');
    expect(validateTemplate('{{store.id}}').join(' ')).toContain('Unknown field');
  });

  it('detects single-token templates for matching columns', () => {
    expect(singleFieldPath('{{order.code}}')).toBe('order.code');
    expect(singleFieldPath('  {{ order.code }}  ')).toBe('order.code');
    expect(singleFieldPath('x{{order.code}}')).toBeNull();
    expect(singleFieldPath('{{order.code}}{{order.code}}')).toBeNull();
    expect(singleFieldPath('constant')).toBeNull();
    expect(templateFieldToken('order.code')).toBe('{{order.code}}');
  });
});

describe('template renderer', () => {
  const values: OrderSnapshotValues = {
    'order.code': 'ORD-1042',
    'order.status': 'Dispatched',
    'financial.collectable': 1910,
    'financial.deliveryCharge': 60.5,
    'items.count': 3,
    'order.holdUntil': null,
    'order.internalNote': 'Call before dispatch\nAsk for Rahim',
  };

  it('preserves native types for single-token templates', () => {
    expect(renderTemplate('{{financial.collectable}}', values)).toBe(1910);
    expect(typeof renderTemplate('{{financial.collectable}}', values)).toBe('number');
    expect(renderTemplate('{{items.count}}', values)).toBe(3);
    expect(renderTemplate('{{order.holdUntil}}', values)).toBeNull();
    expect(renderTemplate('{{order.code}}', values)).toBe('ORD-1042');
  });

  it('stringifies money with two decimals inside mixed templates', () => {
    expect(renderTemplate('Total {{financial.collectable}}', values)).toBe('Total 1910.00');
    expect(renderTemplate('Delivery {{financial.deliveryCharge}}', values)).toBe('Delivery 60.50');
    expect(renderTemplate('{{items.count}} items for {{order.code}}', values)).toBe('3 items for ORD-1042');
  });

  it('renders missing values as empty and keeps constants and line breaks', () => {
    expect(renderTemplate('[{{order.holdUntil}}]', values)).toBe('[]');
    expect(renderTemplate('{{order.internalNote}}', values)).toBe('Call before dispatch\nAsk for Rahim');
    expect(renderTemplate('First line\n{{order.code}}', values)).toBe('First line\nORD-1042');
    expect(renderTemplate('static text only', values)).toBe('static text only');
  });

  it('returns formula-looking text literally (RAW writes keep it inert)', () => {
    expect(renderTemplate('=SUM(A1:A2)', values)).toBe('=SUM(A1:A2)');
    expect(renderTemplate('{{order.code}} =1+1', values)).toBe('ORD-1042 =1+1');
    expect(renderTemplate('@handle {{order.code}}', values)).toBe('@handle ORD-1042');
  });

  it('booleans render as TRUE/FALSE in mixed templates', () => {
    expect(renderTemplate('flag={{order.flagged}}', { 'order.flagged': true })).toBe('flag=TRUE');
    expect(renderTemplate('flag={{order.flagged}}', { 'order.flagged': false })).toBe('flag=FALSE');
  });

  it('throws on invalid templates instead of guessing', () => {
    expect(() => renderTemplate('{{order.code', values)).toThrow(/Invalid spreadsheet template/);
  });
});

describe('column letters and mapping policy', () => {
  it('converts between indexes and spreadsheet letters', () => {
    const cases: Array<[number, string]> = [
      [0, 'A'],
      [25, 'Z'],
      [26, 'AA'],
      [27, 'AB'],
      [51, 'AZ'],
      [52, 'BA'],
      [701, 'ZZ'],
      [702, 'AAA'],
      [MAX_COLUMN_INDEX, 'XFD'],
    ];
    for (const [index, letters] of cases) {
      expect(columnIndexToLetter(index)).toBe(letters);
      expect(columnLetterToIndex(letters)).toBe(index);
    }
    expect(columnLetterToIndex('')).toBe(-1);
    expect(columnLetterToIndex('A1')).toBe(-1);
    expect(columnLetterToIndex(' xfd ')).toBe(MAX_COLUMN_INDEX);
  });

  const validConfig = () => ({
    mappings: [
      { columnIndex: 0, template: '{{order.code}}' },
      { columnIndex: 1, template: '{{customer.name}}' },
      { columnIndex: 3, template: 'Total: {{financial.collectable}}' },
    ] satisfies SpreadsheetColumnMapping[],
    matchingColumnIndex: 0,
    headerRow: 1,
    dataStartRow: 2,
  });

  it('accepts a well-formed destination mapping', () => {
    expect(validateDestinationMapping(validConfig())).toEqual([]);
    expect(isMatchingTemplate('{{order.code}}')).toBe(true);
    expect(isMatchingTemplate('{{ order.code }}')).toBe(true);
    expect(isMatchingTemplate('{{order.code}} ')).toBe(true);
  });

  it('requires the matching column to contain exactly the order-code token', () => {
    const config = validConfig();
    config.mappings[0] = { columnIndex: 0, template: 'Order {{order.code}}' };
    expect(validateDestinationMapping(config).join(' ')).toContain('must contain exactly {{order.code}}');

    const unmapped = validConfig();
    unmapped.matchingColumnIndex = 5;
    expect(validateDestinationMapping(unmapped).join(' ')).toContain('not mapped');
  });

  it('rejects duplicate columns, empty templates, unknown fields, and bad rows', () => {
    const duplicate = validConfig();
    duplicate.mappings.push({ columnIndex: 1, template: '{{customer.phone}}' });
    expect(validateDestinationMapping(duplicate).join(' ')).toContain('mapped more than once');

    const empty = validConfig();
    empty.mappings.push({ columnIndex: 4, template: '   ' });
    expect(validateDestinationMapping(empty).join(' ')).toContain('has no template');

    const unknown = validConfig();
    unknown.mappings[1] = { columnIndex: 1, template: '{{customer.password}}' };
    expect(validateDestinationMapping(unknown).join(' ')).toContain('Column B');

    const badRows = validConfig();
    badRows.headerRow = 2;
    badRows.dataStartRow = 2;
    expect(validateDestinationMapping(badRows).join(' ')).toContain('below the header row');

    const noHeader = validConfig();
    noHeader.headerRow = 0;
    noHeader.dataStartRow = 1;
    expect(validateDestinationMapping(noHeader)).toEqual([]);
  });

  it('enforces the per-worksheet mapping cap', () => {
    const mappings: SpreadsheetColumnMapping[] = [{ columnIndex: 0, template: '{{order.code}}' }];
    for (let index = 1; index <= MAX_MAPPINGS_PER_WORKSHEET; index += 1) {
      mappings.push({ columnIndex: index, template: '{{order.status}}' });
    }
    const errors = validateDestinationMapping({ mappings, matchingColumnIndex: 0, headerRow: 1, dataStartRow: 2 });
    expect(errors.join(' ')).toContain(`at most ${MAX_MAPPINGS_PER_WORKSHEET} columns`);
  });
});

describe('row location and append planning', () => {
  const locate = (values: string[], extra: Partial<Parameters<typeof locateOrderRow>[0]> = {}) =>
    locateOrderRow({
      matchingColumnValues: values.map((value) => [value]),
      dataStartRow: 2,
      currentCode: 'ORD-1',
      lastSyncedCode: null,
      ...extra,
    });

  it('appends when the order code is absent', () => {
    expect(locate(['ORD-9', ''])).toEqual({ action: 'append' });
    expect(locate([])).toEqual({ action: 'append' });
  });

  it('updates the single matching row only when BMS previously synced that code (1-based rows)', () => {
    expect(locate(['ORD-9', 'ORD-1', 'ORD-3'], { lastSyncedCode: 'ORD-1' })).toEqual({ action: 'update', row: 3 });
    expect(locate(['  ORD-1  '], { lastSyncedCode: 'ORD-1' })).toEqual({ action: 'update', row: 2 });
  });

  it('never adopts an existing row BMS has no record of syncing', () => {
    const location = locate(['ORD-9', 'ORD-1']);
    expect(location.action).toBe('conflict');
    if (location.action === 'conflict') {
      expect(location.error.code).toBe('UNOWNED_ORDER_CODE');
      expect(location.error.kind).toBe('CONFLICT');
    }
  });

  it('conflicts when our own previously synced row has disappeared', () => {
    const location = locate(['ORD-9', ''], { lastSyncedCode: 'ORD-1' });
    expect(location.action).toBe('conflict');
    if (location.action === 'conflict') {
      expect(location.error.code).toBe('SYNCED_ROW_MISSING');
    }
  });

  it('refuses to write when the code appears more than once', () => {
    const location = locate(['ORD-1', 'ORD-1']);
    expect(location.action).toBe('conflict');
    if (location.action === 'conflict') {
      expect(location.error.code).toBe('DUPLICATE_ORDER_CODE');
      expect(location.error.kind).toBe('CONFLICT');
    }
  });

  it('follows an order-code change only when the new code is unused and the old row is unambiguous', () => {
    expect(locate(['ORD-OLD'], { currentCode: 'ORD-NEW', lastSyncedCode: 'ORD-OLD' })).toEqual({
      action: 'update',
      row: 2,
    });
    // The NEW code already exists somewhere: it may belong to another
    // order, so BMS must not write over it (collision conflict).
    const collision = locate(['ORD-NEW'], { currentCode: 'ORD-NEW', lastSyncedCode: 'ORD-OLD' });
    expect(collision.action).toBe('conflict');
    if (collision.action === 'conflict') expect(collision.error.code).toBe('ORDER_CODE_COLLISION');
    // Previous row gone: park for a human instead of appending blindly.
    const missing = locate(['ORD-9'], { currentCode: 'ORD-NEW', lastSyncedCode: 'ORD-OLD' });
    expect(missing.action).toBe('conflict');
    if (missing.action === 'conflict') expect(missing.error.code).toBe('SYNCED_ROW_MISSING');
    // Ambiguous previous code: conflict, never a blind write.
    const conflict = locate(['ORD-OLD', 'ORD-OLD'], { currentCode: 'ORD-NEW', lastSyncedCode: 'ORD-OLD' });
    expect(conflict.action).toBe('conflict');
    if (conflict.action === 'conflict') expect(conflict.error.code).toBe('DUPLICATE_ORDER_CODE');
  });

  it('builds append rows spanning min..max mapped columns with native types', () => {
    const mappings: SpreadsheetColumnMapping[] = [
      { columnIndex: 3, template: '{{financial.collectable}}' },
      { columnIndex: 1, template: '{{order.code}}' },
    ];
    expect(buildAppendRow(mappings, { 'order.code': 'ORD-1', 'financial.collectable': 500 })).toEqual({
      startColumnIndex: 1,
      values: ['ORD-1', '', 500],
    });
    expect(buildMappedCells(mappings, { 'order.code': 'ORD-1', 'financial.collectable': 500 })).toEqual([
      { columnIndex: 1, value: 'ORD-1' },
      { columnIndex: 3, value: 500 },
    ]);
  });
});

describe('sync error classification and backoff', () => {
  it('classifies retryable provider failures', () => {
    expect(classifySyncError({ providerStatus: 429 }).kind).toBe('RETRYABLE');
    expect(classifySyncError({ providerStatus: 429 }).code).toBe('RATE_LIMITED');
    expect(classifySyncError({ providerStatus: 503 }).kind).toBe('RETRYABLE');
    expect(classifySyncError(new TypeError('fetch failed')).code).toBe('NETWORK');
    expect(classifySyncError({ message: 'socket hang up' }).kind).toBe('RETRYABLE');
  });

  it('classifies authorization problems as needing attention', () => {
    expect(classifySyncError({ providerErrorCode: 'invalid_grant' }).kind).toBe('ATTENTION');
    expect(classifySyncError({ providerStatus: 401 }).code).toBe('UNAUTHORIZED');
    expect(classifySyncError({ providerStatus: 403, message: 'insufficientPermissions' }).code).toBe('INSUFFICIENT_SCOPE');
    expect(classifySyncError({ providerStatus: 403, message: 'PERMISSION_DENIED' }).code).toBe('ACCESS_DENIED');
    expect(classifySyncError({ providerStatus: 403, message: 'The caller does not have permission' }).code).toBe('ACCESS_DENIED');
  });

  it('classifies missing/invalid resources as permanent', () => {
    expect(classifySyncError({ providerStatus: 404 }).kind).toBe('PERMANENT');
    expect(classifySyncError({ providerStatus: 400 }).kind).toBe('PERMANENT');
    expect(classifySyncError({ providerStatus: 422 }).kind).toBe('PERMANENT');
  });

  it('never leaks credential-looking text into log messages', () => {
    const classified = classifySyncError({
      providerStatus: 400,
      message: 'bad request Bearer abc123 access_token=xyz refresh_token=leak',
    });
    expect(classified.message).not.toContain('abc123');
    expect(classified.message).not.toContain('Bearer');
  });

  it('backs off exponentially for retryable failures only', () => {
    expect(retryDelaySeconds('RETRYABLE', 1)).toBe(30);
    expect(retryDelaySeconds('RETRYABLE', 2)).toBe(60);
    expect(retryDelaySeconds('RETRYABLE', 4)).toBe(240);
    expect(retryDelaySeconds('RETRYABLE', 100)).toBe(1920);
    expect(retryDelaySeconds('PERMANENT', 1)).toBe(3600);
    expect(retryDelaySeconds('ATTENTION', 3)).toBe(3600);
  });

  it('builds duplicate-code conflicts that name the code', () => {
    const conflict = duplicateOrderCodeConflict('ORD-77');
    expect(conflict.kind).toBe('CONFLICT');
    expect(conflict.message).toContain('ORD-77');
  });
});
