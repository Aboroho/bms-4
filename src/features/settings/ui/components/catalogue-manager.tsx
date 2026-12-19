'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Plus, Tags } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  addAttributeValueAction,
  createAttributeAction,
  createBrandAction,
  createCategoryAction,
  toggleAttributeAction,
  toggleAttributeValueAction,
  toggleBrandAction,
  toggleCategoryAction,
} from '@/features/settings/server/actions';

type Category = { id: string; name: string; isActive: boolean; parentId: string | null; _count: { products: number; children: number } };
type Brand = { id: string; name: string; isActive: boolean; _count: { products: number } };
type Attribute = { id: string; name: string; isActive: boolean; values: Array<{ id: string; value: string; isActive: boolean }> };

/**
 * Manages the vocabulary products are built from: categories, brands and
 * attributes. Records are deactivated, never deleted, so existing products and
 * historic orders keep their labels. Usage counts are shown before toggling so a
 * deactivation is never a surprise.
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
  const [pending, startTransition] = React.useTransition();
  const [categoryName, setCategoryName] = React.useState('');
  const [categoryParent, setCategoryParent] = React.useState('');
  const [brandName, setBrandName] = React.useState('');
  const [attributeName, setAttributeName] = React.useState('');
  const [attributeValues, setAttributeValues] = React.useState('');
  const [valueDrafts, setValueDrafts] = React.useState<Record<string, string>>({});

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
        toast.success(`Category "${result.data.name}" added.`);
        setCategoryName('');
        setCategoryParent('');
      } else {
        toast.error(result.fieldErrors ? Object.values(result.fieldErrors).flat()[0] ?? result.error : result.error);
      }
    });
  };

  const addBrand = (event: React.FormEvent) => {
    event.preventDefault();
    run(async () => {
      const result = await createBrandAction({ name: brandName });
      if (result.ok) {
        toast.success(`Brand "${result.data.name}" added.`);
        setBrandName('');
      } else {
        toast.error(result.fieldErrors ? Object.values(result.fieldErrors).flat()[0] ?? result.error : result.error);
      }
    });
  };

  const addAttribute = (event: React.FormEvent) => {
    event.preventDefault();
    run(async () => {
      const result = await createAttributeAction({ name: attributeName, values: attributeValues.split(',').map((value) => value.trim()) });
      if (result.ok) {
        toast.success(`Attribute "${result.data.name}" added.`);
        setAttributeName('');
        setAttributeValues('');
      } else {
        toast.error(result.fieldErrors ? Object.values(result.fieldErrors).flat()[0] ?? result.error : result.error);
      }
    });
  };

  const addValue = (attributeId: string) => {
    const value = (valueDrafts[attributeId] ?? '').trim();
    if (!value) return;
    run(async () => {
      const result = await addAttributeValueAction({ attributeId, value });
      if (result.ok) {
        toast.success(`Value "${result.data.value}" added.`);
        setValueDrafts((current) => ({ ...current, [attributeId]: '' }));
      } else {
        toast.error(result.fieldErrors ? Object.values(result.fieldErrors).flat()[0] ?? result.error : result.error);
      }
    });
  };

  const toggleCategory = (category: Category) => {
    run(async () => {
      const result = await toggleCategoryAction({ id: category.id, isActive: !category.isActive });
      if (result.ok) toast.success(category.isActive ? `"${category.name}" hidden from pickers.` : `"${category.name}" is active again.`);
      else toast.error(result.error);
    });
  };

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Categories</CardTitle>
          <CardDescription>Deactivating hides a category from new products; existing ones keep it.</CardDescription>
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
                <SelectTrigger className="h-8 text-xs">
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
            {categories.length === 0 ? <li className="py-4 text-center text-xs text-muted-foreground">No categories yet.</li> : null}
            {categories.map((category) => (
              <li key={category.id} className="flex items-center justify-between gap-2 py-2">
                <div className="min-w-0">
                  <p className={`break-words text-sm ${category.isActive ? '' : 'text-muted-foreground line-through'}`}>{category.name}</p>
                  <p className="text-[11px] text-muted-foreground">
                    {category._count.products} product(s)
                    {category._count.children > 0 ? ` · ${category._count.children} sub-categor${category._count.children === 1 ? 'y' : 'ies'}` : ''}
                  </p>
                </div>
                {canManage ? (
                  <Button size="sm" variant="ghost" onClick={() => toggleCategory(category)} disabled={pending}>
                    {category.isActive ? 'Hide' : 'Restore'}
                  </Button>
                ) : (
                  <Badge variant={category.isActive ? 'success' : 'muted'}>{category.isActive ? 'Active' : 'Hidden'}</Badge>
                )}
              </li>
            ))}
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
            {brands.length === 0 ? <li className="py-4 text-center text-xs text-muted-foreground">No brands yet.</li> : null}
            {brands.map((brand) => (
              <li key={brand.id} className="flex items-center justify-between gap-2 py-2">
                <div>
                  <p className={`text-sm ${brand.isActive ? '' : 'text-muted-foreground line-through'}`}>{brand.name}</p>
                  <p className="text-[11px] text-muted-foreground">{brand._count.products} product(s)</p>
                </div>
                {canManage ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={pending}
                    onClick={() =>
                      run(async () => {
                        const result = await toggleBrandAction({ id: brand.id, isActive: !brand.isActive });
                        if (result.ok) toast.success(brand.isActive ? 'Brand hidden.' : 'Brand restored.');
                        else toast.error(result.error);
                      })
                    }
                  >
                    {brand.isActive ? 'Hide' : 'Restore'}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Attributes</CardTitle>
          <CardDescription>Drive the variant matrix — colour, size, material.</CardDescription>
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
              <Button type="submit" size="sm" className="w-full" loading={pending} disabled={!attributeName.trim()}>
                <Tags className="size-3.5" /> Add attribute
              </Button>
            </form>
          ) : null}
          <div className="space-y-3">
            {attributes.length === 0 ? <p className="py-4 text-center text-xs text-muted-foreground">No attributes yet.</p> : null}
            {attributes.map((attribute) => (
              <div key={attribute.id} className={`rounded-lg border p-2.5 ${attribute.isActive ? '' : 'opacity-60'}`}>
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-medium">{attribute.name}</p>
                  {canManage ? (
                    <div className="flex gap-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={pending}
                        onClick={() =>
                          run(async () => {
                            const result = await toggleAttributeAction({ id: attribute.id, isActive: !attribute.isActive });
                            if (result.ok) toast.success(attribute.isActive ? 'Attribute hidden.' : 'Attribute restored.');
                            else toast.error(result.error);
                          })
                        }
                      >
                        {attribute.isActive ? 'Hide' : 'Restore'}
                      </Button>
                    </div>
                  ) : null}
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {attribute.values.map((value) => (
                    <button
                      key={value.id}
                      type="button"
                      disabled={!canManage || pending}
                      onClick={() =>
                        run(async () => {
                          const result = await toggleAttributeValueAction({ id: value.id, isActive: !value.isActive });
                          if (result.ok) toast.success(value.isActive ? `"${value.value}" hidden.` : `"${value.value}" restored.`);
                          else toast.error(result.error);
                        })
                      }
                      className={`rounded-full border px-2 py-0.5 text-[11px] transition-colors ${value.isActive ? 'bg-card hover:bg-accent' : 'bg-muted text-muted-foreground line-through'} disabled:cursor-default`}
                    >
                      {value.value}
                    </button>
                  ))}
                </div>
                {canManage ? (
                  <div className="mt-2 flex gap-1.5">
                    <Input
                      value={valueDrafts[attribute.id] ?? ''}
                      onChange={(event) => setValueDrafts((current) => ({ ...current, [attribute.id]: event.target.value }))}
                      placeholder="Add a value"
                      className="h-8 text-xs"
                      maxLength={100}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          addValue(attribute.id);
                        }
                      }}
                    />
                    <Button size="sm" variant="outline" disabled={pending || !(valueDrafts[attribute.id] ?? '').trim()} onClick={() => addValue(attribute.id)}>
                      <Plus className="size-3.5" />
                    </Button>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
