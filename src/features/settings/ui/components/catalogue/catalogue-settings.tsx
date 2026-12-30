'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Search } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useTabQueryParam } from '@/lib/use-tab-query-param';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ResponsiveDialog, useIsMobile } from '@/components/shared/responsive-dialog';
import {
  createCategoryAction,
  deleteAttributeAction,
  deleteAttributeValueAction,
  deleteBrandAction,
  deleteCategoryAction,
  moveCategoryAction,
  renameAttributeAction,
  renameAttributeValueAction,
  renameBrandAction,
  renameCategoryAction,
} from '@/features/settings/server/actions';
import {
  CATALOGUE_TABS,
  eligibleParentChoices,
  messageOf,
  type CatalogueAttribute,
  type CatalogueBrand,
  type CatalogueCategory,
} from './catalogue-model';
import { CategoryPanel } from './category-panel';
import { BrandPanel } from './brand-panel';
import { AttributePanel } from './attribute-panel';

type RenameTarget = { kind: 'category' | 'brand' | 'attribute' | 'value'; id: string; name: string };
type DeleteTarget = { kind: 'category' | 'brand' | 'attribute' | 'value'; id: string; name: string; blocked: string | null; note: string | null };

/**
 * Catalogue settings, organised as three tabs: Categories, Brands, Attributes.
 *
 * Every row-level action — Rename, Hide/Restore, Delete, Move, Add child —
 * lives inside that row's three-dot menu; the rows themselves only show the
 * record and its status. Hiding is the normal path; permanent deletion is
 * offered only for unreferenced records, requires typing the name, and is
 * re-checked on the server inside the delete transaction. Usage counts shown
 * here are advisory; the server never trusts them.
 */
