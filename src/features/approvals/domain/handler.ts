import type { PermissionKey } from '@/lib/permissions/catalogue';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Feature-handler contract for the approval engine.
 *
 * A handler owns ONE action type (e.g. `product.update_content`). It
 * validates a proposed payload against current business state, captures the
 * snapshot + version/fingerprint guards, builds the human preview, and —
 * only after approval — executes through the feature's existing application
 * command. Handlers never mutate business tables themselves and never run
 * inside the approval engine's transactions.
 */
export type ValidatedProposal = {
  /** Target entity id the payload refers to (also embedded in the payload). */
  targetEntityId: string;
  /** Short human summary heading (e.g. the product title). */
  title?: string;
  /** Sanitized, JSON-safe payload — exactly what execute() will apply. */
  payload: Record<string, unknown>;
  /** Current relevant values, captured at proposal time. */
  snapshot: Record<string, unknown> | null;
  /** Server-generated preview (current vs proposed) shown to the approver. */
  preview: Record<string, unknown>;
  /** Optimistic-concurrency version of the target resource, if it has one. */
  expectedVersion: number | null;
  /** Hash of the current relevant values; rechecked before execution. */
  fingerprint: string | null;
};

export type ImportedAssetRecord = {
  assetId: string;
  url: string;
};

export type ApprovalItemForExecution = {
  reference: string;
  targetEntityId: string;
  payload: Record<string, unknown>;
  snapshot: Record<string, unknown> | null;
  expectedVersion: number | null;
  fingerprint: string | null;
  /**
   * Execution-attempt context for crash recovery. `executionToken` fences
   * this attempt: handlers that perform external side effects (media
   * imports) record each completed import via `recordImportedAsset`, which
   * the apply flow persists on the item in a token-conditional write. A
   * retry after a crash finds them in `importedAssets` and does not repeat
   * the import. Optional so older/simpler handlers need not care.
   */
  itemId?: string;
  executionToken?: string | null;
  importedAssets?: Record<string, ImportedAssetRecord>;
  recordImportedAsset?: (sourceUrl: string, asset: ImportedAssetRecord) => Promise<void>;
};

export type ApprovalHandler = {
  /** Registered action type, e.g. `product.update_content`. */
  actionType: string;
  /** Owning feature slug recorded on the request, e.g. `catalogue`. */
  feature: string;
  /** Target entity type label, e.g. `Product`. */
  targetEntityType: string;
  /**
   * BMS permissions the actor must hold both to propose AND to execute this
   * action. The engine checks them at creation and again at execution, so a
   * revocation in between blocks application.
   */
  requiredPermissions: readonly PermissionKey[];
  /** Validate an untrusted proposal payload. Must not mutate anything. */
  validate(actor: SessionUser, payload: unknown): Promise<ValidatedProposal>;
  /**
   * Apply an approved proposal through the feature's existing command.
   * Must re-verify the fingerprint/version first and throw
   * ApprovalConflictError when the target moved on.
   */
  execute(actor: SessionUser, item: ApprovalItemForExecution): Promise<unknown>;
  /**
   * Optional crash-recovery probe: re-verify fingerprint/version WITHOUT
   * mutating anything, throwing ApprovalConflictError when the target has
   * moved since the proposal (including movement caused by a crashed
   * earlier attempt that already applied the change). The recovery flow
   * only auto-reclaims an interrupted attempt when this passes; handlers
   * without it are treated as unrecoverable automatically and surface for
   * administrator intervention instead.
   */
  assertStillCurrent?(actor: SessionUser, item: ApprovalItemForExecution): Promise<void>;
};
