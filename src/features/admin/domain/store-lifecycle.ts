/**
 * Store management lifecycle — pure domain rules, shared by the server
 * commands and the client UI so both sides agree on what a store's state
 * allows.
 *
 * Lifecycle (one direction, each step an explicit action):
 *
 *   Active ⇄ Inactive → Deleted (soft) → Inactive (restore) → … 
 *                                      → Permanently deleted (purge, final)
 *
 * - An ACTIVE store can never be deleted; it must be deactivated first.
 * - Soft deletion only accepts an inactive store and preserves every record.
 * - Restore returns a deleted store to INACTIVE — a separate activation is
 *   required before it becomes operational again.
 * - Permanent deletion is only available from Deleted, needs a typed
 *   confirmation, and is refused while cross-store dependencies exist that
 *   cannot be purged without corrupting another store's data.
 */

export type StoreLifecycleState = 'ACTIVE' | 'INACTIVE' | 'DELETED';

export type StoreLifecycleInput = {
  isActive: boolean;
  deletedAt: Date | string | null;
};

export function storeLifecycleState(store: StoreLifecycleInput): StoreLifecycleState {
  if (store.deletedAt) return 'DELETED';
  return store.isActive ? 'ACTIVE' : 'INACTIVE';
}

export type StoreLifecycleAction =
  | 'edit'
  | 'activate'
  | 'deactivate'
  | 'soft-delete'
  | 'restore'
  | 'permanent-delete';

/** The actions a store's current state allows — the UI renders exactly these. */
export function allowedStoreActions(state: StoreLifecycleState): StoreLifecycleAction[] {
  switch (state) {
    case 'ACTIVE':
      // An active store must be deactivated before it can be deleted.
      return ['edit', 'deactivate'];
    case 'INACTIVE':
      return ['edit', 'activate', 'soft-delete'];
    case 'DELETED':
      // Restore keeps the store inactive; permanent deletion is final.
      return ['restore', 'permanent-delete'];
  }
}

/**
 * The permanent-deletion confirmation must match the store's exact name or
 * code. Whitespace is trimmed and the comparison is case-insensitive so the
 * confirmation protects against muscle memory without punishing casing.
 */
export function matchesPermanentDeleteConfirmation(
  confirmText: string,
  store: { name: string; code: string },
): boolean {
  const typed = confirmText.trim().toLowerCase();
  if (!typed) return false;
  return typed === store.name.trim().toLowerCase() || typed === store.code.trim().toLowerCase();
}

/** One cross-store dependency that blocks permanent deletion, explained. */
export type StorePurgeBlocker = {
  /** Machine-readable category, e.g. 'POSTED_CROSS_STORE_TRANSFERS'. */
  kind: string;
  /** How many records of this kind block the purge. */
  count: number;
  /** Concise, human-readable explanation shown verbatim in the UI. */
  message: string;
};

/** Purge preview: what would be removed, and what refuses to let it happen. */
export type StorePurgePreview = {
  store: { id: string; name: string; code: string };
  /** Counts of store-owned records that permanent deletion would remove. */
  counts: {
    orders: number;
    purchases: number;
    transfers: number;
    adjustments: number;
    expenses: number;
    paymentBatches: number;
    accountingBatches: number;
    stockBalances: number;
    stockMovements: number;
    racks: number;
    notifications: number;
    courierRecords: number;
    communicationAccounts: number;
    userAssignments: number;
    activityEntries: number;
  };
  /** Cross-store dependencies that make a safe purge impossible right now. */
  blockers: StorePurgeBlocker[];
  /** True when the purge can run: no blockers and the store is in Deleted. */
  canPurge: boolean;
};
