'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { AlertTriangle, ChevronDown, Link2, PlugZap, RefreshCw, ShieldCheck, Trash2, Webhook } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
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
  connectMetaPageManuallyAction,
  connectSelectedMetaAccountsAction,
  connectWhatsAppAccountAction,
  disconnectMetaAccountAction,
  removeMetaAccountAction,
  retryMetaWebhookSubscriptionAction,
  sendWhatsAppTestMessageAction,
  testMetaAccountAction,
  updateMetaAccountAction,
} from '@/features/communications/server/actions';

/**
 * The Meta messaging settings panel — one store at a time.
 *
 * Layout: the connected accounts are the primary view (compact rows with the
 * actions that matter right now). Per-account details — Business ID,
 * credential/webhook verification times, WhatsApp test send — sit behind an
 * expandable "Details & settings". Alternative connection methods (manual
 * Page token, WhatsApp Cloud API) and the verbose app/webhook setup &
 * diagnostics are collapsed below; nothing was removed, only folded away.
 * Access tokens never appear here — only a masked credentials marker.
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

/**
 * Outcome of loading the post-OAuth Page picker — mirrors the server result
 * so an API failure can never be rendered as "Meta returned no Pages".
 */
export type PendingCandidatesLoadView =
  | { status: 'ready'; candidates: PendingCandidateView[]; truncated: boolean; pagesWithoutToken: number }
  | { status: 'error'; kind: string; message: string }
  | { status: 'unavailable'; reason: string };

