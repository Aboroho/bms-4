import { stableStringify } from '../../domain/canonical';

/**
 * Shared preview helpers for approval handlers. Previews store COMPLETE
 * current and proposed values (never truncated copies): the administrator
 * must be able to inspect exactly what will change before approving. Each
 * change is classified as added / changed / cleared / unchanged so the UI
 * can badge it without re-deriving semantics from raw values.
 */

export type PreviewChangeKind = 'added' | 'changed' | 'cleared' | 'unchanged';

function isEmptyValue(value: unknown): boolean {
  return value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0);
}

export function classifyChange(from: unknown, to: unknown): PreviewChangeKind {
  if (stableStringify(from ?? null) === stableStringify(to ?? null)) return 'unchanged';
  if (isEmptyValue(from) && !isEmptyValue(to)) return 'added';
  if (!isEmptyValue(from) && isEmptyValue(to)) return 'cleared';
  return 'changed';
}

export type PreviewChange = {
  field: string;
  label: string;
  from: unknown;
  to: unknown;
  kind: PreviewChangeKind;
};

/**
 * Build the preview `changes` list for the given fields, reading current
 * values from `current` and proposed values from `proposed` (both complete,
 * untruncated). Fields whose proposed value is `undefined` are skipped by
 * the caller (they are not part of the proposal).
 */
export function buildPreviewChanges(
  current: Record<string, unknown>,
  proposed: Record<string, unknown>,
  fields: readonly string[],
  labels?: Partial<Record<string, string>>,
): PreviewChange[] {
  return fields.map((field) => {
    const from = current[field] ?? null;
    const to = proposed[field] ?? null;
    return {
      field,
      label: labels?.[field] ?? field,
      from,
      to,
      kind: classifyChange(from, to),
    };
  });
}
