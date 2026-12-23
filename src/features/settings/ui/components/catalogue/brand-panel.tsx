'use client';

import * as React from 'react';
import { toast } from 'sonner';
import { MoreHorizontal, Pencil, Plus, Trash2 } from 'lucide-react';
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
import { createBrandAction, toggleBrandAction } from '@/features/settings/server/actions';
import { matchesSearch, messageOf, type CatalogueBrand, type CatalogueDeleteRequest } from './catalogue-model';

/**
 * The Brands tab. Every row-level action — Rename, Hide/Restore, Delete —
 * lives inside that row's three-dot menu; the row itself only shows the name,
 * its product count and its status.
 */
export function BrandPanel({
  brands,
  search,
  canManage,
  pending,
  run,
  onRename,
  onDelete,
}: {
  brands: CatalogueBrand[];
  search: string;
  canManage: boolean;
  pending: boolean;
  run: (task: () => Promise<void>) => void;
  onRename: (target: { kind: 'brand'; id: string; name: string }) => void;
  onDelete: (target: CatalogueDeleteRequest) => void;
}) {
  const [name, setName] = React.useState('');
  const visible = brands.filter((brand) => matchesSearch(search, brand.name));

  const addBrand = (event: React.FormEvent) => {
    event.preventDefault();
    run(async () => {
      const result = await createBrandAction({ name });
      if (result.ok) {
        toast.success(`Brand “${result.data.name}” added.`);
        setName('');
      } else {
        toast.error(messageOf(result));
      }
    });
  };

  return (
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
              <Input id="brand-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. Apex" maxLength={150} />
            </div>
            <Button type="submit" size="sm" loading={pending} disabled={!name.trim()}>
              <Plus className="size-3.5" /> Add
            </Button>
          </form>
        ) : null}
        <ul className="divide-y">
          {visible.length === 0 ? <li className="py-4 text-center text-xs text-muted-foreground">No brands match.</li> : null}
          {visible.map((brand) => (
            <li key={brand.id} className="flex items-start justify-between gap-2 py-2">
              <div className="min-w-0">
                <p className={`break-words text-sm font-medium ${brand.isActive ? '' : 'text-muted-foreground line-through'}`}>{brand.name}</p>
                <p className="text-xs text-muted-foreground">{brand._count.products} product(s)</p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Badge variant={brand.isActive ? 'success' : 'muted'}>{brand.isActive ? 'Active' : 'Hidden'}</Badge>
                {canManage ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button type="button" size="icon" variant="ghost" className="size-8 shrink-0" aria-label={`Actions for ${brand.name}`} disabled={pending}>
                        <MoreHorizontal className="size-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onSelect={() => onRename({ kind: 'brand', id: brand.id, name: brand.name })}>
                        <Pencil className="size-3.5" /> Rename
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={() =>
                          run(async () => {
                            const result = await toggleBrandAction({ id: brand.id, isActive: !brand.isActive });
                            if (result.ok) toast.success(brand.isActive ? 'Brand hidden.' : 'Brand restored.');
                            else toast.error(result.error);
                          })
                        }
                      >
                        {brand.isActive ? 'Hide' : 'Restore'}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        variant="destructive"
                        onSelect={() =>
                          onDelete({
                            kind: 'brand',
                            id: brand.id,
                            name: brand.name,
                            blocked: brand._count.products > 0 ? `${brand._count.products} product(s) still use it.` : null,
                            note: null,
                          })
                        }
                      >
                        <Trash2 className="size-3.5" /> Delete
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