/** Secret-free diagnostics of the most recent webhook POST attempt. */
export type WebhookDeliveryInfo = {
  at: string;
  object: string | null;
  stage: 'signature' | 'parse' | 'processing';
  signatureValid: boolean;
  phoneNumberMatched: boolean | null;
  incoming: number;
  statuses: number;
  ignored: number;
  stored: number;
  duplicates: number;
  unknownAccounts: number;
  statusUpdates: number;
  persistence: 'ok' | 'failed' | 'not-attempted';
  error: string | null;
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
  webhookDelivery,
  accounts,
  pendingLoad,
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
  /** Diagnostics of the latest webhook POST (separate from the GET handshake). */
  webhookDelivery: WebhookDeliveryInfo | null;
  accounts: CommunicationAccountView[];
  /** Non-null right after OAuth: the load outcome for the Page picker. */
  pendingLoad: PendingCandidatesLoadView | null;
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

      {/* Prominent notices only for things that genuinely need attention. */}
      {!encryptionReady ? (
        <p className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs" role="alert">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-destructive" aria-hidden />
          <span>
            Access tokens cannot be stored safely: <span className="font-mono">COURIER_CREDENTIALS_ENCRYPTION_KEY</span> is missing or invalid.
            Connecting accounts is blocked until a valid 32-byte key is set and the app is restarted.
          </span>
        </p>
      ) : null}
      {!appConfigured ? (
        <p className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs" role="alert">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>
            The Meta app is not fully configured, so accounts cannot be connected yet.
            {missingEnv.length > 0 ? (
              <>
                {' '}Missing: <span className="font-mono">{missingEnv.join(', ')}</span>. Set these on the server and restart the app — details under
                “Advanced setup &amp; diagnostics” below.
              </>
            ) : (
              <> See “Advanced setup &amp; diagnostics” below.</>
            )}
          </span>
        </p>
      ) : null}

      {/* ---------- Page selection after OAuth -------------------------------- */}
      {pendingLoad !== null && pendingLoad.status !== 'ready' ? (
        <Card className="border-destructive/40">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <AlertTriangle className="size-4 text-destructive" aria-hidden /> Facebook connection needs attention
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p role="alert">{pendingLoad.status === 'error' ? pendingLoad.message : pendingLoad.reason}</p>
            <p className="text-xs text-muted-foreground">
              Nothing was connected by this attempt. Start the Facebook login again, or use the manual Page connection below with a Page ID and Page
              access token.
            </p>
          </CardContent>
        </Card>
      ) : null}
      {pendingLoad?.status === 'ready' ? (
        <Card className="border-info/40">
          <CardHeader>
            <CardTitle className="text-base">Choose what to connect to this store</CardTitle>
            <CardDescription>
              Meta authorization succeeded. Select the Pages (and their Instagram accounts) to connect to this BMS store. The same Page can only be
              connected to one store at a time.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {pendingLoad.candidates.length === 0 ? (
              pendingLoad.pagesWithoutToken > 0 ? (
                <p className="text-sm text-muted-foreground" role="alert">
                  Meta DID return {pendingLoad.pagesWithoutToken} Page{pendingLoad.pagesWithoutToken === 1 ? '' : 's'} for this login, but none of{' '}
                  {pendingLoad.pagesWithoutToken === 1 ? 'it included' : 'them included'} a usable Page access token, so there is nothing to connect
                  yet. This happens when the login didn’t grant Page access (the <span className="font-mono text-xs">pages_show_list</span> permission
                  or a Page admin/employee task) for those Pages. Reconnect and approve the Page permissions, or connect one manually below with its Page
                  access token.
                </p>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Meta returned no Pages for this login. Make sure the account manages at least one Facebook Page (with a linked Instagram Professional
                  account for Instagram messaging) and has a Page access task on it.
                </p>
              )
            ) : (
              <>
                {pendingLoad.truncated ? (
                  <p className="text-xs text-muted-foreground">
                    Meta returned more Pages than this list shows (the list is capped for safety). Connect the Page you need, or use the manual
                    connection below for a Page that isn’t listed.
                  </p>
                ) : null}
              <ul className="space-y-2">
                {pendingLoad.candidates.map((candidate) => (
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
              </>
            )}
            {pendingLoad.candidates.length > 0 && canManage ? (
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

      {/* ---------- Connected accounts (primary view) ------------------------- */}
      <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="text-base">Connected accounts</CardTitle>
            <CardDescription>Facebook Pages, Instagram accounts and WhatsApp numbers for this store.</CardDescription>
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

      {/* ---------- Alternative connection methods (collapsed) ---------------- */}
      {canManage ? (
        <Collapsible>
          <Card>
            <CardHeader className="pb-3">
              <CollapsibleTrigger className="flex w-full items-center justify-between gap-2 text-left">
                <span>
                  <CardTitle className="text-base">More ways to connect</CardTitle>
                  <CardDescription className="mt-1">
                    Manual Facebook Page token and WhatsApp Cloud API — alternatives to the Facebook Login flow above.
                  </CardDescription>
                </span>
                <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              </CollapsibleTrigger>
            </CardHeader>
            <CollapsibleContent>
              <CardContent className="space-y-5 border-t pt-4">
                <ManualPageConnectCard
                  pending={pending}
                  runAction={runAction}
                  encryptionReady={encryptionReady}
                  appConfigured={appConfigured}
                />
                <WhatsAppConnectCard pending={pending} runAction={runAction} />
              </CardContent>
            </CollapsibleContent>
          </Card>
        </Collapsible>
      ) : null}

      {/* ---------- Advanced setup & diagnostics (collapsed) ------------------ */}
      <Collapsible>
        <Card>
          <CardHeader className="pb-3">
            <CollapsibleTrigger className="flex w-full items-center justify-between gap-2 text-left">
              <span>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Webhook className="size-4" /> Advanced setup &amp; diagnostics
                </CardTitle>
                <CardDescription className="mt-1">
                  Meta Developer Dashboard configuration, webhook callback and delivery diagnostics, and troubleshooting reference.
                </CardDescription>
              </span>
              <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            </CollapsibleTrigger>
          </CardHeader>
          <CollapsibleContent>
            <CardContent className="space-y-3 border-t pt-4 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={appConfigured ? 'success' : 'destructive'}>{appConfigured ? 'App configured' : 'App not configured'}</Badge>
                <Badge variant={encryptionReady ? 'success' : 'destructive'}>
                  {encryptionReady ? 'Credential encryption ready' : 'Credential encryption NOT configured'}
                </Badge>
                <Badge variant={webhookVerifiedAt ? 'success' : 'outline'} title="Meta completed the GET verification handshake for this callback URL. This proves reachability only — it does not prove POST deliveries arrive (see “Latest webhook POST” below).">
                  {webhookVerifiedAt ? `Callback GET verified ${formatDateTime(webhookVerifiedAt)}` : 'Callback GET not yet verified by Meta'}
                </Badge>
                <Badge variant="outline">Graph API {graphApiVersion}</Badge>
              </div>

              <p className="text-xs text-muted-foreground">
                BMS uses one centrally owned Meta Developer App for all stores. Its credentials are configured through environment variables and never
                leave the server.
              </p>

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

              <div className="space-y-1.5 rounded-md border bg-muted/30 p-3">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Latest webhook POST delivery</p>
                {webhookDelivery ? (
                  <div className="space-y-1 text-xs text-muted-foreground">
                    <p>
                      <span className="font-medium text-foreground">{formatDateTime(webhookDelivery.at)}</span>
                      {webhookDelivery.object ? <> · object <span className="font-mono">{webhookDelivery.object}</span></> : null}
                      {' '}· stage {webhookDelivery.stage}
                    </p>
                    <p>
                      Signature:{' '}
                      {webhookDelivery.signatureValid ? (
                        <span className="font-medium text-foreground">valid</span>
                      ) : (
                        <span className="font-medium text-destructive">
                          INVALID — Meta’s deliveries are being rejected. This usually means <span className="font-mono">META_APP_SECRET</span> here differs from the
                          secret of the app that owns this webhook callback in the Meta dashboard.
                        </span>
                      )}
                      {webhookDelivery.phoneNumberMatched === null ? null : (
                        <>
                          {' '}· Account resolved:{' '}
                          {webhookDelivery.phoneNumberMatched ? (
                            <span className="font-medium text-foreground">yes</span>
                          ) : (
                            <span className="font-medium text-warning">
                              no — the payload’s Page/phone number ID matches no connected account (check the connected number’s phone number ID)
                            </span>
                          )}
                        </>
                      )}
                    </p>
                    <p>
                      Incoming {webhookDelivery.incoming} · statuses {webhookDelivery.statuses} · stored {webhookDelivery.stored} · duplicates{' '}
                      {webhookDelivery.duplicates} · unknown accounts {webhookDelivery.unknownAccounts} · status updates {webhookDelivery.statusUpdates} ·
                      ignored {webhookDelivery.ignored}
                    </p>
                    <p>
                      Persistence:{' '}
                      {webhookDelivery.persistence === 'ok' ? (
                        <span className="font-medium text-foreground">ok</span>
                      ) : webhookDelivery.persistence === 'failed' ? (
                        <span className="font-medium text-destructive">
                          FAILED — the endpoint returned 5xx so Meta will retry; check database connectivity/service logs.
                        </span>
                      ) : (
                        'not attempted'
                      )}
                      {webhookDelivery.error ? <> · {webhookDelivery.error}</> : null}
                    </p>
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    No webhook POST has been received yet. The “Callback GET verified” badge above only proves Meta can reach this URL during setup —
                    it does NOT prove message deliveries arrive. After saving the callback in the Meta dashboard, send a test message to a connected
                    Page/number: a POST should appear here within seconds. If Meta shows successful deliveries but nothing appears here, check the public
                    callback URL and reverse-proxy/TLS in front of this app.
                  </p>
                )}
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
                    Business Verification before messaging webhooks work for real customers. Connection problems are shown per account above.
                  </p>
                  <p className="mt-2 border-t pt-2 text-xs text-muted-foreground">
                    <span className="font-medium text-foreground">WhatsApp is separate:</span> it does not use Facebook Login. A manually
                    supplied system-user token needs <span className="font-mono">whatsapp_business_messaging</span> (and
                    <span className="font-mono"> whatsapp_business_management</span> to list the WABA’s numbers) — see “More ways to connect” above.
                  </p>
                  <p className="mt-2 border-t pt-2 text-xs text-muted-foreground">
                    <span className="font-medium text-foreground">Customer names &amp; inbox links:</span> Messenger customer names are fetched once
                    when a customer first messages a connected Page (requires the app’s <span className="font-mono">Business Asset User Profile Access</span> approval;
                    staff can retry from the desktop conversation panel when a name is still missing). “Open in Meta Inbox” links are scoped by the
                    account’s Meta Business ID — auto-discovered at connection when Meta returns it, editable under each account’s “Details &amp;
                    settings”.
                  </p>
                </div>
              </div>
            </CardContent>
          </CollapsibleContent>
        </Card>
      </Collapsible>
    </div>
  );
}

/**
 * Manual Facebook Page connection as an alternative to the OAuth flow —
 * for Page tokens minted outside Facebook Login (Graph API Explorer / Meta
 * Business settings for THIS app). A PAGE access token is required (a
 * personal user token is refused server-side). The server verifies the token
 * against the configured Meta app (debug_token), reads the Page with it and
 * requires an exact Page-ID match, subscribes + verifies the Page webhooks
 * against this exact app, then encrypts and saves through the same model as
 * OAuth. The token field clears as soon as the submit starts; the token is
 * never displayed, persisted in the browser, or returned by the action.
 */
function ManualPageConnectCard({
  pending,
  runAction,
  encryptionReady,
  appConfigured,
}: {
  pending: boolean;
  runAction: (fn: () => Promise<{ ok: boolean; error?: string } | undefined>, success: string | false) => void;
  encryptionReady: boolean;
  appConfigured: boolean;
}) {
  const [pageId, setPageId] = React.useState('');
  const [pageToken, setPageToken] = React.useState('');
  const [displayName, setDisplayName] = React.useState('');
  const [connectInstagram, setConnectInstagram] = React.useState(false);
  const blocked = !encryptionReady || !appConfigured;
  const submit = () => {
    const snapshot = {
      pageId: pageId.trim(),
      accessToken: pageToken,
      displayName: displayName.trim() || undefined,
      connectInstagram,
    };
    // Clear the token from the form immediately — it must not linger in the DOM.
    setPageToken('');
    if (!snapshot.pageId || !snapshot.accessToken) return;
    runAction(async () => {
      const result = await connectMetaPageManuallyAction(snapshot);
      if (result.ok && result.data) {
        setPageId('');
        setDisplayName('');
        setConnectInstagram(false);
        const igNote = result.data.instagramConnected
          ? ' Its linked Instagram Professional account was connected too.'
          : result.data.instagramAccountId
            ? ' (A linked Instagram Professional account exists — tick the Instagram option to also connect it.)'
            : '';
        if (result.data.webhookStatus === 'ok') {
          toast.success(`Page "${result.data.displayName}" connected and webhook subscription verified.${igNote}`);
        } else {
          toast.warning(
            `Credentials verified and Page "${result.data.displayName}" saved, but the webhook subscription is incomplete: ${result.data.webhookLastError ?? 'see account health'}. Use “Retry webhook subscription” on the account.${igNote}`,
          );
        }
        return undefined;
      }
      return result.ok ? { ok: true } : { ok: false, error: result.error };
    }, false);
  };
  return (
    <div>
      <p className="text-sm font-medium">Connect a Facebook Page manually</p>
      <p className="mt-1 text-xs text-muted-foreground">
        Alternative to “Connect account” (Facebook Login): connect one Page with its numeric Page ID and a{' '}
        <span className="font-medium text-foreground">Page access token</span> minted for the configured BMS Meta app (for example from the
        Graph API Explorer with this app selected, granting <span className="font-mono text-xs">pages_messaging</span> and{' '}
        <span className="font-mono text-xs">pages_manage_metadata</span>). A personal user access token will be refused. BMS verifies the token
        against Meta, reads the Page name (and any linked Instagram Professional account) from Meta itself, subscribes the Page webhooks, and stores
        the token encrypted.
      </p>
      <div className="mt-3 space-y-3">
        {blocked ? (
          <p className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs" role="alert">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>
              {!encryptionReady
                ? 'Credential encryption is not configured, so tokens cannot be stored safely yet.'
                : 'The Meta app (META_APP_ID / META_APP_SECRET) is not fully configured, so manual tokens cannot be verified against this app yet.'}{' '}
              Fix the setup under “Advanced setup &amp; diagnostics” below, then connect the Page.
            </span>
          </p>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="manual-page-id">Facebook Page ID</Label>
            <Input id="manual-page-id" value={pageId} onChange={(event) => setPageId(event.target.value)} placeholder="Numeric Page ID, e.g. 123456789012345" inputMode="numeric" autoComplete="off" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="manual-page-name">Display name (optional)</Label>
            <Input id="manual-page-name" value={displayName} onChange={(event) => setDisplayName(event.target.value)} placeholder="Defaults to the name Meta reports for the Page" />
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="manual-page-token">Page access token</Label>
            <Input
              id="manual-page-token"
              type="password"
              value={pageToken}
              onChange={(event) => setPageToken(event.target.value)}
              placeholder="Page access token (not a personal user token)"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
        </div>
        <label className="flex items-start gap-2 text-sm">
          <Checkbox checked={connectInstagram} onCheckedChange={(checked) => setConnectInstagram(checked === true)} aria-label="Also connect the linked Instagram Professional account" />
          <span>
            Also connect the linked Instagram Professional account, if Meta reports one for this Page (uses the same Page token — Instagram messaging
            here always runs through its linked Page).
          </span>
        </label>
        <p className="text-xs text-muted-foreground">
          The token is sent over this connection to the server only, verified, and stored encrypted. It is cleared from this form immediately on submit
          and is never shown again. Webhook health (this app subscribed to the Page) is verified separately from the credential — a webhook problem
          does not invalidate a working token.
        </p>
        <Button onClick={submit} disabled={pending || blocked || !pageId.trim() || !pageToken}>
          <Link2 className="size-4" /> Connect Page manually
        </Button>
      </div>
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
    <div className="border-t pt-4">
      <p className="text-sm font-medium">Connect a WhatsApp number (Cloud API)</p>
      <p className="mt-1 text-xs text-muted-foreground">
        WhatsApp uses the WhatsApp Cloud API, not the Facebook Login flow. From the Meta Business dashboard, create a
        permanent (system user) access token with <span className="font-mono text-xs">whatsapp_business_messaging</span> and <span className="font-mono text-xs">whatsapp_business_management</span>, and copy the
        WhatsApp Business Account id and the phone number id from WhatsApp Manager. The token is verified against the API and stored
        encrypted — it never reaches the browser again.
      </p>
      <div className="mt-3 space-y-3">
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
          Webhook delivery for WhatsApp additionally requires the callback URL and verify token (under “Advanced setup &amp; diagnostics” above) to be
          configured on the app’s <span className="font-medium">WhatsApp product</span> in the Meta Developer Dashboard, subscribed to the{' '}
          <span className="font-mono">messages</span> webhook field for this WABA. The in-app composer always attempts sends; WhatsApp itself decides
          whether a free-text reply is accepted, and approved templates remain available from the composer.
        </p>
        <Button onClick={submit} disabled={pending || !wabaId || !phoneNumberId || !displayName || !accessToken}>
          <Link2 className="size-4" /> Connect WhatsApp number
        </Button>
      </div>
    </div>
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
  const [testRecipient, setTestRecipient] = React.useState('');
  const [testTemplate, setTestTemplate] = React.useState('');
  const [testLanguage, setTestLanguage] = React.useState('en');
  const disconnected = account.status === 'DISCONNECTED';
  const businessIdApplies = account.platform !== 'WHATSAPP';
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
            {account.credentialsConfigured ? <>Credentials {account.credentialsMask}</> : 'No credentials stored'}
            {businessIdApplies ? (
              account.metaBusinessId ? (
                <> · Business ID {account.metaBusinessId}</>
              ) : (
                <span className="text-warning"> · Business ID not set</span>
              )
            ) : null}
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
            {!disconnected ? (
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
            ) : (
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button type="button" size="sm" variant="outline" className="h-8 px-2 text-xs text-destructive" disabled={pending}>
                    <Trash2 className="size-3.5" /> Remove from settings
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Remove “{account.displayName}” from settings?</AlertDialogTitle>
                    <AlertDialogDescription>
                      This only hides the disconnected account from this settings screen. Its captured conversations, messages and customer/order links
                      stay intact and visible in communication history. Reconnecting the same account later restores it here — nothing is deleted.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction
                      className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                      onClick={() =>
                        runAction(
                          () => removeMetaAccountAction({ accountId: account.id }),
                          'Account removed from settings. Its captured history is kept.',
                        )
                      }
                    >
                      Remove from settings
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            )}
          </div>
        ) : null}
      </div>

      <Collapsible>
        <CollapsibleTrigger className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground">
          Details &amp; settings <ChevronDown className="size-3.5" aria-hidden />
        </CollapsibleTrigger>
        <CollapsibleContent className="space-y-3">
          <p className="text-xs text-muted-foreground">
            {account.platform === 'INSTAGRAM' && account.facebookPageId ? <>Linked Page {account.facebookPageId} · </> : null}
            {account.lastVerifiedAt ? <>Credentials verified {formatDateTime(account.lastVerifiedAt)}</> : null}
            {account.lastVerifiedAt && account.webhookVerifiedAt ? ' · ' : null}
            {account.webhookVerifiedAt ? <>Webhooks verified {formatDateTime(account.webhookVerifiedAt)}</> : null}
          </p>

          {canManage && businessIdApplies ? (
            <form
              className="flex flex-wrap items-end gap-2"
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
                <p className="mt-1 text-xs text-muted-foreground">
                  Auto-discovered from Meta at connection when permitted (needs the <span className="font-mono">business_management</span> permission and
                  Page admin access). Set it here manually if Meta did not return it — it scopes “Open in Meta Inbox” to the right business.
                </p>
              </div>
              <Button type="submit" size="sm" variant="outline" className="h-8 px-2 text-xs" disabled={pending}>
                Save
              </Button>
            </form>
          ) : null}

          {canManage && account.platform === 'WHATSAPP' ? (
            <form
              className="flex flex-wrap items-end gap-2 border-t pt-3"
              onSubmit={(event) => {
                event.preventDefault();
                runAction(async () => {
                  const result = await sendWhatsAppTestMessageAction({
                    accountId: account.id,
                    recipientPhone: testRecipient.trim(),
                    templateName: testTemplate.trim(),
                    templateLanguage: testLanguage.trim() || 'en',
                  });
                  if (result.ok && result.data) {
                    toast.success(result.data.detail);
                    return undefined;
                  }
                  return result.ok ? { ok: true } : { ok: false, error: result.error };
                }, false);
              }}
            >
              <div className="min-w-0 flex-1 basis-48">
                <Label htmlFor={`wa-test-recipient-${account.id}`} className="text-xs">
                  Test recipient phone (with country code)
                </Label>
                <Input
                  id={`wa-test-recipient-${account.id}`}
                  value={testRecipient}
                  onChange={(event) => setTestRecipient(event.target.value)}
                  inputMode="tel"
                  placeholder="e.g. +8801XXXXXXXXX"
                  className="mt-1 h-8"
                />
              </div>
              <div className="min-w-0 flex-1 basis-40">
                <Label htmlFor={`wa-test-template-${account.id}`} className="text-xs">
                  Approved template name
                </Label>
                <Input
                  id={`wa-test-template-${account.id}`}
                  value={testTemplate}
                  onChange={(event) => setTestTemplate(event.target.value)}
                  placeholder="e.g. hello_world"
                  className="mt-1 h-8"
                />
              </div>
              <div className="w-20">
                <Label htmlFor={`wa-test-lang-${account.id}`} className="text-xs">
                  Language
                </Label>
                <Input id={`wa-test-lang-${account.id}`} value={testLanguage} onChange={(event) => setTestLanguage(event.target.value)} className="mt-1 h-8" />
              </div>
              <Button type="submit" size="sm" variant="outline" className="h-8 px-2 text-xs" disabled={pending || !testRecipient.trim() || !testTemplate.trim()}>
                Send test template
              </Button>
              <p className="w-full text-xs text-muted-foreground">
                Explicit operator test only — nothing is sent automatically when a number is connected or saved. Meta accepting the send is not proof of
                delivery; delivery/read receipts arrive via the WhatsApp webhook (see diagnostics under “Advanced setup &amp; diagnostics”).
              </p>
            </form>
          ) : null}
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
}
