import { describe, expect, it } from 'vitest';
import {
  categoryTreeRows,
  descendantIds,
  eligibleParentChoices,
  matchesSearch,
  type CatalogueCategory,
} from '@/features/settings/ui/components/catalogue/catalogue-model';

const category = (id: string, name: string, parentId: string | null = null): CatalogueCategory => ({
  id,
  name,
  isActive: true,
  parentId,
  _count: { products: 0, children: 0 },
});

const tree: CatalogueCategory[] = [
  category('footwear', 'Footwear'),
  category('shoes', 'Shoes', 'footwear'),
  category('sandals', 'Sandals', 'footwear'),
  category('sports', 'Sports shoes', 'shoes'),
  category('bags', 'Bags'),
  category('wallets', 'Wallets', 'bags'),
];

describe('catalogue category tree helpers', () => {
  it('lists every descendant of a category, at any depth', () => {
    expect([...descendantIds(tree, 'footwear')].sort()).toEqual(['sandals', 'shoes', 'sports']);
    expect([...descendantIds(tree, 'shoes')]).toEqual(['sports']);
    expect([...descendantIds(tree, 'wallets')]).toEqual([]);
  });

  it('offers only cycle-safe parents: never the category itself or its descendants', () => {
    const choices = eligibleParentChoices(tree, 'footwear').map((entry) => entry.id);
    expect(choices).toContain('bags');
    expect(choices).toContain('wallets');
    expect(choices).not.toContain('footwear');
    expect(choices).not.toContain('shoes');
    expect(choices).not.toContain('sandals');
    expect(choices).not.toContain('sports');
    // A leaf can move under anything except itself.
    const leaf = eligibleParentChoices(tree, 'wallets').map((entry) => entry.id);
    expect(leaf).toHaveLength(tree.length - 1);
  });

  it('flattens the tree depth-first with one indentation level per depth', () => {
    const expanded = new Set(tree.map((entry) => entry.id));
    const rows = categoryTreeRows(tree, { expanded, query: '' });
    expect(rows.map((row) => [row.category.id, row.depth])).toEqual([
      ['bags', 0],
      ['wallets', 1],
      ['footwear', 0],
      ['sandals', 1],
      ['shoes', 1],
      ['sports', 2],
    ]);
  });

  it('collapses a subtree when its parent is not expanded', () => {
    const rows = categoryTreeRows(tree, { expanded: new Set(['bags']), query: '' });
    expect(rows.map((row) => row.category.id)).toEqual(['bags', 'wallets', 'footwear']);
    expect(rows.find((row) => row.category.id === 'footwear')?.hasChildren).toBe(true);
  });

  it('keeps matches together with their ancestors while a search is active, expanded or not', () => {
    const rows = categoryTreeRows(tree, { expanded: new Set(), query: 'sports' });
    expect(rows.map((row) => row.category.id)).toEqual(['footwear', 'shoes', 'sports']);
    expect(rows.map((row) => row.depth)).toEqual([0, 1, 2]);
  });

  it('treats an unknown parent as top level instead of dropping the row', () => {
    const orphaned = [category('a', 'A'), category('b', 'B', 'missing')];
    const rows = categoryTreeRows(orphaned, { expanded: new Set(['a', 'b']), query: '' });
    expect(rows.map((row) => row.category.id).sort()).toEqual(['a', 'b']);
  });

  it('matches search text case-insensitively across labels', () => {
    expect(matchesSearch('san', 'Sandals')).toBe(true);
    expect(matchesSearch('xyz', 'Sandals', 'Footwear')).toBe(false);
    expect(matchesSearch('', 'anything')).toBe(true);
  });
});
