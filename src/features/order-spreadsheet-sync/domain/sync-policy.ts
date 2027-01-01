/**
 * Synchronization error classification and retry pacing. Pure and shared by
 * the worker and by tests. Provider errors are read duck-typed
 * (`providerStatus`/`providerErrorCode`/`code`) so the domain stays free of
 * provider imports; messages are sanitized before they can reach a log row.
 */

export type SyncErrorKind = 'RETRYABLE' | 'PERMANENT' | 'ATTENTION' | 'CONFLICT';

export type ClassifiedSyncError = {
  kind: SyncErrorKind;
  code: string;
  /** Safe, concise message — never contains tokens or payloads. */
  message: string;
};

function asRecord(error: unknown): Record<string, unknown> | null {
  return error && typeof error === 'object' ? (error as Record<string, unknown>) : null;
}

function numberProp(record: Record<string, unknown>, key: string): number | null {
  const value = record[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function stringProp(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function cleanMessage(raw: string | null, fallback: string): string {
  if (!raw) return fallback;
  const cleaned = raw.replace(/\s+/g, ' ').trim().slice(0, 300);
  // Never echo anything that smells like a credential into a log row.
  if (/bearer\s|access[_-]?token|refresh[_-]?token|client[_-]?secret/i.test(cleaned)) return fallback;
  return cleaned || fallback;
}

const NETWORK_HINT = /fetch failed|network|econnreset|econnrefused|etimedout|timed?\s*out|socket|dns/i;

export function classifySyncError(error: unknown): ClassifiedSyncError {
  const record = asRecord(error);
  const status = record ? numberProp(record, 'providerStatus') : null;
  const providerCode = record ? stringProp(record, 'providerErrorCode') : null;
  const domainCode = record ? stringProp(record, 'code') : null;
  const rawMessage = record ? stringProp(record, 'message') : null;

  if (status === 429) {
    return { kind: 'RETRYABLE', code: 'RATE_LIMITED', message: 'Google rate limited the request; it will retry with backoff.' };
  }
  if (status !== null && status >= 500) {
    return { kind: 'RETRYABLE', code: 'PROVIDER_5XX', message: cleanMessage(rawMessage, 'Google Sheets is temporarily unavailable; it will retry with backoff.') };
  }
  if (providerCode === 'invalid_grant' || domainCode === 'INTEGRATION_CONNECTION_INACTIVE' || domainCode === 'INTEGRATION_NO_CREDENTIALS') {
    return { kind: 'ATTENTION', code: 'CONNECTION_REVOKED', message: 'The Google connection is no longer authorized. Reconnect it on the Integrations page.' };
  }
  if (status === 401) {
    return { kind: 'ATTENTION', code: 'UNAUTHORIZED', message: 'Google rejected the connection\u2019s authorization. Reconnect the account on the Integrations page.' };
  }
  if (status === 403) {
    // Only a genuine scope shortage points at reauthorization; a generic
    // PERMISSION_DENIED usually means the account cannot open this file.
    const insufficient = /insufficient/i.test(`${providerCode ?? ''} ${rawMessage ?? ''}`);
    return insufficient
      ? { kind: 'ATTENTION', code: 'INSUFFICIENT_SCOPE', message: 'The Google connection lacks a required permission. Reauthorize it on the Integrations page.' }
      : { kind: 'ATTENTION', code: 'ACCESS_DENIED', message: 'Google denied access to this spreadsheet. Check that the connected account can open it, or choose another workbook.' };
  }
  if (status === 404) {
    return { kind: 'PERMANENT', code: 'NOT_FOUND', message: 'The configured workbook or worksheet no longer exists or is not accessible. Edit the destination to choose it again.' };
  }
  if (status === 400) {
    return { kind: 'PERMANENT', code: 'INVALID_REQUEST', message: cleanMessage(rawMessage, 'Google rejected the spreadsheet update. Check the destination\u2019s worksheet and column settings.') };
  }
  if (domainCode === 'INTEGRATION_SERVICE_MISMATCH' || domainCode === 'INTEGRATION_SCOPE' || domainCode === 'INTEGRATION_PROVIDER') {
    return { kind: 'ATTENTION', code: domainCode, message: 'The configured Google connection can no longer be used for this destination. Reconnect it or edit the destination.' };
  }
  if (domainCode === 'PICKER_REAUTHORIZATION_REQUIRED') {
    return { kind: 'ATTENTION', code: domainCode, message: 'The Google connection needs reauthorization before it can be used for spreadsheet sync.' };
  }
  if (domainCode === 'ENGINE_LAYOUT_DRIFT') {
    return { kind: 'RETRYABLE', code: domainCode, message: 'The worksheet layout changed while rows were being written; it will be re-planned on retry.' };
  }
  if (error instanceof TypeError || NETWORK_HINT.test(rawMessage ?? '')) {
    return { kind: 'RETRYABLE', code: 'NETWORK', message: 'A network error interrupted the Google Sheets request; it will retry with backoff.' };
  }
  if (status !== null && status >= 400) {
    return { kind: 'PERMANENT', code: `PROVIDER_${status}`, message: cleanMessage(rawMessage, 'Google Sheets rejected the update.') };
  }
  return { kind: 'RETRYABLE', code: 'UNKNOWN', message: 'Synchronization did not complete; it will retry with backoff.' };
}

/** Seconds to wait before the next attempt for a failure of this kind. */
export function retryDelaySeconds(kind: SyncErrorKind, attempts: number): number {
  if (kind !== 'RETRYABLE') return 3600;
  const exponent = Math.min(Math.max(attempts - 1, 0), 6);
  return Math.min(3600, 30 * 2 ** exponent);
}

export function orderCodeCollisionConflict(currentCode: string): ClassifiedSyncError {
  return {
    kind: 'CONFLICT',
    code: 'ORDER_CODE_COLLISION',
    message: `Order code ${currentCode} already exists on a different spreadsheet row. BMS changed nothing \u2014 the code may belong to another order; fix the duplicate in Google Sheets, then retry.`,
  };
}

export function syncedRowMissingConflict(code: string): ClassifiedSyncError {
  return {
    kind: 'CONFLICT',
    code: 'SYNCED_ROW_MISSING',
    message: `The spreadsheet row previously synced for order code ${code} no longer exists. BMS changed nothing \u2014 restore that row in Google Sheets (with the same order code), then retry.`,
  };
}

export function unownedOrderCodeConflict(currentCode: string): ClassifiedSyncError {
  return {
    kind: 'CONFLICT',
    code: 'UNOWNED_ORDER_CODE',
    message: `Order code ${currentCode} already exists in the worksheet but BMS has no record of syncing this order there. BMS changed nothing \u2014 verify the existing row belongs to this order, then remove it or retry after correcting the sheet.`,
  };
}

export function duplicateOrderCodeConflict(currentCode: string): ClassifiedSyncError {
  return {
    kind: 'CONFLICT',
    code: 'DUPLICATE_ORDER_CODE',
    message: `Order code ${currentCode} appears in more than one spreadsheet row. BMS changed nothing \u2014 remove the duplicate rows in Google Sheets, then retry.`,
  };
}

// ---------------------------------------------------------------------------
// Engine-managed destinations (row generation + hidden key column)
// ---------------------------------------------------------------------------

export function engineConfigInvalid(message: string): ClassifiedSyncError {
  return { kind: 'PERMANENT', code: 'INVALID_ROW_CONFIG', message };
}

export function engineGenerationFailed(message: string): ClassifiedSyncError {
  return { kind: 'PERMANENT', code: 'GENERATION_FAILED', message };
}

export function unownedMatchingRowConflict(rowNumber: number): ClassifiedSyncError {
  return {
    kind: 'CONFLICT',
    code: 'UNOWNED_MATCHING_ROW',
    message: `Row ${rowNumber} shows this order\u2019s data but is not managed by the automation. BMS changed nothing \u2014 move or remove that row in Google Sheets, then retry.`,
  };
}

export function duplicateOwnedKeyConflict(rowNumber: number): ClassifiedSyncError {
  return {
    kind: 'CONFLICT',
    code: 'DUPLICATE_OWNED_ROW',
    message: `Row ${rowNumber} repeats the identity of another automation-managed row. BMS changed nothing \u2014 remove one of the duplicated rows in Google Sheets, then retry.`,
  };
}