export function CatalogueSettings({
  categories,
  brands,
  attributes,
  canManage,
}: {
  categories: CatalogueCategory[];
  brands: CatalogueBrand[];
  attributes: CatalogueAttribute[];
  canManage: boolean;
}) {
  const router = useRouter();
  const isMobile = useIsMobile();
  const [pending, startTransition] = React.useTransition();
  // URL-persistent section selection (replaced, not pushed): all three panels'
  // data is client-side, so switching sections needs no server round trip.
  const { value: tab, setValue: setTabValue } = useTabQueryParam({
    values: CATALOGUE_TABS.map((entry) => entry.value),
    fallback: 'categories',
  });

  const [search, setSearch] = React.useState('');

  const [renaming, setRenaming] = React.useState<RenameTarget | null>(null);
  const [renameDraft, setRenameDraft] = React.useState('');
  const [deleteTarget, setDeleteTarget] = React.useState<DeleteTarget | null>(null);
  const [deleteConfirm, setDeleteConfirm] = React.useState('');
  const [moving, setMoving] = React.useState<CatalogueCategory | null>(null);
  const [moveParent, setMoveParent] = React.useState('none');
  const [addingChildOf, setAddingChildOf] = React.useState<CatalogueCategory | null>(null);
  const [childName, setChildName] = React.useState('');

  const run = (task: () => Promise<void>) => {
    startTransition(async () => {
      await task();
      router.refresh();
    });
  };

  const openRename = (target: RenameTarget) => {
    setRenaming(target);
    setRenameDraft(target.name);
  };

  const openDelete = (target: DeleteTarget) => {
    setDeleteConfirm('');
    setDeleteTarget(target);
  };

  const openMove = (category: CatalogueCategory) => {
    setMoveParent(category.parentId ?? 'none');
    setMoving(category);
  };

  const openAddChild = (parent: CatalogueCategory) => {
    setChildName('');
    setAddingChildOf(parent);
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
            : kind === 'attribute'
              ? await renameAttributeAction({ id, name })
              : await renameAttributeValueAction({ id, value: name });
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

  const submitMove = () => {
    if (!moving) return;
    run(async () => {
      const result = await moveCategoryAction({ id: moving.id, parentId: moveParent === 'none' ? null : moveParent });
      if (result.ok) {
        toast.success('Category moved.');
        setMoving(null);
      } else {
        toast.error(messageOf(result));
      }
    });
  };

  const submitAddChild = () => {
    if (!addingChildOf) return;
    const name = childName.trim();
    run(async () => {
      const result = await createCategoryAction({ name, parentId: addingChildOf.id, isActive: true });
      if (result.ok) {
        toast.success(`Category “${result.data.name}” added under “${addingChildOf.name}”.`);
        setAddingChildOf(null);
        setChildName('');
      } else {
        toast.error(messageOf(result));
      }
    });
  };

  const moveChoices = moving ? eligibleParentChoices(categories, moving.id) : [];

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative w-full sm:max-w-sm">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={`Search ${tab === 'categories' ? 'categories' : tab === 'brands' ? 'brands' : 'attributes'}`}
            aria-label="Search catalogue settings"
            className="pl-8"
          />
        </div>
        <p className="text-xs text-muted-foreground">
          {categories.length} categories · {brands.length} brands · {attributes.length} attributes
        </p>
      </div>

      <Tabs value={tab} onValueChange={(value) => setTabValue(value)}>
        <TabsList aria-label="Catalogue sections" className="flex w-full flex-wrap justify-start gap-1 sm:w-auto">
          {CATALOGUE_TABS.map((entry) => (
            <TabsTrigger key={entry.value} value={entry.value}>
              {entry.label}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="categories" className="mt-4">
          <CategoryPanel
            categories={categories}
            search={search}
            canManage={canManage}
            pending={pending}
            run={run}
            onRename={openRename}
            onDelete={openDelete}
            onMove={openMove}
            onAddChild={openAddChild}
          />
        </TabsContent>
        <TabsContent value="brands" className="mt-4">
          <BrandPanel
            brands={brands}
            search={search}
            canManage={canManage}
            pending={pending}
            run={run}
            onRename={openRename}
            onDelete={openDelete}
          />
        </TabsContent>
        <TabsContent value="attributes" className="mt-4">
          <AttributePanel
            attributes={attributes}
            search={search}
            canManage={canManage}
            pending={pending}
            run={run}
            onRename={openRename}
            onDelete={openDelete}
          />
        </TabsContent>
      </Tabs>

      <ResponsiveDialog
        open={renaming !== null}
        onOpenChange={(open) => {
          if (!open) setRenaming(null);
        }}
        title={renaming?.kind === 'value' ? 'Rename value' : 'Rename'}
        description={renaming?.kind === 'value' ? 'The value label updates everywhere it is offered. Variant history is untouched.' : 'The name is what new products will show. Existing products follow automatically.'}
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
        open={moving !== null}
        onOpenChange={(open) => {
          if (!open) setMoving(null);
        }}
        title={moving ? `Move “${moving.name}”` : 'Move category'}
        description="Choose the new parent. A category can never become its own parent or move beneath one of its own sub-categories."
        mobileDefaultHeight={0.6}
        footer={
          <>
            <Button variant="outline" onClick={() => setMoving(null)}>
              Cancel
            </Button>
            <Button onClick={submitMove} loading={pending}>
              Move category
            </Button>
          </>
        }
      >
        <div className="space-y-1.5">
          <Label className="text-xs">New parent</Label>
          <Select value={moveParent} onValueChange={setMoveParent}>
            <SelectTrigger aria-label="New parent category">
              <SelectValue placeholder="Choose a parent" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">Top level (no parent)</SelectItem>
              {moveChoices.map((candidate) => (
                <SelectItem key={candidate.id} value={candidate.id}>
                  {candidate.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </ResponsiveDialog>

      <ResponsiveDialog
        open={addingChildOf !== null}
        onOpenChange={(open) => {
          if (!open) setAddingChildOf(null);
        }}
        title={addingChildOf ? `Add child of “${addingChildOf.name}”` : 'Add child category'}
        description="The new category is created directly beneath this one."
        mobileDefaultHeight={0.55}
        footer={
          <>
            <Button variant="outline" onClick={() => setAddingChildOf(null)}>
              Cancel
            </Button>
            <Button onClick={submitAddChild} loading={pending} disabled={!childName.trim()}>
              Add child category
            </Button>
          </>
        }
      >
        <div className="space-y-1.5">
          <Label htmlFor="child-name" className="text-xs">
            New category name
          </Label>
          <Input id="child-name" value={childName} onChange={(event) => setChildName(event.target.value)} maxLength={150} autoFocus={!isMobile} />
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
          {deleteTarget?.note ? <p className="text-xs text-muted-foreground">{deleteTarget.note}</p> : null}
          <p className="text-xs text-muted-foreground">
            Type <span className="font-mono text-foreground">{deleteTarget?.name}</span> to confirm.
          </p>
          <Input value={deleteConfirm} onChange={(event) => setDeleteConfirm(event.target.value)} aria-label="Type the name to confirm" maxLength={150} />
        </div>
      </ResponsiveDialog>
    </div>
  );
}
