'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Copy, KeyRound, ShieldAlert } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { issueEcommerceCredentialAction, revokeEcommerceCredentialAction } from '@/features/ecommerce/server/actions';
import type { Credential } from '@/features/ecommerce/ui/components/admin-shared';
import { actionError, SectionCard } from '@/features/ecommerce/ui/components/admin-shared';

/** API credential list, issue/revoke controls. */
export function EcommerceCredentialsPanel({ siteId, credentials, canManage }: { siteId: string; credentials: Credential[]; canManage: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [label, setLabel] = React.useState('Production storefront');
  const [scopes, setScopes] = React.useState({ read: true, write: true, customer: true });
  const [expiry, setExpiry] = React.useState('');
  const [issuedSecret, setIssuedSecret] = React.useState<string | null>(null);
  const create = () => startTransition(async () => {
    const result = await issueEcommerceCredentialAction({ siteId, label, scopes: Object.entries(scopes).filter(([, enabled]) => enabled).map(([scope]) => scope), expiresAt: expiry ? new Date(expiry).toISOString() : null });
    if (!result.ok) { toast.error(actionError(result)); return; }
    setIssuedSecret(result.data.secret);
    toast.success('API credential created. Copy it now; it cannot be retrieved later.');
    router.refresh();
  });
  const revoke = (credential: Credential) => {
    if (!window.confirm(`Revoke ${credential.label} (${credential.keyPrefix})? Existing requests will stop authenticating.`)) return;
    startTransition(async () => {
      const result = await revokeEcommerceCredentialAction({ siteId, credentialId: credential.id });
      if (!result.ok) { toast.error(actionError(result)); return; }
      toast.success('Credential revoked.');
      router.refresh();
    });
  };
  return <div className="space-y-4">
    {canManage ? <SectionCard title="Create API credential" description="Credentials are high-entropy, SHA-256 hashed at rest, bound to this site, and displayed only once.">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1"><Label htmlFor="credential-label">Label</Label><Input id="credential-label" value={label} onChange={(event) => setLabel(event.target.value)} maxLength={80} /></div>
        <div className="space-y-1"><Label htmlFor="credential-expiry">Expires (optional)</Label><Input id="credential-expiry" type="datetime-local" value={expiry} onChange={(event) => setExpiry(event.target.value)} /></div>
        <div className="flex flex-wrap gap-4 sm:col-span-2">{(['read', 'write', 'customer'] as const).map((scope) => <label key={scope} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={scopes[scope]} onChange={(event) => setScopes((current) => ({ ...current, [scope]: event.target.checked }))} />{scope}</label>)}</div>
        <div className="sm:col-span-2"><Button onClick={create} disabled={pending || !Object.values(scopes).some(Boolean)}><KeyRound className="mr-2 size-4" />{pending ? 'Creating…' : 'Create live credential'}</Button></div>
      </div>
      {issuedSecret ? <div className="mt-4 rounded-lg border border-amber-500/50 bg-amber-500/5 p-3" role="alert">
        <p className="flex items-center gap-2 text-sm font-semibold"><ShieldAlert className="size-4" />Copy now — this key will not be shown again.</p>
        <div className="mt-2 flex flex-wrap gap-2"><code className="min-w-0 flex-1 break-all rounded bg-background p-2 text-xs">{issuedSecret}</code><Button variant="outline" size="sm" onClick={() => { void navigator.clipboard.writeText(issuedSecret); toast.success('Copied to clipboard.'); }}><Copy className="mr-1 size-3" />Copy</Button><Button variant="ghost" size="sm" onClick={() => setIssuedSecret(null)}>Hide</Button></div>
      </div> : null}
    </SectionCard> : null}
    <SectionCard title="Credentials for this site" description="Only key prefixes and status metadata are retained in admin views; API secrets and hashes are never displayed.">
      <div className="space-y-2">
        {credentials.length ? credentials.map((credential) => <div key={credential.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
          <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><span className="font-medium">{credential.label}</span><Badge variant={credential.isTest ? 'secondary' : 'outline'}>{credential.isTest ? 'Test' : 'Live'}</Badge><code className="text-xs">{credential.keyPrefix}…</code>{credential.revokedAt ? <Badge variant="destructive">Revoked</Badge> : null}</div><p className="mt-1 text-xs text-muted-foreground">Scopes: {credential.scopes.join(', ')} · {credential.lastUsedAt ? `Last used ${new Date(credential.lastUsedAt).toLocaleString()}` : 'Never used'}{credential.expiresAt ? ` · Expires ${new Date(credential.expiresAt).toLocaleDateString()}` : ''}</p></div>
          {canManage && !credential.revokedAt ? <Button size="sm" variant="destructive" onClick={() => revoke(credential)} disabled={pending}>Revoke</Button> : null}
        </div>) : <p className="text-sm text-muted-foreground">No credentials have been issued.</p>}
      </div>
    </SectionCard>
  </div>;
}
