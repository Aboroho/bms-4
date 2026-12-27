'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { AlertTriangle, Link2, PlugZap, RefreshCw, ShieldCheck, Trash2, Webhook } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { CopyButton } from '@/components/shared/copy-button';
import { EmptyState } from '@/components/ui/empty-state';
import { formatDateTime } from '@/lib/dates';
import {
  PLATFORM_LABELS,
  READINESS_LABELS,
  type CommunicationAccountView,
  type CommunicationReadinessKey,
} from '@/features/communications/shared';
import {
  connectSelectedMetaAccountsAction,
  connectWhatsAppAccountAction,
  disconnectMetaAccountAction,
  retryMetaWebhookSubscriptionAction,
  testMetaAccountAction,
  updateMetaAccountAction,
} from '@/features/communications/server/actions';

/**
 * The Meta messaging settings panel — one store at a time.
 *
 * Sections: app/webhook setup guidance, connected accounts with their actions
 * and account-specific settings, and the Page-selection step shown after a
 * successful OAuth round-trip. Access tokens never appear here — only a masked
 * marker of whether credentials are stored. Requirements for App Review are
 * stated honestly: OAuth succeeding does not grant the messaging permissions.
 */

export type MetaWebhookInfo = {
  callbackUrl: string | null;
  path: string;
  warnings: string[];
};

export type PendingCandidateView = {
  id: string;
  name: string;
  instagramAccountId: string | null;
  instagramUsername: string | null;
};

const REQUIRED_WEBHOOK_FIELDS = [
  { object: 'Page (Messenger)', fields: 'messages, message_echoes, message_deliveries, message_reads' },
  { object: 'Instagram', fields: 'messages (through the INSTAGRAM webhook product/object in the dashboard)' },
  { object: 'WhatsApp Business Account', fields: 'messages (through the WHATSAPP product + WABA subscription)' },
];

/** Permissions requested through Facebook Login OAuth (Page/Instagram only). */
const REQUIRED_OAUTH_PERMISSIONS = [
  { key: 'pages_show_list', use: 'List the Pages the user manages' },
  { key: 'pages_manage_metadata', use: 'Subscribe the app to Page webhooks' },
  { key: 'pages_read_engagement', use: 'Read Page metadata' },
  { key: 'pages_messaging', use: 'Receive and send Messenger messages and echoes' },
  { key: 'instagram_basic', use: 'Identify the linked Instagram Professional account' },
  { key: 'instagram_manage_messages', use: 'Receive and send Instagram messages and echoes' },
  { key: 'business_management', use: 'Resolve business assets for inbox links' },
];

const READINESS_BADGE_VARIANTS: Record<CommunicationReadinessKey, 'success' | 'warning' | 'destructive' | 'outline'> = {
  ready: 'success',
  'webhook-incomplete': 'warning',
  'credentials-invalid': 'destructive',
  disconnected: 'outline',
  'configuration-incomplete': 'warning',
};

