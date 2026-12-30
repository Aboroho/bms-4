import 'server-only';

import type { CellValue } from '@/features/integrations/domain/service-contracts';
import { prisma } from '@/lib/db';
import { ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { canInStore, requireStorePermission } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';
import { columnIndexToLetter, sortMappings, type SpreadsheetColumnMapping } from '../../domain/mapping-policy';
import { validateTemplate } from '../../domain/template-parser';
import { renderTemplate } from '../../domain/template-renderer';
import { loadOrderSnapshot } from '../services/order-snapshot';

export type OrderPreviewRow = {
  columnIndex: number;
  letter: string;
  template: string;
  rendered: CellValue;
  isEmpty: boolean;
  isMatching: boolean;
};

/**
 * Renders a draft mapping against a real order from the store. Read-only —
 * preview never writes to Google Sheets.
 */
export async function getOrderPreview(
  user: SessionUser,
  input: {
    storeId: string;
    orderId: string;
    mappings: SpreadsheetColumnMapping[];
    matchingColumnIndex: number;
  },
): Promise<{ orderCode: string; rows: OrderPreviewRow[] }> {
  requireStorePermission(user, input.storeId, 'orders.spreadsheet.manage');
  const errors = input.mappings.flatMap((m) =>
    validateTemplate(m.template).map((issue) => `Column ${columnIndexToLetter(m.columnIndex)}: ${issue}`),
  );
  if (errors.length > 0) throw new ValidationError(errors.join(' '));

  const snapshot = await loadOrderSnapshot(prisma, input.orderId);
  if (!snapshot) throw new NotFoundError('Order');
  if (snapshot.storeId !== input.storeId || !canInStore(user, snapshot.storeId, 'orders.spreadsheet.manage')) {
    throw new ForbiddenError('You do not have access to that order in this store.');
  }

  const rows = sortMappings(input.mappings).map((mapping) => {
    const rendered = renderTemplate(mapping.template, snapshot.values);
    return {
      columnIndex: mapping.columnIndex,
      letter: columnIndexToLetter(mapping.columnIndex),
      template: mapping.template,
      rendered,
      isEmpty: rendered === null || rendered === '',
      isMatching: mapping.columnIndex === input.matchingColumnIndex,
    };
  });
  return { orderCode: snapshot.code, rows };
}
