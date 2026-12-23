'use client';

import * as React from 'react';
import { toast } from 'sonner';
import { ArrowUpDown, ChevronDown, ChevronRight, CornerDownRight, MoreHorizontal, Pencil, Plus, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { createCategoryAction, toggleCategoryAction } from '@/features/settings/server/actions';
import { categoryTreeRows, messageOf, type CatalogueCategory, type CatalogueDeleteRequest } from './catalogue-model';

/**
 * The Categories tab: an expandable parent/child tree with indentation.
 *
 * Every row-level action — Rename, Hide/Restore, Add child, Move, Delete —
 * lives inside that row's three-dot menu. The move selector opens in a dialog
 * whose choices already exclude the category itself and its descendants; the
 * server re-validates every move, so a loop can never be written even if this
 * list were stale.
 */
export function CategoryPanel({
  categories,
  search,
  canManage,
  pending,
  run,
  onRename,
  onDelete,
  onMove,
  onAddChild,
}: {
  categories: CatalogueCategory[];
  search: string;
  canManage: boolean;
  pending: boolean;
  run: (task: () => Promise<void>) => void;
  onRename: (target: { kind: 'category'; id: string; name: string }) => void;
  onDelete: (target: CatalogueDeleteRequest) => void;
  onMove: (category: CatalogueCategory) => void;
  onAddChild: (parent: CatalogueCategory) => void;
}) {
  const [expanded, setExpanded] = React.useState<Set<string>>(() => new Set(categories.map((category) => category.id)));
  const [name, setName] = React.useState('');
  const [parent, setParent] = React.useState('');

  const rows = categoryTreeRows(categories, { expanded, query: search });

  const toggleExpanded = (id: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const addCategory = (event: React.FormEvent) => {
    event.preventDefault();
    run(async () => {
      const result = await createCategoryAction({ name, parentId: parent || null, isActive: true });
      if (result.ok) {
        toast.success(`Category “${result.data.name}” added.`);
        if (parent) setExpanded((current) => new Set(current).add(parent));
        setName('');
        setParent('');
      } else {
        toast.error(messageOf(result));
      }
    });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Categories</CardTitle>
        <CardDescription>Hiding stops a category being offered for new products; existing products keep it.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {canManage ? (
          <form onSubmit={addCategory} className="space-y-2 rounded-lg border bg-muted/20 p-2.5">
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="category-name" className="text-xs">
                  New category
                </Label>
                <Input id="category-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. Sandals" maxLength={150} />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Parent (optional)</Label>
                <Select value={parent || 'none'} onValueChange={(value) => setParent(value === 'none' ? '' : value)}>
                  <SelectTrigger className="h-9 text-xs" aria-label="Parent for the new category">
                    <SelectValue placeholder="No parent" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">No parent (top level)</SelectItem>
                    {categories.map((category) => (
                      <SelectItem key={category.id} value={category.id}>
                        {category.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <Button type="submit" size="sm" className="w-full sm:w-auto" loading={pending} disabled={!name.trim()}>
              <Plus className="size-3.5" /> Add category
            </Button>
          </form>
        ) : null}

        <ul className="divide-y" aria-label="Category tree">
          {rows.length === 0 ? <li className="py-4 text-center text-xs text-muted-foreground">No categories match.</li> : null}
          {rows.map(({ category, depth, hasChildren }) => {
            const blocked =
              category._count.products > 0 || category._count.children > 0
                ? `${category._count.products} product(s) and ${category._count.children} child categor${category._count.children === 1 ? 'y' : 'ies'} still refer to it.`
                : null;
            const isOpen = expanded.has(category.id) || search.trim().length > 0;
            return (
              <li key={category.id} className="py-2" data-category-depth={depth}>
                <div className="flex items-start justify-between gap-2" style={{ paddingLeft: `${depth * 1.25}rem` }}>
                  <div className="flex min-w-0 items-start gap-1.5">
                    {hasChildren ? (
                      <button
                        type="button"
                        aria-label={`${isOpen ? 'Collapse' : 'Expand'} ${category.name}`}
                        aria-expanded={isOpen}
                        onClick={() => toggleExpanded(category.id)}
                        className="mt-0.5 shrink-0 rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {isOpen ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
                      </button>
                    ) : (
                      <span className="mt-0.5 inline-block size-4 shrink-0" aria-hidden />
                    )}
                    <div className="min-w-0">
                      <p className={`break-words text-sm font-medium ${category.isActive ? '' : 'text-muted-foreground line-through'}`}>{category.name}</p>
                      <p className="text-xs text-muted-foreground">
                        {category._count.products} product(s)
                        {category._count.children > 0 ? ` · ${category._count.children} sub-categor${category._count.children === 1 ? 'y' : 'ies'}` : ''}
                      </p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Badge variant={category.isActive ? 'success' : 'muted'}>{category.isActive ? 'Active' : 'Hidden'}</Badge>
                    {canManage ? (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button type="button" size="icon" variant="ghost" className="size-8 shrink-0" aria-label={`Actions for ${category.name}`} disabled={pending}>
                            <MoreHorizontal className="size-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem
                            onSelect={() => onRename({ kind: 'category', id: category.id, name: category.name })}
                          >
                            <Pencil className="size-3.5" /> Rename
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onSelect={() =>
                              run(async () => {
                                const result = await toggleCategoryAction({ id: category.id, isActive: !category.isActive });
                                if (result.ok) toast.success(category.isActive ? `“${category.name}” hidden.` : `“${category.name}” restored.`);
                                else toast.error(result.error);
                              })
                            }
                          >
                            {category.isActive ? 'Hide' : 'Restore'}
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => onAddChild(category)}>
                            <CornerDownRight className="size-3.5" /> Add child category
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => onMove(category)}>
                            <ArrowUpDown className="size-3.5" /> Move to another parent…
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            variant="destructive"
                            onSelect={() => onDelete({ kind: 'category', id: category.id, name: category.name, blocked, note: null })}
                          >
                            <Trash2 className="size-3.5" /> Delete
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    ) : null}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}
