/**
 * Rack label content rules.
 *
 * The printing settings decide how a rack label LOOKS; this module decides
 * what it SAYS: exactly `RACK-` followed by the rack's actual number, nothing
 * else. Selection helpers keep big, multi-page selections duplicate-free and
 * deterministic regardless of the order the user clicked them.
 */

/** Maximum racks one Select All may resolve, so a selection stays a small payload. */
export const MAX_RACK_LABEL_SELECTION = 5000;

/** The full printed content of a rack label — exactly the rack number. */
export function rackLabelContent(number: number): string {
  return `RACK-${number}`;
}

export type RackSelectionEntry = { id: string; number: number };

/**
 * Merges racks into the selection. Ids are the selection key, so a rack that
 * is already selected is never duplicated and re-selecting it keeps the
 * original entry untouched.
 */
export function mergeSelectedRacks(selected: readonly RackSelectionEntry[], racks: readonly RackSelectionEntry[]): RackSelectionEntry[] {
  const byId = new Map(selected.map((entry) => [entry.id, entry]));
  for (const rack of racks) {
    if (!byId.has(rack.id)) byId.set(rack.id, rack);
  }
  return [...byId.values()];
}

/** Removes the given rack ids from the selection. */
export function removeSelectedRacks(selected: readonly RackSelectionEntry[], ids: readonly string[]): RackSelectionEntry[] {
  const removed = new Set(ids);
  return selected.filter((entry) => !removed.has(entry.id));
}

/**
 * Print order: rack number ascending, then id — one label per selected rack,
 * exactly once, no matter in which order the user selected them.
 */
export function sortSelectedRacks(selected: readonly RackSelectionEntry[]): RackSelectionEntry[] {
  return [...selected].sort((a, b) => (a.number - b.number) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
