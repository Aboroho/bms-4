'use client';

import * as React from 'react';
import { DEFAULT_MAX_UPLOAD_BYTES, uploadSizeErrorMessage } from '@/lib/storage/upload-limit';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { deleteEcommerceBannerAction, setEcommerceBannerActiveAction, upsertEcommerceBannerAction } from '@/features/ecommerce/server/cms-actions';
import { actionError, SectionCard } from '@/features/ecommerce/ui/components/admin-shared';

export type AdminBannerRow = {
  id: string;
  title: string | null;
  description: string | null;
  imageUrl: string;
  mobileImageUrl: string | null;
  altText: string;
  ctaText: string | null;
  ctaUrl: string | null;
  placement: string;
  sortOrder: number;
  isActive: boolean;
  startsAt: string | null;
  endsAt: string | null;
};

/** Storefront banners with scheduling and validated CTA URLs (§9). */
export function CmsBannersManager({ siteId, banners, canManage }: { siteId: string; banners: AdminBannerRow[]; canManage: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [title, setTitle] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [imageUrl, setImageUrl] = React.useState('');
  const [mobileImageUrl, setMobileImageUrl] = React.useState('');
  const [altText, setAltText] = React.useState('');
  const [ctaText, setCtaText] = React.useState('');
  const [ctaUrl, setCtaUrl] = React.useState('');
  const [placement, setPlacement] = React.useState('hero');
  const [sortOrder, setSortOrder] = React.useState('0');
  const [isActive, setIsActive] = React.useState(true);
  const [startsAt, setStartsAt] = React.useState('');
  const [endsAt, setEndsAt] = React.useState('');
  const [uploading, setUploading] = React.useState<'desktop' | 'mobile' | null>(null);

  const resetForm = () => {
    setEditingId(null); setTitle(''); setDescription(''); setImageUrl(''); setMobileImageUrl('');
    setAltText(''); setCtaText(''); setCtaUrl(''); setPlacement('hero'); setSortOrder('0');
    setIsActive(true); setStartsAt(''); setEndsAt('');
  };
  const edit = (banner: AdminBannerRow) => {
    setEditingId(banner.id); setTitle(banner.title ?? ''); setDescription(banner.description ?? '');
    setImageUrl(banner.imageUrl); setMobileImageUrl(banner.mobileImageUrl ?? ''); setAltText(banner.altText);
    setCtaText(banner.ctaText ?? ''); setCtaUrl(banner.ctaUrl ?? ''); setPlacement(banner.placement);
    setSortOrder(String(banner.sortOrder)); setIsActive(banner.isActive);
    setStartsAt(banner.startsAt ? banner.startsAt.slice(0, 16) : '');
    setEndsAt(banner.endsAt ? banner.endsAt.slice(0, 16) : '');
  };

  const upload = async (file: File, target: 'desktop' | 'mobile') => {
    setUploading(target);
    try {
      // Shared 5 MB default pre-check — the same limit every upload entry
      // point uses; the server enforces the configured value authoritatively.
      if (file.size > DEFAULT_MAX_UPLOAD_BYTES) { toast.error(uploadSizeErrorMessage(DEFAULT_MAX_UPLOAD_BYTES)); return; }
      const formData = new FormData();
      formData.append('file', file);
      const response = await fetch('/api/uploads', { method: 'POST', body: formData });
      const payload = await response.json().catch(() => null) as { url?: string; error?: string } | null;
      if (!response.ok || !payload?.url) { toast.error(payload?.error ?? 'The image could not be uploaded.'); return; }
      if (target === 'desktop') setImageUrl(payload.url); else setMobileImageUrl(payload.url);
      toast.success('Image uploaded.');
    } finally {
      setUploading(null);
    }
  };

  const save = (event: React.FormEvent) => {
    event.preventDefault();
    startTransition(async () => {
      const result = await upsertEcommerceBannerAction({
        siteId,
        ...(editingId ? { bannerId: editingId } : {}),
        title: title.trim() || null,
        description: description.trim() || null,
        imageUrl: imageUrl.trim(),
        mobileImageUrl: mobileImageUrl.trim() || null,
        altText: altText.trim(),
        ctaText: ctaText.trim() || null,
        ctaUrl: ctaUrl.trim() || null,
        placement: placement.trim() || 'hero',
        sortOrder: Number(sortOrder) || 0,
        isActive,
        startsAt: startsAt ? new Date(startsAt).toISOString() : null,
        endsAt: endsAt ? new Date(endsAt).toISOString() : null,
      });
      if (!result.ok) { toast.error(actionError(result)); return; }
      toast.success(editingId ? 'Banner updated.' : 'Banner created.');
      resetForm();
      router.refresh();
    });
  };

  const toggleActive = (banner: AdminBannerRow) => startTransition(async () => {
    const result = await setEcommerceBannerActiveAction({ siteId, bannerId: banner.id, isActive: !banner.isActive });
    if (!result.ok) { toast.error(actionError(result)); return; }
    toast.success(banner.isActive ? 'Banner deactivated.' : 'Banner activated.');
    router.refresh();
  });

  const remove = (banner: AdminBannerRow) => {
    if (!window.confirm('Delete this banner?')) return;
    startTransition(async () => {
      const result = await deleteEcommerceBannerAction({ siteId, bannerId: banner.id });
      if (!result.ok) { toast.error(actionError(result)); return; }
      toast.success('Banner deleted.');
      if (editingId === banner.id) resetForm();
      router.refresh();
    });
  };

  return <div className="space-y-4">
    <SectionCard title="Banners" description="Active banners inside their schedule window are returned by the public banners API, ordered by placement and sort order.">
      {banners.length ? <div className="space-y-2">
        {banners.map((banner) => <div key={banner.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
          <div className="flex min-w-0 items-center gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={banner.imageUrl} alt={banner.altText} className="h-12 w-20 rounded border object-cover" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2"><strong className="truncate">{banner.title ?? banner.altText}</strong><Badge variant={banner.isActive ? 'default' : 'secondary'}>{banner.isActive ? 'Active' : 'Inactive'}</Badge><Badge variant="outline">{banner.placement}</Badge></div>
              <p className="mt-1 text-xs text-muted-foreground">Order {banner.sortOrder}{banner.startsAt ? ` · from ${new Date(banner.startsAt).toLocaleString()}` : ''}{banner.endsAt ? ` · until ${new Date(banner.endsAt).toLocaleString()}` : ''}{banner.ctaUrl ? ` · CTA → ${banner.ctaUrl}` : ''}</p>
            </div>
          </div>
          {canManage ? <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" onClick={() => edit(banner)} disabled={pending}>Edit</Button>
            <Button type="button" size="sm" variant="outline" onClick={() => toggleActive(banner)} disabled={pending}>{banner.isActive ? 'Deactivate' : 'Activate'}</Button>
            <Button type="button" size="sm" variant="outline" className="text-destructive" onClick={() => remove(banner)} disabled={pending}>Delete</Button>
          </div> : null}
        </div>)}
      </div> : <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">No banners yet.</p>}
    </SectionCard>
    {canManage ? <SectionCard title={editingId ? 'Edit banner' : 'Create banner'} description="Upload desktop and optionally mobile artwork, set alt text, an optional call-to-action (http(s) or site-relative URL), placement, ordering and an optional schedule.">
      <form onSubmit={save} className="grid gap-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1"><Label htmlFor="cms-banner-title">Title (optional)</Label><Input id="cms-banner-title" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={200} /></div>
          <div className="space-y-1"><Label htmlFor="cms-banner-placement">Placement</Label><Input id="cms-banner-placement" value={placement} onChange={(event) => setPlacement(event.target.value)} maxLength={60} placeholder="hero" /><p className="text-xs text-muted-foreground">Free-form slot your storefront renders, e.g. hero, strip, sidebar.</p></div>
        </div>
        <div className="space-y-1"><Label htmlFor="cms-banner-description">Description (optional)</Label><Textarea id="cms-banner-description" value={description} onChange={(event) => setDescription(event.target.value)} maxLength={500} rows={2} /></div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="cms-banner-image">Desktop image URL</Label>
            <Input id="cms-banner-image" value={imageUrl} onChange={(event) => setImageUrl(event.target.value)} required maxLength={1000} placeholder="https://… or /api/uploads/…" />
            <input aria-label="Upload desktop banner image" type="file" accept="image/*" onChange={(event) => { const file = event.target.files?.[0]; if (file) void upload(file, 'desktop'); }} disabled={uploading !== null} className="mt-1 block w-full text-xs" />
            {uploading === 'desktop' ? <p className="text-xs text-muted-foreground">Uploading…</p> : null}
          </div>
          <div className="space-y-1">
            <Label htmlFor="cms-banner-mobile-image">Mobile image URL (optional)</Label>
            <Input id="cms-banner-mobile-image" value={mobileImageUrl} onChange={(event) => setMobileImageUrl(event.target.value)} maxLength={1000} placeholder="https://… or /api/uploads/…" />
            <input aria-label="Upload mobile banner image" type="file" accept="image/*" onChange={(event) => { const file = event.target.files?.[0]; if (file) void upload(file, 'mobile'); }} disabled={uploading !== null} className="mt-1 block w-full text-xs" />
            {uploading === 'mobile' ? <p className="text-xs text-muted-foreground">Uploading…</p> : null}
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="space-y-1 sm:col-span-3"><Label htmlFor="cms-banner-alt">Alt text (required)</Label><Input id="cms-banner-alt" value={altText} onChange={(event) => setAltText(event.target.value)} required minLength={2} maxLength={200} /></div>
          <div className="space-y-1"><Label htmlFor="cms-banner-cta-text">CTA text (optional)</Label><Input id="cms-banner-cta-text" value={ctaText} onChange={(event) => setCtaText(event.target.value)} maxLength={80} /></div>
          <div className="space-y-1 sm:col-span-2"><Label htmlFor="cms-banner-cta-url">CTA URL (optional)</Label><Input id="cms-banner-cta-url" value={ctaUrl} onChange={(event) => setCtaUrl(event.target.value)} maxLength={1000} placeholder="/offers or https://…" /><p className="text-xs text-muted-foreground">Must be http(s) or a site-relative path. javascript:/data: URLs are rejected.</p></div>
        </div>
        <div className="grid gap-3 sm:grid-cols-4">
          <div className="space-y-1"><Label htmlFor="cms-banner-sort">Sort order</Label><Input id="cms-banner-sort" type="number" min={0} max={10000} value={sortOrder} onChange={(event) => setSortOrder(event.target.value)} /></div>
          <div className="space-y-1"><Label htmlFor="cms-banner-start">Starts (optional)</Label><Input id="cms-banner-start" type="datetime-local" value={startsAt} onChange={(event) => setStartsAt(event.target.value)} /></div>
          <div className="space-y-1"><Label htmlFor="cms-banner-end">Ends (optional)</Label><Input id="cms-banner-end" type="datetime-local" value={endsAt} onChange={(event) => setEndsAt(event.target.value)} /></div>
          <label className="flex items-center gap-2 self-end pb-2 text-sm"><input type="checkbox" checked={isActive} onChange={(event) => setIsActive(event.target.checked)} />Active</label>
        </div>
        <div className="flex gap-2">
          <Button type="submit" disabled={pending || uploading !== null}>{pending ? 'Saving…' : editingId ? 'Save banner' : 'Create banner'}</Button>
          {editingId ? <Button type="button" variant="outline" onClick={resetForm} disabled={pending}>Cancel edit</Button> : null}
        </div>
      </form>
    </SectionCard> : null}
  </div>;
}
