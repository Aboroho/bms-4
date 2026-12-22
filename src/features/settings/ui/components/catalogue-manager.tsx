'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ArrowUpDown, ImageIcon, Pencil, Plus, Search, Tags, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ResponsiveDialog, useIsMobile } from '@/components/shared/responsive-dialog';
import { can } from '@/lib/auth/authorize';
import {
  addAttributeValueAction,
  createAttributeAction,
  createBrandAction,
  createCategoryAction,
  deleteAttributeAction,
  deleteAttributeValueAction,
  deleteBrandAction,
  deleteCategoryAction,
  moveCategoryAction,
  renameAttributeAction,
  renameBrandAction,
  renameCategoryAction,
  restoreAttributeValueAction,
  setAttributeImageSupportAction,
  toggleAttributeAction,
  toggleAttributeValueAction,
  toggleBrandAction,
  toggleCategoryAction,
} from '@/features/settings/server/actions';

type Category = { id: string; name: string; isActive: boolean; parentId: string | null; _count: { products: number; children: number } };
type Brand = { id: string; name: string; isActive: boolean; _count: { products: number } };
type AttributeValue = {
  id: string;
  value: string;
  isActive: boolean;
  _count: { variants: number; productAttributeValues: number };
};
type Attribute = {
  id: string;
  name: string;
  isActive: boolean;
  supportsImages: boolean;
  _count: { productAttributes: number };
  values: AttributeValue[];
};

type DeleteTarget = { kind: 'category' | 'brand' | 'attribute' | 'value'; id: string; name: string; blocked: string | null };

/** First field error, or the action's own message. Used by every form here. */
function messageOf(result: { ok: false; error: string; fieldErrors?: Record<string, string[]> }): string {
  return Object.values(result.fieldErrors ?? {}).flat()[0] ?? result.error;
}

/** Filters rows by a free-text search over their visible labels. */
function matches(query: string, ...labels: Array<string | null | undefined>): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return labels.some((label) => (label ?? '').toLowerCase().includes(needle));
}

