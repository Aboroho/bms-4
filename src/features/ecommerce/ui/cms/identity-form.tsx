'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { updateEcommerceSiteAction } from '@/features/ecommerce/server/actions';
import { actionError, SectionCard } from '@/features/ecommerce/ui/components/admin-shared';
import { ImagePicker } from '@/components/shared/image-picker';
import type { SiteDetail } from '@/features/ecommerce/ui/components/admin-shared';

/** Site identity, SEO and customer-facing pre-order message (CMS → General, §2/§3). */
export function CmsIdentityForm({ site, canManage }: { site: SiteDetail; canManage: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [logoUrl, setLogoUrl] = React.useState(site.logoUrl ?? '');
  const [contactEmail, setContactEmail] = React.useState(site.contactEmail ?? '');
  const [contactPhone, setContactPhone] = React.useState(site.contactPhone ?? '');
  const [seoTitle, setSeoTitle] = React.useState(site.seoTitle ?? '');
  const [seoDescription, setSeoDescription] = React.useState(site.seoDescription ?? '');
  const [preorderMessage, setPreorderMessage] = React.useState(site.configuration?.preorderMessage ?? '');

  const save = (event: React.FormEvent) => {
    event.preventDefault();
    startTransition(async () => {
      const result = await updateEcommerceSiteAction({
        siteId: site.id,
        logoUrl: logoUrl.trim(),
        contactEmail: contactEmail.trim(),
        contactPhone: contactPhone.trim(),
        seoTitle: seoTitle.trim(),
        seoDescription: seoDescription.trim(),
        ...(preorderMessage.trim().length >= 10 ? { preorderMessage: preorderMessage.trim() } : {}),
      });
      if (!result.ok) { toast.error(actionError(result)); return; }
      toast.success('Storefront identity and customer messaging saved.');
      router.refresh();
    });
  };

  return <form onSubmit={save} className="space-y-4">
    <SectionCard title="Storefront identity" description="How this storefront presents itself. These values are returned by the public site/config API.">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1"><Label>Storefront logo</Label><ImagePicker label="Storefront logo" value={logoUrl || null} onChange={(url) => setLogoUrl(url ?? '')} disabled={!canManage} hint="From the media library. External logos: import them there first." /></div>
        <div className="space-y-1"><Label htmlFor="cms-contact-email">Contact email</Label><Input id="cms-contact-email" type="email" value={contactEmail} onChange={(event) => setContactEmail(event.target.value)} maxLength={191} disabled={!canManage} /></div>
        <div className="space-y-1"><Label htmlFor="cms-contact-phone">Contact phone</Label><Input id="cms-contact-phone" value={contactPhone} onChange={(event) => setContactPhone(event.target.value)} maxLength={30} disabled={!canManage} /></div>
      </div>
    </SectionCard>
    <SectionCard title="SEO defaults" description="Fallback title and description for storefront pages. Individual products and CMS pages may override them.">
      <div className="grid gap-3">
        <div className="space-y-1"><Label htmlFor="cms-seo-title">SEO title</Label><Input id="cms-seo-title" value={seoTitle} onChange={(event) => setSeoTitle(event.target.value)} maxLength={200} disabled={!canManage} /></div>
        <div className="space-y-1"><Label htmlFor="cms-seo-description">SEO description</Label><Textarea id="cms-seo-description" value={seoDescription} onChange={(event) => setSeoDescription(event.target.value)} maxLength={500} rows={2} disabled={!canManage} /></div>
      </div>
    </SectionCard>
    <SectionCard title="Customer-facing pre-order message" description="Shown to customers whenever their order or one of its items is a Pre-order (total stock shortage across all associated stores). Internal statuses such as On hold and store transfers are never shown to customers.">
      <div className="space-y-1">
        <Label htmlFor="cms-preorder-message">Pre-order message</Label>
        <Textarea id="cms-preorder-message" value={preorderMessage} onChange={(event) => setPreorderMessage(event.target.value)} minLength={10} maxLength={500} rows={3} disabled={!canManage} />
        <p className="text-xs text-muted-foreground">10–500 characters. Returned by the site config API and attached to pre-order order responses.</p>
      </div>
    </SectionCard>
    {canManage ? <Button type="submit" disabled={pending}>{pending ? 'Saving…' : 'Save identity & messaging'}</Button> : null}
  </form>;
}
