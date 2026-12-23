'use client';

import * as React from 'react';
import { toast } from 'sonner';
import { ImageIcon, MoreHorizontal, Pencil, Plus, Tags, Trash2 } from 'lucide-react';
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
import { Switch } from '@/components/ui/switch';
import {
  addAttributeValueAction,
  createAttributeAction,
  restoreAttributeValueAction,
  setAttributeImageSupportAction,
  toggleAttributeAction,
  toggleAttributeValueAction,
} from '@/features/settings/server/actions';
import { matchesSearch, messageOf, type CatalogueAttribute, type CatalogueAttributeValue, type CatalogueDeleteRequest } from './catalogue-model';

/**
 * The Attributes tab.
 *
 * Values render as a list, not chips, and every value-level action — Edit,
 * Hide/Restore, Delete — lives inside that value's own three-dot menu. A value
 * may be deleted only when no product variant is built from it; the
 * automatically propagated product option links never block a delete and are
 * removed together with the value (the delete command re-checks both inside
 * its transaction, so this page's counts are advisory only).
 */
export function AttributePanel({
  attributes,
  search,
  canManage,
  pending,
  run,
  onRename,
  onDelete,
}: {
  attributes: CatalogueAttribute[];
  search: string;
  canManage: boolean;
  pending: boolean;
  run: (task: () => Promise<void>) => void;
  onRename: (target: { kind: 'attribute' | 'value'; id: string; name: string }) => void;
  onDelete: (target: CatalogueDeleteRequest) => void;
}) {
  const [name, setName] = React.useState('');
  const [values, setValues] = React.useState('');
  const [images, setImages] = React.useState(true);
  const [valueDrafts, setValueDrafts] = React.useState<Record<string, string>>({});

  const visible = attributes.filter((attribute) => matchesSearch(search, attribute.name));

  const addAttribute = (event: React.FormEvent) => {
    event.preventDefault();
    run(async () => {
      const result = await createAttributeAction({ name, values: values.split(',').map((value) => value.trim()).filter(Boolean) });
      if (!result.ok) {
        toast.error(messageOf(result));
        return;
      }
      const created = await setAttributeImageSupportAction({ id: result.data.id, supportsImages: images });
      if (!created.ok) toast.error(messageOf(created));
      toast.success(`Attribute “${result.data.name}” added.`);
      setName('');
      setValues('');
      setImages(true);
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

  const deleteRequestForValue = (value: CatalogueAttributeValue): CatalogueDeleteRequest => ({
    kind: 'value',
    id: value.id,
    name: value.value,
    // Only real variant references block; propagated option links never do.
    blocked: value._count.variants > 0 ? `${value._count.variants} product variant(s) are built from it.` : null,
    note:
      value._count.variants === 0 && value._count.productAttributeValues > 0
        ? `${value._count.productAttributeValues} automatically propagated product option link(s) will be removed together with the value.`
        : null,
  });

  return (
    <Card>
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
              <Input id="attribute-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. Material" maxLength={100} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="attribute-values" className="text-xs">
                Values (comma separated)
              </Label>
              <Input id="attribute-values" value={values} onChange={(event) => setValues(event.target.value)} placeholder="Leather, Canvas, Synthetic" />
            </div>
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="attribute-images" className="text-xs">
                Values can carry photos
              </Label>
              <Switch id="attribute-images" checked={images} onCheckedChange={setImages} />
            </div>
            <Button type="submit" size="sm" className="w-full sm:w-auto" loading={pending} disabled={!name.trim()}>
              <Tags className="size-3.5" /> Add attribute
            </Button>
          </form>
        ) : null}

        <div className="space-y-3">
          {visible.length === 0 ? <p className="py-4 text-center text-xs text-muted-foreground">No attributes match.</p> : null}
          {visible.map((attribute) => (
            <div key={attribute.id} className={`rounded-lg border p-2.5 ${attribute.isActive ? '' : 'opacity-70'}`}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-medium">{attribute.name}</p>
                  <p className="text-xs text-muted-foreground">
                    Used by {attribute._count.productAttributes} product(s) · {attribute.isActive ? 'Active' : 'Hidden'}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {attribute.supportsImages ? (
                    <Badge variant="outline">
                      <ImageIcon className="size-3" /> Photos
                    </Badge>
                  ) : (
                    <Badge variant="muted">No photos</Badge>
                  )}
                  {canManage ? (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button type="button" size="icon" variant="ghost" className="size-8 shrink-0" aria-label={`Actions for ${attribute.name}`} disabled={pending}>
                          <MoreHorizontal className="size-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => onRename({ kind: 'attribute', id: attribute.id, name: attribute.name })}>
                          <Pencil className="size-3.5" /> Rename
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() =>
                            run(async () => {
                              const result = await toggleAttributeAction({ id: attribute.id, isActive: !attribute.isActive });
                              if (result.ok) toast.success(attribute.isActive ? 'Attribute hidden.' : 'Attribute restored.');
                              else toast.error(result.error);
                            })
                          }
                        >
                          {attribute.isActive ? 'Hide' : 'Restore'}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() =>
                            run(async () => {
                              const result = await setAttributeImageSupportAction({ id: attribute.id, supportsImages: !attribute.supportsImages });
                              if (result.ok) toast.success(attribute.supportsImages ? 'Variant images will no longer use this attribute.' : 'This attribute can now supply variant photos.');
                              else toast.error(result.error);
                            })
                          }
                        >
                          {attribute.supportsImages ? 'Disable photos' : 'Enable photos'}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          variant="destructive"
                          onSelect={() =>
                            onDelete({
                              kind: 'attribute',
                              id: attribute.id,
                              name: attribute.name,
                              blocked: attribute._count.productAttributes > 0 ? `${attribute._count.productAttributes} product(s) vary by it.` : null,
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
              </div>

              <ul className="mt-2 divide-y rounded-md border" aria-label={`${attribute.name} values`}>
                {attribute.values.length === 0 ? <li className="px-2.5 py-2 text-xs text-muted-foreground">No values yet.</li> : null}
                {attribute.values.map((value) => (
                  <li key={value.id} className="flex items-center justify-between gap-2 px-2.5 py-1.5" data-attribute-value={value.value}>
                    <div className="min-w-0">
                      <p className={`break-words text-sm ${value.isActive ? '' : 'text-muted-foreground line-through'}`}>{value.value}</p>
                      <p className="text-xs text-muted-foreground">
                        {value._count.variants > 0
                          ? `${value._count.variants} variant(s)`
                          : value._count.productAttributeValues > 0
                            ? `Offered on ${value._count.productAttributeValues} product(s) — no variants built from it`
                            : 'Unused'}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Badge variant={value.isActive ? 'success' : 'muted'} className="text-[10px]">
                        {value.isActive ? 'Active' : 'Hidden'}
                      </Badge>
                      {canManage ? (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button type="button" size="icon" variant="ghost" className="size-8 shrink-0" aria-label={`Actions for value ${value.value}`} disabled={pending}>
                              <MoreHorizontal className="size-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem onSelect={() => onRename({ kind: 'value', id: value.id, name: value.value })}>
                              <Pencil className="size-3.5" /> Edit
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onSelect={() =>
                                run(async () => {
                                  const result = value.isActive
                                    ? await toggleAttributeValueAction({ id: value.id, isActive: false })
                                    : await restoreAttributeValueAction({ id: value.id });
                                  if (result.ok) toast.success(value.isActive ? `“${value.value}” hidden. Variants keep their history.` : `“${value.value}” restored.`);
                                  else toast.error(result.error);
                                })
                              }
                            >
                              {value.isActive ? 'Hide' : 'Restore'}
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem variant="destructive" onSelect={() => onDelete(deleteRequestForValue(value))}>
                              <Trash2 className="size-3.5" /> Delete
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>

              {canManage ? (
                <div className="mt-2 flex gap-1.5">
                  <Input
                    value={valueDrafts[attribute.id] ?? ''}
                    onChange={(event) => setValueDrafts((current) => ({ ...current, [attribute.id]: event.target.value }))}
                    placeholder="Add a value"
                    aria-label={`Add a value to ${attribute.name}`}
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
  );
}
