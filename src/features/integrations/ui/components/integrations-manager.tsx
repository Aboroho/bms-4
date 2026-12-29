'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  PlugZap,
  RefreshCw,
  Store,
  Unplug,
} from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import type { ConnectionView, ManageableStoreOption, ProviderCatalogEntry } from '../../shared';
import {
  beginBusinessConnectAction,
  beginReauthorizeAction,
  beginStoreConnectAction,
  disconnectIntegrationConnectionAction,
  testIntegrationConnectionAction,
} from '../../server/actions';

export type IntegrationsNotice = { kind: 'connected' } | { kind: 'error'; message: string } | null;

type Props = {
  providers: ProviderCatalogEntry[];
  connections: ConnectionView[];
  manageableStores: ManageableStoreOption[];
  canManageBusiness: boolean;
  activeStoreId: string | null;
  notice: IntegrationsNotice;
};

const STATUS_STYLES: Record<ConnectionView['status'], { label: string; className: string }> = {
  ACTIVE: { label: 'Connected', className: 'bg-emerald-600 text-white' },
  ERROR: { label: 'Error', className: 'bg-destructive text-destructive-foreground' },
  REVOKED: { label: 'Revoked', className: 'bg-destructive text-destructive-foreground' },
  DISCONNECTED: { label: 'Disconnected', className: 'bg-muted text-muted-foreground' },
};

function formatWhen(iso: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString();
}

