/**
 * Client-safe shapes and pure helpers for the catalogue settings screen.
 *
 * Kept out of the component files so the category-tree rules (indentation,
 * cycle-safe parent choices) are unit-testable without rendering anything.
 */

export type CatalogueCategory = {
  id: string;
  name: string;
  isActive: boolean;
  parentId: string | null;
  _count: { products: number; children: number };
};

export type CatalogueBrand = {
  id: string;
  name: string;
  isActive: boolean;
  _count: { products: number };
};

export type CatalogueAttributeValue = {
  id: string;
  value: string;
  isActive: boolean;
  /** `variants` blocks deletion; `productAttributeValues` never does. */
  _count: { variants: number; productAttributeValues: number };
};

export type CatalogueAttribute = {
  id: string;
  name: string;
  isActive: boolean;
  supportsImages: boolean;
  _count: { productAttributes: number };
  values: CatalogueAttributeValue[];
};

export type CatalogueTab = 'categories' | 'brands' | 'attributes';

/** What the shared delete confirmation dialog is currently about. */
export type CatalogueDeleteRequest = {
  kind: 'category' | 'brand' | 'attribute' | 'value';
  id: string;
  name: string;
  blocked: string | null;
  note: string | null;
};

/** First field error, or the action's own message. Used by every form here. */
export function messageOf(result: { ok: false; error: string; fieldErrors?: Record<string, string[]> }): string {
  return Object.values(result.fieldErrors ?? {}).flat()[0] ?? result.error;
}

export const CATALOGUE_TABS: ReadonlyArray<{ value: CatalogueTab; label: string }> = [
  { value: 'categories', label: 'Categories' },
  { value: 'brands', label: 'Brands' },
  { value: 'attributes', label: 'Attributes' },
];

/** Filters rows by a free-text search over their visible labels. */
export function matchesSearch(query: string, ...labels: Array<string | null | undefined>): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return labels.some((label) => (label ?? '').toLowerCase().includes(needle));
}

/** Ids of a category and everything beneath it — the moves that would loop. */
export function descendantIds(categories: readonly CatalogueCategory[], rootId: string): Set<string> {
  const childrenOf = new Map<string, string[]>();
  for (const category of categories) {
    if (!category.parentId) continue;
    childrenOf.set(category.parentId, [...(childrenOf.get(category.parentId) ?? []), category.id]);
  }
  const found = new Set<string>();
  const stack = [rootId];
  while (stack.length > 0) {
    const id = stack.pop() as string;
    for (const child of childrenOf.get(id) ?? []) {
      if (found.has(child)) continue;
      found.add(child);
      stack.push(child);
    }
  }
  return found;
}

/**
 * The categories a given category may move under: everything except itself and
 * its own descendants. The server re-validates every move against real data,
 * so this only keeps the selector honest — it is never the enforcement.
 */
export function eligibleParentChoices(categories: readonly CatalogueCategory[], categoryId: string): CatalogueCategory[] {
  const excluded = descendantIds(categories, categoryId);
  excluded.add(categoryId);
  return categories.filter((candidate) => !excluded.has(candidate.id));
}

/** One rendered row of the category tree, depth-first with its indentation depth. */
export type CategoryTreeRow = { category: CatalogueCategory; depth: number; hasChildren: boolean };

/**
 * Flattens the category list into depth-first tree rows.
 *
 * Roots are the top-level categories, each followed by its children indented
 * one level. `expanded` collapses a node's subtree; `query` keeps every
 * matching category together with its ancestors, so a search never orphans a
 * match from the branch it sits in. Ancestors are always shown expanded while
 * a search is active.
 */
export function categoryTreeRows(
  categories: readonly CatalogueCategory[],
  options: { expanded: ReadonlySet<string>; query: string },
): CategoryTreeRow[] {
  const childrenOf = new Map<string | null, CatalogueCategory[]>();
  for (const category of categories) {
    const key = category.parentId && categories.some((candidate) => candidate.id === category.parentId) ? category.parentId : null;
    childrenOf.set(key, [...(childrenOf.get(key) ?? []), category]);
  }
  for (const list of childrenOf.values()) list.sort((a, b) => a.name.localeCompare(b.name));

  const query = options.query.trim();
  // With a search active, keep matches and every ancestor of a match.
  let visible: Set<string> | null = null;
  if (query) {
    visible = new Set<string>();
    const byId = new Map(categories.map((category) => [category.id, category]));
    for (const category of categories) {
      if (!matchesSearch(query, category.name)) continue;
      let cursor: CatalogueCategory | undefined = category;
      const seen = new Set<string>();
      while (cursor && !seen.has(cursor.id)) {
        seen.add(cursor.id);
        visible.add(cursor.id);
        cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
      }
    }
  }

  const rows: CategoryTreeRow[] = [];
  const walk = (parentId: string | null, depth: number) => {
    for (const category of childrenOf.get(parentId) ?? []) {
      if (visible && !visible.has(category.id)) continue;
      const children = childrenOf.get(category.id) ?? [];
      rows.push({ category, depth, hasChildren: children.length > 0 });
      // A search always shows the matched branch; otherwise honour the toggle.
      if (query || options.expanded.has(category.id)) walk(category.id, depth + 1);
    }
  };
  walk(null, 0);
  return rows;
}
