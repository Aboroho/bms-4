/**
 * Print-all (Ready to dispatch) rules.
 *
 * The sweep prints every eligible READY_TO_DISPATCH order of one store — it is
 * deliberately independent of the current page, the card selection, and any
 * other active filter. These pure predicates keep the visibility rule out of
 * the React components.
 */

/** The one status Print all serves. */
export const PRINT_ALL_STATUS = 'READY_TO_DISPATCH';

/**
 * The action is shown only when exactly one status filter is active and it is
 * Ready to Dispatch, a single store is selected (never All Stores), and the
 * user may print courier labels. Hidden for multi-status views, All Stores, or
 * a missing printing permission.
 */
export function printAllVisible(input: {
  statusFilters: readonly string[];
  isAllStores: boolean;
  hasPrintPermission: boolean;
}): boolean {
  return (
    input.hasPrintPermission &&
    !input.isAllStores &&
    input.statusFilters.length === 1 &&
    input.statusFilters[0] === PRINT_ALL_STATUS
  );
}

/**
 * Assembles loaded rows into the deterministic selection order, regardless of
 * the order in which concurrent batches resolved. Any missing id is left for
 * the caller's failure accounting — rows are never reordered or invented.
 */
export function assembleOrderedRows<T extends { id: string }>(
  orderedIds: readonly string[],
  rowsById: ReadonlyMap<string, T>,
): T[] {
  const rows: T[] = [];
  for (const id of orderedIds) {
    const row = rowsById.get(id);
    if (row) rows.push(row);
  }
  return rows;
}