export function MetaSettingsPanel({
  storeId,
  canManage,
  appConfigured,
  missingEnv,
  encryptionReady,
  graphApiVersion,
  oauthAvailable,
  webhook,
  webhookVerifiedAt,
  accounts,
  pendingCandidates,
  initialError,
}: {
  storeId: string;
  canManage: boolean;
  appConfigured: boolean;
  missingEnv: string[];
  encryptionReady: boolean;
  graphApiVersion: string;
  oauthAvailable: boolean;
  webhook: MetaWebhookInfo;
  webhookVerifiedAt: string | null;
  accounts: CommunicationAccountView[];
  /** Non-null right after OAuth succeeded: the accounts that can be connected. */
  pendingCandidates: PendingCandidateView[] | null;
  initialError: string | null;
}) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [selected, setSelected] = React.useState<Set<string>>(new Set());

  const runAction = (fn: () => Promise<{ ok: boolean; error?: string } | undefined>, success: string | false) => {
    startTransition(async () => {
      const result = await fn();
      if (result && 'ok' in result && !result.ok) toast.error(result.error ?? 'The action failed.');
      else {
        if (success !== false) toast.success(success);
        router.refresh();
      }
    });
  };

  const connectHref = `/api/meta/oauth/start?storeId=${encodeURIComponent(storeId)}`;

  return (
    <div className="space-y-5">
      {initialError ? (
        <p className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm" role="alert">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
          {initialError}
        </p>
      ) : null}

      {/* ---------- A. App / webhook setup ---------------------------------- */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Webhook className="size-4" /> Meta app & webhook setup
          </CardTitle>
          <CardDescription>
            BMS uses one centrally owned Meta Developer App for all stores. Its credentials are configured through environment
            variables and never leave the server.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={appConfigured ? 'success' : 'destructive'}>{appConfigured ? 'App configured' : 'App not configured'}</Badge>
            <Badge variant={encryptionReady ? 'success' : 'destructive'}>
              {encryptionReady ? 'Credential encryption ready' : 'Credential encryption NOT configured'}
            </Badge>
            <Badge variant={webhookVerifiedAt ? 'success' : 'outline'}>
              {webhookVerifiedAt ? `Webhook verified ${formatDateTime(webhookVerifiedAt)}` : 'Webhook not yet verified by Meta'}
            </Badge>
            <Badge variant="outline">Graph API {graphApiVersion}</Badge>
          </div>

          {!encryptionReady ? (
            <p className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs" role="alert">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-destructive" aria-hidden />
              <span>
                Access tokens cannot be stored safely: <span className="font-mono">COURIER_CREDENTIALS_ENCRYPTION_KEY</span> is missing or
                invalid. Connecting accounts and OAuth are blocked until a valid 32-byte key is set and the app is restarted.
              </span>
            </p>
          ) : null}

          {missingEnv.length > 0 ? (
            <p className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              <span>
                Missing environment configuration: <span className="font-mono">{missingEnv.join(', ')}</span>. Set these on the server
                and restart the app before connecting accounts.
              </span>
            </p>
          ) : null}

          <div className="space-y-1.5 rounded-md border bg-muted/30 p-3">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Webhook callback URL</p>
            {webhook.callbackUrl ? (
              <div className="flex flex-wrap items-center gap-2">
                <code className="break-all rounded bg-muted px-2 py-1 text-xs">{webhook.callbackUrl}</code>
                <CopyButton value={webhook.callbackUrl} label="Copy" srLabel="Copy webhook callback URL" />
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                Not available — configure <span className="font-mono">PUBLIC_BASE_URL</span> (or <span className="font-mono">BETTER_AUTH_URL</span>) to
                the public HTTPS address of this deployment. Endpoint path: <span className="font-mono">{webhook.path}</span>
              </p>
            )}
            {webhook.warnings.map((warning) => (
              <p key={warning} className="flex items-start gap-1.5 text-xs text-warning">
                <AlertTriangle className="mt-0.5 size-3 shrink-0" aria-hidden /> {warning}
              </p>
            ))}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-md border p-3">
              <p className="text-xs font-semibold">Configure in the Meta Developer Dashboard</p>
              <ol className="mt-1.5 list-decimal space-y-1 pl-4 text-xs text-muted-foreground">
                <li>Create (or open) a Business-type app at developers.facebook.com and add the Messenger, Instagram and WhatsApp products.</li>
                <li>
                  Under Webhooks, set the callback URL above and the verify token from <span className="font-mono">META_WEBHOOK_VERIFY_TOKEN</span>. Meta
                  performs a GET verification handshake; this page shows when it succeeded.
                </li>
                <li>
                  <span className="font-medium">Messenger:</span> subscribe the Page object to <span className="font-mono">{REQUIRED_WEBHOOK_FIELDS[0]!.fields}</span>{' '}
                  (connecting a Page here also subscribes it via <span className="font-mono">subscribed_apps</span>).
                </li>
                <li>
                  <span className="font-medium">Instagram:</span> configure the Instagram messaging webhook fields through the{' '}
                  <span className="font-medium">Instagram webhook product/object</span> in the dashboard — Page{' '}
                  <span className="font-mono">subscribed_apps</span> alone does NOT enable Instagram messaging webhooks. The Professional account must be
                  linked to its Facebook Page.
                </li>
                <li>
                  <span className="font-medium">WhatsApp:</span> configure the same callback URL + verify token on the{' '}
                  <span className="font-medium">WhatsApp product</span> and subscribe the <span className="font-mono">messages</span> field for your
                  WhatsApp Business Account (connecting a number here also subscribes the app to the WABA best-effort).
                </li>
                <li>
                  Add the OAuth redirect URI <span className="font-mono">/api/meta/oauth/callback</span> of this deployment to Facebook Login settings.
                </li>
              </ol>
            </div>
            <div className="rounded-md border p-3">
              <p className="text-xs font-semibold">Facebook Login permissions (App Review may be needed)</p>
              <ul className="mt-1.5 space-y-1 text-xs text-muted-foreground">
                {REQUIRED_OAUTH_PERMISSIONS.map((permission) => (
                  <li key={permission.key}>
                    <span className="font-mono">{permission.key}</span> — {permission.use}
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-muted-foreground">
                OAuth succeeding does NOT grant these permissions for arbitrary users: beyond app roles/test users, Meta requires App Review and
                Business Verification before messaging webhooks work for real customers. Connection problems are shown per account below.
              </p>
              <p className="mt-2 border-t pt-2 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">WhatsApp is separate:</span> it does not use Facebook Login. A manually
                supplied system-user token needs <span className="font-mono">whatsapp_business_messaging</span> (and
                <span className="font-mono"> whatsapp_business_management</span> to list the WABA’s numbers) — see the WhatsApp card below.
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* ---------- Page selection after OAuth -------------------------------- */}
      {pendingCandidates !== null ? (
        <Card className="border-info/40">
          <CardHeader>
            <CardTitle className="text-base">Choose what to connect to this store</CardTitle>
            <CardDescription>
              Meta authorization succeeded. Select the Pages (and their Instagram accounts) to connect to this BMS store. The same Page can only be
              connected to one store at a time.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {pendingCandidates.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Meta returned no Pages for this login. Make sure the account manages at least one Facebook Page (with a linked Instagram
                Professional account for Instagram messaging).
              </p>
            ) : (
              <ul className="space-y-2">
                {pendingCandidates.map((candidate) => (
                  <li key={candidate.id} className="rounded-md border p-3">
                    <label className="flex items-center gap-2 text-sm font-medium">
                      <Checkbox
                        checked={selected.has(candidate.id)}
                        onCheckedChange={(checked) =>
                          setSelected((current) => {
                            const next = new Set(current);
                            if (checked) next.add(candidate.id);
                            else next.delete(candidate.id);
                            return next;
                          })
                        }
                        aria-label={`Connect Page ${candidate.name}`}
                      />
                      {candidate.name} <span className="font-mono text-xs text-muted-foreground">Page {candidate.id}</span>
                      <Badge variant="secondary">Messenger</Badge>
                    </label>
                    {candidate.instagramAccountId ? (
                      <label className="mt-2 flex items-center gap-2 pl-6 text-sm">
                        <Checkbox
                          checked={selected.has(candidate.instagramAccountId)}
                          onCheckedChange={(checked) =>
                            setSelected((current) => {
                              const next = new Set(current);
                              if (checked) next.add(candidate.instagramAccountId!);
                              else next.delete(candidate.instagramAccountId!);
                              return next;
                            })
                          }
                          aria-label={`Connect Instagram account ${candidate.instagramUsername ?? candidate.instagramAccountId}`}
                        />
                        Instagram {candidate.instagramUsername ? `@${candidate.instagramUsername}` : candidate.instagramAccountId}
                        <Badge variant="secondary">Instagram</Badge>
                      </label>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
            {pendingCandidates.length > 0 && canManage ? (
              <Button
                type="button"
                disabled={pending || selected.size === 0}
                onClick={() =>
                  runAction(
                    () => connectSelectedMetaAccountsAction({ pageIds: [...selected] }),
                    'Selected accounts connected.',
                  )
                }
              >
                <Link2 className="size-4" /> Connect selected accounts
              </Button>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      {/* ---------- B. Connected accounts ------------------------------------- */}
      <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="text-base">Connected accounts</CardTitle>
            <CardDescription>Facebook Pages and Instagram accounts connected to this store.</CardDescription>
          </div>
          {canManage ? (
            oauthAvailable ? (
              <Button asChild size="sm">
                <a href={connectHref}>
                  <Link2 className="size-4" /> Connect account
                </a>
              </Button>
            ) : (
              <Button size="sm" disabled title="Configure the Meta app environment variables first.">
                <Link2 className="size-4" /> Connect account
              </Button>
            )
          ) : null}
        </CardHeader>
        <CardContent>
          {accounts.length === 0 ? (
            <EmptyState
              icon={PlugZap}
              title="No Meta accounts connected"
              description="Connect a Facebook Page to capture Messenger and Instagram conversations for this store. Staff read and reply in the BMS inbox (Communications); Meta Business Suite stays available as an optional external destination."
            />
          ) : (
            <ul className="space-y-3">
              {accounts.map((account) => (
                <AccountRow key={account.id} account={account} canManage={canManage} pending={pending} runAction={runAction} />
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {/* ---------- D. WhatsApp Cloud API ------------------------------------ */}
      {canManage ? <WhatsAppConnectCard pending={pending} runAction={runAction} /> : null}
    </div>
  );
}

/**
 * Connecting a WhatsApp Business phone number (WhatsApp Cloud API).
 *
 * WhatsApp is connected with its OWN credentials — a system-user access
 * token plus the WhatsApp Business Account id and phone number id from the
 * Meta Business dashboard — never through the Facebook Login Page flow. The
 * token is verified against the Cloud API server-side before it is stored
 * encrypted, and the app subscribes itself to the WABA webhooks best-effort.
 */
function WhatsAppConnectCard({
  pending,
  runAction,
}: {
  pending: boolean;
  runAction: (fn: () => Promise<{ ok: boolean; error?: string } | undefined>, success: string | false) => void;
}) {
  const [wabaId, setWabaId] = React.useState('');
  const [phoneNumberId, setPhoneNumberId] = React.useState('');
  const [displayName, setDisplayName] = React.useState('');
  const [accessToken, setAccessToken] = React.useState('');
  const submit = () => {
    runAction(
      async () => {
        const result = await connectWhatsAppAccountAction({ wabaId, phoneNumberId, displayName, accessToken });
        if (result.ok && result.data) {
          setWabaId('');
          setPhoneNumberId('');
          setDisplayName('');
          setAccessToken('');
          // Distinguish credential success from webhook readiness honestly.
          if (result.data.webhookStatus === 'ok') {
            toast.success('Token verified, number saved, and WABA webhooks subscribed.');
          } else {
            toast.warning(
              `Token verified and number saved, but the WABA webhook subscription is incomplete: ${result.data.webhookLastError ?? 'see account health'}. Use “Retry webhook subscription” on the account after configuring the WhatsApp product webhook.`,
            );
          }
          return undefined;
        }
        return result.ok ? { ok: true } : { ok: false, error: result.error };
      },
      false,
    );
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Connect a WhatsApp number (Cloud API)</CardTitle>
        <CardDescription>
          WhatsApp uses the WhatsApp Cloud API, not the Facebook Login flow. From the Meta Business dashboard, create a
          permanent (system user) access token with <span className="font-mono text-xs">whatsapp_business_messaging</span> and <span className="font-mono text-xs">whatsapp_business_management</span>, and copy the
          WhatsApp Business Account id and the phone number id from WhatsApp Manager. The token is verified against the API and stored
          encrypted — it never reaches the browser again.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="wa-waba">WhatsApp Business Account ID</Label>
            <Input id="wa-waba" value={wabaId} onChange={(event) => setWabaId(event.target.value)} placeholder="e.g. 1029384756102938" inputMode="numeric" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="wa-phone-id">Phone number ID</Label>
            <Input id="wa-phone-id" value={phoneNumberId} onChange={(event) => setPhoneNumberId(event.target.value)} placeholder="e.g. 109876543210987" inputMode="numeric" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="wa-name">Display name</Label>
            <Input id="wa-name" value={displayName} onChange={(event) => setDisplayName(event.target.value)} placeholder="e.g. Durponia BD WhatsApp" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="wa-token">Cloud API access token</Label>
            <Input id="wa-token" type="password" value={accessToken} onChange={(event) => setAccessToken(event.target.value)} placeholder="System user access token" autoComplete="off" />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          Webhook delivery for WhatsApp additionally requires the callback URL and verify token (shown above) to be configured on the app’s{' '}
          <span className="font-medium">WhatsApp product</span> in the Meta Developer Dashboard, subscribed to the{' '}
          <span className="font-mono">messages</span> webhook field for this WABA. Free-text replies are only allowed inside WhatsApp’s 24-hour
          customer service window; outside it the in-app composer requires an approved template.
        </p>
        <Button onClick={submit} disabled={pending || !wabaId || !phoneNumberId || !displayName || !accessToken}>
          <Link2 className="size-4" /> Connect WhatsApp number
        </Button>
      </CardContent>
    </Card>
  );
}

function AccountRow({
  account,
  canManage,
  pending,
  runAction,
}: {
  account: CommunicationAccountView;
  canManage: boolean;
  pending: boolean;
  runAction: (fn: () => Promise<{ ok: boolean; error?: string } | undefined>, success: string | false) => void;
}) {
  const [businessId, setBusinessId] = React.useState(account.metaBusinessId ?? '');
  return (
    <li className="rounded-lg border p-3" data-communication-account={account.id}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
            {account.displayName}
            <Badge variant="secondary">{PLATFORM_LABELS[account.platform]}</Badge>
            <Badge variant={READINESS_BADGE_VARIANTS[account.readiness]}>{READINESS_LABELS[account.readiness]}</Badge>
          </p>
          <p className="mt-0.5 break-all font-mono text-xs text-muted-foreground">ID {account.externalAccountId}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {account.platform === 'INSTAGRAM' && account.facebookPageId ? <>Linked Page {account.facebookPageId} · </> : null}
            {account.metaBusinessId ? <>Business ID {account.metaBusinessId} · </> : <>Business ID not set · </>}
            {account.credentialsConfigured ? <>Credentials {account.credentialsMask}</> : 'No credentials stored'}
            {account.lastVerifiedAt ? <> · Credentials verified {formatDateTime(account.lastVerifiedAt)}</> : null}
            {account.webhookVerifiedAt ? <> · Webhooks verified {formatDateTime(account.webhookVerifiedAt)}</> : null}
          </p>
          {account.lastError ? (
            <p className="mt-1 flex items-start gap-1.5 text-xs text-destructive">
              <AlertTriangle className="mt-0.5 size-3 shrink-0" aria-hidden /> {account.lastError}
            </p>
          ) : null}
          {account.webhookLastError ? (
            <p className="mt-1 flex items-start gap-1.5 text-xs text-warning">
              <Webhook className="mt-0.5 size-3 shrink-0" aria-hidden /> Webhook subscription: {account.webhookLastError}
            </p>
          ) : null}
        </div>
        {canManage ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 px-2 text-xs"
              disabled={pending || !account.credentialsConfigured}
              onClick={() =>
                runAction(async () => {
                  const result = await testMetaAccountAction({ accountId: account.id });
                  if (result.ok && result.data) {
                    if (result.data.ok) toast.success(result.data.detail);
                    else toast.error(result.data.detail);
                    return undefined;
                  }
                  return result;
                }, 'Connection tested.')
              }
            >
              <ShieldCheck className="size-3.5" /> Test connection
            </Button>
            {account.readiness === 'webhook-incomplete' ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-8 px-2 text-xs"
                disabled={pending || !account.credentialsConfigured}
                onClick={() =>
                  runAction(async () => {
                    const result = await retryMetaWebhookSubscriptionAction({ accountId: account.id });
                    if (result.ok && result.data) {
                      if (result.data.ok) toast.success(result.data.detail);
                      else toast.error(result.data.detail);
                      return undefined;
                    }
                    return result;
                  }, 'Webhook subscription retried.')
                }
              >
                <Webhook className="size-3.5" /> Retry webhook subscription
              </Button>
            ) : null}
            <Button type="button" size="sm" variant="outline" className="h-8 px-2 text-xs" asChild>
              <a href={`/api/meta/oauth/start?storeId=${encodeURIComponent(account.storeId)}`}>
                <RefreshCw className="size-3.5" /> Reconnect
              </a>
            </Button>
            {account.status !== 'DISCONNECTED' ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-8 px-2 text-xs text-destructive"
                disabled={pending}
                onClick={() => runAction(() => disconnectMetaAccountAction({ accountId: account.id }), 'Account disconnected.')}
              >
                <Trash2 className="size-3.5" /> Disconnect
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      {canManage ? (
        <form
          className="mt-3 flex flex-wrap items-end gap-2 border-t pt-3"
          onSubmit={(event) => {
            event.preventDefault();
            runAction(
              () => updateMetaAccountAction({ accountId: account.id, metaBusinessId: businessId.trim() }),
              'Account settings saved.',
            );
          }}
        >
          <div className="min-w-0 flex-1 basis-48">
            <Label htmlFor={`business-id-${account.id}`} className="text-xs">
              Meta Business ID (for direct inbox links)
            </Label>
            <Input
              id={`business-id-${account.id}`}
              value={businessId}
              onChange={(event) => setBusinessId(event.target.value)}
              inputMode="numeric"
              placeholder="e.g. 1234567890"
              className="mt-1 h-8"
            />
          </div>
          <Button type="submit" size="sm" variant="outline" className="h-8 px-2 text-xs" disabled={pending}>
            Save
          </Button>
        </form>
      ) : null}
    </li>
  );
}