export function IntegrationsManager({ providers, connections, manageableStores, canManageBusiness, activeStoreId, notice }: Props) {
  const router = useRouter();
  const [connectOpen, setConnectOpen] = React.useState(false);
  const [providerId, setProviderId] = React.useState(providers[0]?.id ?? '');
  const [scope, setScope] = React.useState<'BUSINESS' | 'STORE'>('BUSINESS');
  const [storeId, setStoreId] = React.useState<string>(() => {
    if (activeStoreId && manageableStores.some((s) => s.id === activeStoreId)) return activeStoreId;
    return manageableStores[0]?.id ?? '';
  });
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [confirmDisconnectId, setConfirmDisconnectId] = React.useState<string | null>(null);
  const [starting, setStarting] = React.useState(false);

  const canManage = (connection: ConnectionView) =>
    connection.scopeType === 'BUSINESS'
      ? canManageBusiness
      : connection.storeId !== null && manageableStores.some((s) => s.id === connection.storeId);

  const startConnect = async () => {
    setStarting(true);
    try {
      const result =
        scope === 'BUSINESS'
          ? await beginBusinessConnectAction({ provider: providerId })
          : await beginStoreConnectAction({ provider: providerId, storeId });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      window.location.href = result.data.authorizeUrl;
    } finally {
      setStarting(false);
    }
  };

  const runConnectionAction = async (connection: ConnectionView, action: 'test' | 'disconnect' | 'reauthorize') => {
    setBusyId(connection.id);
    try {
      if (action === 'reauthorize') {
        const result = await beginReauthorizeAction({ connectionId: connection.id });
        if (!result.ok) {
          toast.error(result.error);
          return;
        }
        window.location.href = result.data.authorizeUrl;
        return;
      }
      const result =
        action === 'test'
          ? await testIntegrationConnectionAction({ connectionId: connection.id })
          : await disconnectIntegrationConnectionAction({ connectionId: connection.id });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(action === 'test' ? 'Connection verified.' : 'Connection disconnected.');
      setConfirmDisconnectId(null);
      router.refresh();
    } finally {
      setBusyId(null);
    }
  };

  const businessConnections = connections.filter((c) => c.scopeType === 'BUSINESS');
  const storeConnections = connections.filter((c) => c.scopeType === 'STORE');
  const selectedProvider = providers.find((p) => p.id === providerId);

  const renderConnection = (connection: ConnectionView) => {
    const status = STATUS_STYLES[connection.status];
    const manageable = canManage(connection);
    const busy = busyId === connection.id;
    return (
      <div key={connection.id} className="rounded-xl border border-border bg-card p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="truncate font-medium">{connection.displayName}</p>
            <p className="truncate text-sm text-muted-foreground">
              {connection.providerName}
              {connection.email ? ` · ${connection.email}` : ''}
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <Badge variant="outline">
              {connection.scopeType === 'BUSINESS' ? (
                <>
                  <Building2 className="mr-1 size-3.5" /> Business
                </>
              ) : (
                <>
                  <Store className="mr-1 size-3.5" /> {connection.storeName ?? 'Store'}
                </>
              )}
            </Badge>
            <Badge className={status.className}>{status.label}</Badge>
          </div>
        </div>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {connection.services.map((service) => (
            <Badge key={service.id} variant="secondary">{service.name}</Badge>
          ))}
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          Connected {formatWhen(connection.connectedAt)}
          {connection.lastVerifiedAt ? ` · Last verified ${formatWhen(connection.lastVerifiedAt)}` : ''}
        </p>
        {connection.lastError ? (
          <p className="mt-1 flex items-start gap-1.5 text-sm text-destructive">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
            <span>{connection.lastError}</span>
          </p>
        ) : null}
        {manageable && connection.status !== 'DISCONNECTED' ? (
          <div className="mt-3 flex flex-wrap gap-2">
            {confirmDisconnectId === connection.id ? (
              <>
                <Button size="sm" variant="destructive" disabled={busy} onClick={() => void runConnectionAction(connection, 'disconnect')}>
                  Confirm disconnect
                </Button>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirmDisconnectId(null)}>
                  Cancel
                </Button>
              </>
            ) : (
              <>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => void runConnectionAction(connection, 'test')}>
                  <CheckCircle2 className="mr-1.5 size-4" /> Test
                </Button>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => void runConnectionAction(connection, 'reauthorize')}>
                  <RefreshCw className="mr-1.5 size-4" /> Reauthorize
                </Button>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirmDisconnectId(connection.id)}>
                  <Unplug className="mr-1.5 size-4" /> Disconnect
                </Button>
              </>
            )}
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <div className="space-y-8">
      {notice?.kind === 'connected' ? (
        <p className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-100">
          <CheckCircle2 className="size-4 shrink-0" /> Account connected successfully.
        </p>
      ) : null}
      {notice?.kind === 'error' ? (
        <p className="flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          <AlertTriangle className="size-4 shrink-0" /> {notice.message}
        </p>
      ) : null}

      <section aria-labelledby="available-providers">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 id="available-providers" className="text-base font-semibold">Available providers</h2>
          <Button
            size="sm"
            disabled={providers.length === 0 || (!canManageBusiness && manageableStores.length === 0)}
            onClick={() => setConnectOpen(true)}
          >
            <PlugZap className="mr-1.5 size-4" /> Connect account
          </Button>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {providers.map((provider) => (
            <div key={provider.id} className="rounded-xl border border-border bg-card p-4">
              <div className="flex items-center justify-between gap-2">
                <p className="font-medium">{provider.name}</p>
                {provider.configured ? (
                  <Badge variant="secondary">Platform configured</Badge>
                ) : (
                  <Badge variant="outline">Not configured</Badge>
                )}
              </div>
              <p className="mt-1 text-sm text-muted-foreground">{provider.description}</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {provider.services.map((service) => (
                  <Badge key={service.id} variant="outline">{service.name}</Badge>
                ))}
              </div>
              {!provider.configured ? (
                <p className="mt-2 text-xs text-muted-foreground">
                  A Super Administrator must save this provider&rsquo;s platform credentials before accounts can connect.
                </p>
              ) : null}
            </div>
          ))}
          {providers.length === 0 ? <p className="text-sm text-muted-foreground">No integration providers are registered.</p> : null}
        </div>
      </section>

      <section aria-labelledby="business-connections">
        <h2 id="business-connections" className="mb-3 text-base font-semibold">Business connections</h2>
        {businessConnections.length > 0 ? (
          <div className="grid gap-3">{businessConnections.map(renderConnection)}</div>
        ) : (
          <p className="text-sm text-muted-foreground">No business-wide connections visible to you.</p>
        )}
      </section>

      <section aria-labelledby="store-connections">
        <h2 id="store-connections" className="mb-3 text-base font-semibold">Store connections</h2>
        {storeConnections.length > 0 ? (
          <div className="grid gap-3">{storeConnections.map(renderConnection)}</div>
        ) : (
          <p className="text-sm text-muted-foreground">No store-scoped connections visible to you.</p>
        )}
      </section>

      <Dialog open={connectOpen} onOpenChange={setConnectOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Connect an external account</DialogTitle>
            <DialogDescription>
              Choose the provider and whether the connection is available business-wide or only in one store.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="integration-provider">Provider</Label>
              <Select value={providerId} onValueChange={setProviderId}>
                <SelectTrigger id="integration-provider">
                  <SelectValue placeholder="Choose a provider" />
                </SelectTrigger>
                <SelectContent>
                  {providers.map((provider) => (
                    <SelectItem key={provider.id} value={provider.id} disabled={!provider.configured || !provider.supportsOAuth}>
                      {provider.name}
                      {!provider.configured ? ' (not configured)' : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {selectedProvider && !selectedProvider.configured ? (
                <p className="text-xs text-muted-foreground">Platform credentials must be saved by a Super Administrator first.</p>
              ) : null}
            </div>
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Connection scope</legend>
              <label className="flex items-start gap-2 rounded-lg border border-border p-3">
                <input
                  type="radio"
                  name="integration-scope"
                  className="mt-1"
                  checked={scope === 'BUSINESS'}
                  disabled={!canManageBusiness}
                  onChange={() => setScope('BUSINESS')}
                />
                <span>
                  <span className="flex items-center gap-1.5 text-sm font-medium">
                    <Building2 className="size-4" /> Business-wide
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    Available to every store. Requires the business integration management permission.
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-2 rounded-lg border border-border p-3">
                <input
                  type="radio"
                  name="integration-scope"
                  className="mt-1"
                  checked={scope === 'STORE'}
                  disabled={manageableStores.length === 0}
                  onChange={() => setScope('STORE')}
                />
                <span className="flex-1">
                  <span className="flex items-center gap-1.5 text-sm font-medium">
                    <Store className="size-4" /> Specific store
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    Only usable in the selected store, where you hold the store integration management permission.
                  </span>
                  {scope === 'STORE' ? (
                    <Select value={storeId} onValueChange={setStoreId}>
                      <SelectTrigger className="mt-2" aria-label="Store">
                        <SelectValue placeholder="Choose a store" />
                      </SelectTrigger>
                      <SelectContent>
                        {manageableStores.map((store) => (
                          <SelectItem key={store.id} value={store.id}>{store.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : null}
                </span>
              </label>
            </fieldset>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConnectOpen(false)}>Cancel</Button>
            <Button
              disabled={
                starting ||
                !selectedProvider?.configured ||
                !selectedProvider?.supportsOAuth ||
                (scope === 'BUSINESS' && !canManageBusiness) ||
                (scope === 'STORE' && !storeId)
              }
              onClick={() => void startConnect()}
            >
              Continue to provider
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