/** Ids of a category and everything beneath it — the moves that would loop. */
function descendantIds(categories: Category[], rootId: string): Set<string> {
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
 * The vocabulary products are built from: categories, brands and attributes.
 *
 * Hiding is the normal path — it stops a record being offered for new products
 * while existing products and historic orders keep their labels. Permanent
 * deletion is offered only for unreferenced records, requires typing the name,
 * and is re-checked on the server inside the delete transaction. Usage counts
 * shown here are advisory; the server never trusts them.
 */
export function CatalogueManager({
  categories,
  brands,
  attributes,
  canManage,
}: {
  categories: Category[];
  brands: Brand[];
  attributes: Attribute[];
  canManage: boolean;
}) {
  const router = useRouter();
  const isMobile = useIsMobile();
  const [pending, startTransition] = React.useTransition();
  const [search, setSearch] = React.useState('');

  const [categoryName, setCategoryName] = React.useState('');
  const [categoryParent, setCategoryParent] = React.useState('');
  const [brandName, setBrandName] = React.useState('');
  const [attributeName, setAttributeName] = React.useState('');
  const [attributeValues, setAttributeValues] = React.useState('');
  const [attributeImages, setAttributeImages] = React.useState(true);
  const [valueDrafts, setValueDrafts] = React.useState<Record<string, string>>({});

  const [renaming, setRenaming] = React.useState<{ kind: 'category' | 'brand' | 'attribute'; id: string; name: string } | null>(null);
  const [renameDraft, setRenameDraft] = React.useState('');
  const [deleteTarget, setDeleteTarget] = React.useState<DeleteTarget | null>(null);
  const [deleteConfirm, setDeleteConfirm] = React.useState('');

  const run = (task: () => Promise<void>) => {
    startTransition(async () => {
      await task();
      router.refresh();
    });
  };

  const addCategory = (event: React.FormEvent) => {
    event.preventDefault();
    run(async () => {
      const result = await createCategoryAction({ name: categoryName, parentId: categoryParent || null, isActive: true });
      if (result.ok) {
        toast.success(`Category “${result.data.name}” added.`);
        setCategoryName('');
        setCategoryParent('');
      } else {
        toast.error(messageOf(result));
      }
    });
  };

  const addBrand = (event: React.FormEvent) => {
    event.preventDefault();
    run(async () => {
      const result = await createBrandAction({ name: brandName });
      if (result.ok) {
        toast.success(`Brand “${result.data.name}” added.`);
        setBrandName('');
      } else {
        toast.error(messageOf(result));
      }
    });
  };

  const addAttribute = (event: React.FormEvent) => {
    event.preventDefault();
    run(async () => {
      const result = await createAttributeAction({ name: attributeName, values: attributeValues.split(',').map((value) => value.trim()) });
      if (!result.ok) {
        toast.error(messageOf(result));
        return;
      }
      const created = await setAttributeImageSupportAction({ id: result.data.id, supportsImages: attributeImages });
      if (!created.ok) toast.error(messageOf(created));
      toast.success(`Attribute “${result.data.name}” added.`);
      setAttributeName('');
      setAttributeValues('');
      setAttributeImages(true);
    });
  };

  const addValue = (attributeId: string) => {
    const value = (valueDrafts[attributeId] ?? '').trim();
    if (!value) return;
    run(async () => {
      const result = await addAttributeValueAction({ attributeId, value });
      if (result.ok) {
        toast.success(`Value “${result.data.value}” added to ${result.data.propagatedTo} product(s).`);
        setValueDrafts((current) => ({ ...current, [attributeId]: '' }));
      } else {
        toast.error(messageOf(result));
      }
    });
  };

  const submitRename = () => {
    if (!renaming) return;
    const { kind, id } = renaming;
    const name = renameDraft.trim();
    run(async () => {
      const result =
        kind === 'category'
          ? await renameCategoryAction({ id, name })
          : kind === 'brand'
            ? await renameBrandAction({ id, name })
            : await renameAttributeAction({ id, name });
      if (result.ok) {
        toast.success('Renamed.');
        setRenaming(null);
        setRenameDraft('');
      } else {
        toast.error(messageOf(result));
      }
    });
  };

  const submitDelete = () => {
    if (!deleteTarget) return;
    const { kind, id } = deleteTarget;
    const confirmName = deleteConfirm.trim();
    run(async () => {
      const result =
        kind === 'category'
          ? await deleteCategoryAction({ id, confirmName })
          : kind === 'brand'
            ? await deleteBrandAction({ id, confirmName })
            : kind === 'attribute'
              ? await deleteAttributeAction({ id, confirmName })
              : await deleteAttributeValueAction({ id, confirmName });
      if (result.ok) {
        toast.success('Deleted.');
        setDeleteTarget(null);
        setDeleteConfirm('');
      } else {
        toast.error(messageOf(result));
      }
    });
  };

  const visibleCategories = categories.filter((category) => matches(search, category.name));
  const visibleBrands = brands.filter((brand) => matches(search, brand.name));
  const visibleAttributes = attributes.filter((attribute) => matches(search, attribute.name));

  const parentLabel = (parentId: string | null) => (parentId ? categories.find((category) => category.id === parentId)?.name ?? 'Unknown' : 'Top level');

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative w-full sm:max-w-sm">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search categories, brands and attributes"
            aria-label="Search catalogue settings"
            className="pl-8"
          />
        </div>
        <p className="text-xs text-muted-foreground">
          {categories.length} categories · {brands.length} brands · {attributes.length} attributes
        </p>
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Categories</CardTitle>
            <CardDescription>Hiding stops a category being offered for new products; existing products keep it.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {canManage ? (
              <form onSubmit={addCategory} className="space-y-2 rounded-lg border bg-muted/20 p-2.5">
                <div className="space-y-1">
                  <Label htmlFor="category-name" className="text-xs">
                    New category
                  </Label>
                  <Input id="category-name" value={categoryName} onChange={(event) => setCategoryName(event.target.value)} placeholder="e.g. Sandals" maxLength={150} />
                </div>
                <Select value={categoryParent || 'none'} onValueChange={(value) => setCategoryParent(value === 'none' ? '' : value)}>
                  <SelectTrigger className="h-9 text-xs">
                    <SelectValue placeholder="Parent (optional)" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">No parent</SelectItem>
                    {categories.map((category) => (
                      <SelectItem key={category.id} value={category.id}>
                        {category.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button type="submit" size="sm" className="w-full" loading={pending} disabled={!categoryName.trim()}>
                  <Plus className="size-3.5" /> Add category
                </Button>
              </form>
            ) : null}

            <ul className="divide-y">
              {visibleCategories.length === 0 ? <li className="py-4 text-center text-xs text-muted-foreground">No categories match.</li> : null}
              {visibleCategories.map((category) => {
                const blocked = category._count.products > 0 || category._count.children > 0
                  ? `${category._count.products} product(s) and ${category._count.children} child categor(ies) still refer to it.`
                  : null;
                return (
                  <li key={category.id} className="space-y-1.5 py-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className={`break-words text-sm font-medium ${category.isActive ? '' : 'text-muted-foreground line-through'}`}>{category.name}</p>
                        <p className="text-xs text-muted-foreground">
                          {parentLabel(category.parentId)} · {category._count.products} product(s)
                          {category._count.children > 0 ? ` · ${category._count.children} sub-categor${category._count.children === 1 ? 'y' : 'ies'}` : ''}
                        </p>
                      </div>
                      <Badge variant={category.isActive ? 'success' : 'muted'}>{category.isActive ? 'Active' : 'Hidden'}</Badge>
                    </div>
                    {canManage ? (
                      <div className="flex flex-wrap gap-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={pending}
                          onClick={() => {
                            setRenaming({ kind: 'category', id: category.id, name: category.name });
                            setRenameDraft(category.name);
                          }}
                        >
                          <Pencil className="size-3.5" /> Rename
                        </Button>
                        <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(async () => {
                          const result = await toggleCategoryAction({ id: category.id, isActive: !category.isActive });
                          if (result.ok) toast.success(category.isActive ? `“${category.name}” hidden.` : `“${category.name}” restored.`);
                          else toast.error(result.error);
                        })}>
                          {category.isActive ? 'Hide' : 'Restore'}
                        </Button>
                        <Select
                          value={category.parentId ?? 'none'}
                          onValueChange={(value) => run(async () => {
                            const result = await moveCategoryAction({ id: category.id, parentId: value === 'none' ? null : value });
                            if (result.ok) toast.success('Category moved.');
                            else toast.error(messageOf(result));
                          })}
                        >
                          <SelectTrigger className="h-8 w-auto min-w-28 gap-1 border-dashed text-xs" aria-label={`Move ${category.name}`}>
                            <ArrowUpDown className="size-3.5" />
                            <SelectValue placeholder="Move under" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="none">Top level</SelectItem>
                            {categories
                              .filter((candidate) => candidate.id !== category.id && !descendantIds(categories, category.id).has(candidate.id))
                              .map((candidate) => (
                                <SelectItem key={candidate.id} value={candidate.id}>
                                  {candidate.name}
                                </SelectItem>
                              ))}
                          </SelectContent>
                        </Select>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="text-destructive"
                          disabled={pending}
                          onClick={() => {
                            setDeleteConfirm('');
                            setDeleteTarget({ kind: 'category', id: category.id, name: category.name, blocked });
                          }}
                        >
                          <Trash2 className="size-3.5" /> Delete
                        </Button>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Brands</CardTitle>
            <CardDescription>Brand names are unique across the catalogue.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {canManage ? (
              <form onSubmit={addBrand} className="flex items-end gap-2">
                <div className="flex-1 space-y-1">
                  <Label htmlFor="brand-name" className="text-xs">
                    New brand
                  </Label>
                  <Input id="brand-name" value={brandName} onChange={(event) => setBrandName(event.target.value)} placeholder="e.g. Apex" maxLength={150} />
                </div>
                <Button type="submit" size="sm" loading={pending} disabled={!brandName.trim()}>
                  Add
                </Button>
              </form>
            ) : null}
            <ul className="divide-y">
              {visibleBrands.length === 0 ? <li className="py-4 text-center text-xs text-muted-foreground">No brands match.</li> : null}
              {visibleBrands.map((brand) => (
                <li key={brand.id} className="space-y-1.5 py-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className={`text-sm font-medium ${brand.isActive ? '' : 'text-muted-foreground line-through'}`}>{brand.name}</p>
                      <p className="text-xs text-muted-foreground">{brand._count.products} product(s)</p>
                    </div>
                    <Badge variant={brand.isActive ? 'success' : 'muted'}>{brand.isActive ? 'Active' : 'Hidden'}</Badge>
                  </div>
                  {canManage ? (
                    <div className="flex flex-wrap gap-1">
                      <Button size="sm" variant="ghost" disabled={pending} onClick={() => {
                        setRenaming({ kind: 'brand', id: brand.id, name: brand.name });
                        setRenameDraft(brand.name);
                      }}>
                        <Pencil className="size-3.5" /> Rename
                      </Button>
                      <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(async () => {
                        const result = await toggleBrandAction({ id: brand.id, isActive: !brand.isActive });
                        if (result.ok) toast.success(brand.isActive ? 'Brand hidden.' : 'Brand restored.');
                        else toast.error(result.error);
                      })}>
                        {brand.isActive ? 'Hide' : 'Restore'}
                      </Button>
                      <Button size="sm" variant="ghost" className="text-destructive" disabled={pending} onClick={() => {
                        setDeleteConfirm('');
                        setDeleteTarget({
                          kind: 'brand',
                          id: brand.id,
                          name: brand.name,
                          blocked: brand._count.products > 0 ? `${brand._count.products} product(s) still use it.` : null,
                        });
                      }}>
                        <Trash2 className="size-3.5" /> Delete
                      </Button>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>

        <Card className="md:col-span-2 xl:col-span-1">
          <CardHeader>
            <CardTitle className="text-base">Attributes</CardTitle>
            <CardDescription>Drive the variant matrix. Only image-capable attributes can supply variant photos.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {canManage ? (
              <form onSubmit={addAttribute} className="space-y-2 rounded-lg border bg-muted/20 p-2.5">
                <div className="space-y-1">
                  <Label htmlFor="attribute-name" className="text-xs">
                    New attribute
                  </Label>
                  <Input id="attribute-name" value={attributeName} onChange={(event) => setAttributeName(event.target.value)} placeholder="e.g. Material" maxLength={100} />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="attribute-values" className="text-xs">
                    Values (comma separated)
                  </Label>
                  <Input id="attribute-values" value={attributeValues} onChange={(event) => setAttributeValues(event.target.value)} placeholder="Leather, Canvas, Synthetic" />
                </div>
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="attribute-images" className="text-xs">
                    Values can carry photos
                  </Label>
                  <Switch id="attribute-images" checked={attributeImages} onCheckedChange={setAttributeImages} />
                </div>
                <Button type="submit" size="sm" className="w-full" loading={pending} disabled={!attributeName.trim()}>
                  <Tags className="size-3.5" /> Add attribute
                </Button>
              </form>
            ) : null}
            <div className="space-y-3">
              {visibleAttributes.length === 0 ? <p className="py-4 text-center text-xs text-muted-foreground">No attributes match.</p> : null}
              {visibleAttributes.map((attribute) => (
                <div key={attribute.id} className={`rounded-lg border p-2.5 ${attribute.isActive ? '' : 'opacity-70'}`}>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="text-sm font-medium">{attribute.name}</p>
                      <p className="text-xs text-muted-foreground">
                        Used by {attribute._count.productAttributes} product(s) · {attribute.isActive ? 'Active' : 'Hidden'}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      {attribute.supportsImages ? (
                        <Badge variant="outline">
                          <ImageIcon className="size-3" /> Photos
                        </Badge>
                      ) : (
                        <Badge variant="muted">No photos</Badge>
                      )}
                    </div>
                  </div>
                  {canManage ? (
                    <div className="mt-1.5 flex flex-wrap items-center gap-1">
                      <Button size="sm" variant="ghost" disabled={pending} onClick={() => {
                        setRenaming({ kind: 'attribute', id: attribute.id, name: attribute.name });
                        setRenameDraft(attribute.name);
                      }}>
                        <Pencil className="size-3.5" /> Rename
                      </Button>
                      <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(async () => {
                        const result = await toggleAttributeAction({ id: attribute.id, isActive: !attribute.isActive });
                        if (result.ok) toast.success(attribute.isActive ? 'Attribute hidden.' : 'Attribute restored.');
                        else toast.error(result.error);
                      })}>
                        {attribute.isActive ? 'Hide' : 'Restore'}
                      </Button>
                      <div className="flex items-center gap-1.5">
                        <Switch
                          id={`images-${attribute.id}`}
                          checked={attribute.supportsImages}
                          disabled={pending}
                          onCheckedChange={(checked) =>
                            run(async () => {
                              const result = await setAttributeImageSupportAction({ id: attribute.id, supportsImages: checked });
                              if (result.ok) toast.success(checked ? 'This attribute can now supply variant photos.' : 'Variant images will no longer use this attribute.');
                              else toast.error(result.error);
                            })
                          }
                        />
                        <Label htmlFor={`images-${attribute.id}`} className="text-xs">
                          Can supply photos
                        </Label>
                      </div>
                      <Button size="sm" variant="ghost" className="text-destructive" disabled={pending} onClick={() => {
                        setDeleteConfirm('');
                        setDeleteTarget({
                          kind: 'attribute',
                          id: attribute.id,
                          name: attribute.name,
                          blocked: attribute._count.productAttributes > 0 ? `${attribute._count.productAttributes} product(s) vary by it.` : null,
                        });
                      }}>
                        <Trash2 className="size-3.5" /> Delete
                      </Button>
                    </div>
                  ) : null}
                  <div className="mt-2 flex flex-wrap gap-1">
                    {attribute.values.map((value) => {
                      const used = value._count.variants + value._count.productAttributeValues;
                      return (
                        <span
                          key={value.id}
                          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs ${value.isActive ? 'bg-card' : 'bg-muted text-muted-foreground line-through'}`}
                        >
                          <button
                            type="button"
                            disabled={!canManage || pending}
                            title={`${used} reference(s). Click to ${value.isActive ? 'hide' : 'restore'}.`}
                            onClick={() =>
                              run(async () => {
                                const result = value.isActive
                                  ? await toggleAttributeValueAction({ id: value.id, isActive: false })
                                  : await restoreAttributeValueAction({ id: value.id });
                                if (result.ok) {
                                  toast.success(value.isActive ? `“${value.value}” hidden. Variants keep their history.` : `“${value.value}” restored.`);
                                } else {
                                  toast.error(result.error);
                                }
                              })
                            }
                            className="disabled:cursor-default"
                          >
                            {value.value}
                          </button>
                          {used > 0 ? <span className="text-muted-foreground">·{used}</span> : null}
                          {canManage && used === 0 ? (
                            <button
                              type="button"
                              aria-label={`Delete value ${value.value}`}
                              disabled={pending}
                              onClick={() => {
                                setDeleteConfirm('');
                                setDeleteTarget({ kind: 'value', id: value.id, name: value.value, blocked: null });
                              }}
                              className="text-muted-foreground hover:text-destructive"
                            >
                              <Trash2 className="size-3" />
                            </button>
                          ) : null}
                        </span>
                      );
                    })}
                  </div>
                  {canManage ? (
                    <div className="mt-2 flex gap-1.5">
                      <Input
                        value={valueDrafts[attribute.id] ?? ''}
                        onChange={(event) => setValueDrafts((current) => ({ ...current, [attribute.id]: event.target.value }))}
                        placeholder="Add a value"
                        className="h-9 text-sm"
                        maxLength={100}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') {
                            event.preventDefault();
                            addValue(attribute.id);
                          }
                        }}
                      />
                      <Button size="sm" variant="outline" disabled={pending || !(valueDrafts[attribute.id] ?? '').trim()} onClick={() => addValue(attribute.id)}>
                        <Plus className="size-3.5" /> Add
                      </Button>
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>

      <ResponsiveDialog
        open={renaming !== null}
        onOpenChange={(open) => {
          if (!open) setRenaming(null);
        }}
        title="Rename"
        description="The name is what new products will show. Existing products follow automatically."
        mobileDefaultHeight={0.55}
        footer={
          <>
            <Button variant="outline" onClick={() => setRenaming(null)}>
              Cancel
            </Button>
            <Button onClick={submitRename} loading={pending} disabled={!renameDraft.trim()}>
              Save name
            </Button>
          </>
        }
      >
        <div className="space-y-1.5">
          <Label htmlFor="rename-input" className="text-xs">
            New name
          </Label>
          <Input id="rename-input" value={renameDraft} onChange={(event) => setRenameDraft(event.target.value)} maxLength={150} autoFocus={!isMobile} />
        </div>
      </ResponsiveDialog>

      <ResponsiveDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={`Delete ${deleteTarget?.name ?? ''} permanently`}
        description="This cannot be undone. Anything still referenced is refused by the server — hiding is always the safer choice."
        mobileDefaultHeight={0.6}
        footer={
          <>
            <Button variant="outline" onClick={() => setDeleteTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={submitDelete}
              loading={pending}
              disabled={Boolean(deleteTarget?.blocked) || deleteConfirm.trim() !== (deleteTarget?.name ?? '')}
            >
              Delete permanently
            </Button>
          </>
        }
      >
        <div className="space-y-2">
          {deleteTarget?.blocked ? (
            <p className="rounded-md border border-destructive/30 bg-destructive/5 p-2 text-xs text-destructive">
              Cannot delete: {deleteTarget.blocked} Use Hide instead.
            </p>
          ) : null}
          <p className="text-xs text-muted-foreground">
            Type <span className="font-mono text-foreground">{deleteTarget?.name}</span> to confirm.
          </p>
          <Input value={deleteConfirm} onChange={(event) => setDeleteConfirm(event.target.value)} aria-label="Type the name to confirm" maxLength={150} />
        </div>
      </ResponsiveDialog>
    </div>
  );
}
