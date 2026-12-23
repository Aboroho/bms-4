'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { deleteEcommercePageAction, setEcommercePagePublishedAction, upsertEcommercePageAction } from '@/features/ecommerce/server/cms-actions';
import { actionError, SectionCard } from '@/features/ecommerce/ui/components/admin-shared';

export type AdminPageRow = {
  id: string;
  slug: string;
  title: string;
  content: string;
  seoTitle: string | null;
  seoDescription: string | null;
  isPublished: boolean;
  publishedAt: string | null;
  updatedAt: string;
};

/** Static CMS pages: create, edit, publish/unpublish and delete (§8). */
export function CmsPagesManager({ siteId, pages, canManage }: { siteId: string; pages: AdminPageRow[]; canManage: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [slug, setSlug] = React.useState('');
  const [title, setTitle] = React.useState('');
  const [content, setContent] = React.useState('');
  const [seoTitle, setSeoTitle] = React.useState('');
  const [seoDescription, setSeoDescription] = React.useState('');
  const [isPublished, setIsPublished] = React.useState(false);

  const resetForm = () => { setEditingId(null); setSlug(''); setTitle(''); setContent(''); setSeoTitle(''); setSeoDescription(''); setIsPublished(false); };
  const edit = (page: AdminPageRow) => {
    setEditingId(page.id); setSlug(page.slug); setTitle(page.title); setContent(page.content);
    setSeoTitle(page.seoTitle ?? ''); setSeoDescription(page.seoDescription ?? ''); setIsPublished(page.isPublished);
  };

  const save = (event: React.FormEvent) => {
    event.preventDefault();
    startTransition(async () => {
      const result = await upsertEcommercePageAction({
        siteId,
        ...(editingId ? { pageId: editingId } : {}),
        slug, title, content,
        seoTitle: seoTitle.trim() || null,
        seoDescription: seoDescription.trim() || null,
        isPublished,
      });
      if (!result.ok) { toast.error(actionError(result)); return; }
      toast.success(editingId ? 'Page updated.' : 'Page created.');
      resetForm();
      router.refresh();
    });
  };

  const togglePublish = (page: AdminPageRow) => startTransition(async () => {
    const result = await setEcommercePagePublishedAction({ siteId, pageId: page.id, isPublished: !page.isPublished });
    if (!result.ok) { toast.error(actionError(result)); return; }
    toast.success(page.isPublished ? 'Page unpublished.' : 'Page published.');
    router.refresh();
  });

  const remove = (page: AdminPageRow) => {
    if (!window.confirm(`Delete the page “${page.title}”? This cannot be undone.`)) return;
    startTransition(async () => {
      const result = await deleteEcommercePageAction({ siteId, pageId: page.id });
      if (!result.ok) { toast.error(actionError(result)); return; }
      toast.success('Page deleted.');
      if (editingId === page.id) resetForm();
      router.refresh();
    });
  };

  return <div className="space-y-4">
    <SectionCard title="Static pages" description="About, Privacy Policy, Terms and similar storefront pages. Content is sanitized server-side; only published pages are ever returned by the public API.">
      {pages.length ? <div className="space-y-2">
        {pages.map((page) => <div key={page.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2"><strong className="truncate">{page.title}</strong><Badge variant={page.isPublished ? 'default' : 'secondary'}>{page.isPublished ? 'Published' : 'Draft'}</Badge></div>
            <p className="mt-1 text-xs text-muted-foreground">/{page.slug} · updated {new Date(page.updatedAt).toLocaleString()}</p>
          </div>
          {canManage ? <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" onClick={() => edit(page)} disabled={pending}>Edit</Button>
            <Button type="button" size="sm" variant="outline" onClick={() => togglePublish(page)} disabled={pending}>{page.isPublished ? 'Unpublish' : 'Publish'}</Button>
            <Button type="button" size="sm" variant="outline" className="text-destructive" onClick={() => remove(page)} disabled={pending}>Delete</Button>
          </div> : null}
        </div>)}
      </div> : <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">No pages yet. Create your first static page below.</p>}
    </SectionCard>
    {canManage ? <SectionCard title={editingId ? 'Edit page' : 'Create page'} description="Slugs are unique per site. HTML content is sanitized on save — scripts and unsafe markup are removed.">
      <form onSubmit={save} className="grid gap-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1"><Label htmlFor="cms-page-title">Title</Label><Input id="cms-page-title" value={title} onChange={(event) => setTitle(event.target.value)} required minLength={2} maxLength={200} /></div>
          <div className="space-y-1"><Label htmlFor="cms-page-slug">Slug</Label><Input id="cms-page-slug" value={slug} onChange={(event) => setSlug(event.target.value)} required maxLength={160} placeholder="about-us" /><p className="text-xs text-muted-foreground">Lowercase letters, numbers and hyphens. Must be unique on this site.</p></div>
        </div>
        <div className="space-y-1"><Label htmlFor="cms-page-content">Content (sanitized HTML)</Label><Textarea id="cms-page-content" value={content} onChange={(event) => setContent(event.target.value)} required rows={8} maxLength={200000} /></div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1"><Label htmlFor="cms-page-seo-title">SEO title (optional)</Label><Input id="cms-page-seo-title" value={seoTitle} onChange={(event) => setSeoTitle(event.target.value)} maxLength={200} /></div>
          <div className="space-y-1"><Label htmlFor="cms-page-seo-description">SEO description (optional)</Label><Input id="cms-page-seo-description" value={seoDescription} onChange={(event) => setSeoDescription(event.target.value)} maxLength={500} /></div>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={isPublished} onChange={(event) => setIsPublished(event.target.checked)} />Published (visible on the storefront API)</label>
        <div className="flex gap-2">
          <Button type="submit" disabled={pending}>{pending ? 'Saving…' : editingId ? 'Save page' : 'Create page'}</Button>
          {editingId ? <Button type="button" variant="outline" onClick={resetForm} disabled={pending}>Cancel edit</Button> : null}
        </div>
      </form>
    </SectionCard> : null}
  </div>;
}
