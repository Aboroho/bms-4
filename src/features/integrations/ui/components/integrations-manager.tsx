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

type ServiceCatalogEntry = ProviderCatalogEntry['services'][number];

type ConnectTarget = {
  provider: ProviderCatalogEntry;
  service: ServiceCatalogEntry;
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

/** Brand logo in a consistent bordered tile. Paths come from the registered definitions. */
function BrandLogo({ src, alt, tileClassName }: { src: string; alt: string; tileClassName: string }) {
  if (!src) return null;
  return (
    <span className={`flex shrink-0 items-center justify-center rounded-lg border border-border bg-background ${tileClassName}`}>
      {/* Local static brand SVGs; next/image optimization is unnecessary (and global SVG config is out of scope). */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt={alt} className="size-full object-contain" loading="lazy" decoding="async" />
    </span>
  );
}

export function IntegrationsManager({ providers, connections, manageableStores, canManageBusiness, activeStoreId, notice }: Props) {
  const router = useRouter();
  const [connectTarget, setConnectTarget] = React.useState<ConnectTarget | null>(null);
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

  const canConnectAnywhere = canManageBusiness || manageableStores.length > 0;

  const openConnect = (provider: ProviderCatalogEntry, service: ServiceCatalogEntry) => {
    setConnectTarget({ provider, service });
    // Default to the widest scope the user may manage; fall back to store scope.
    setScope(canManageBusiness ? 'BUSINESS' : 'STORE');
    setStoreId(
      activeStoreId && manageableStores.some((s) => s.id === activeStoreId)
        ? activeStoreId
        : (manageableStores[0]?.id ?? ''),
    );
  };

  const startConnect = async () => {
    if (!connectTarget) return;
    setStarting(true);
    try {
      const result =
        scope === 'BUSINESS'
          ? await beginBusinessConnectAction({ provider: connectTarget.provider.id, serviceId: connectTarget.service.id })
          : await beginStoreConnectAction({ provider: connectTarget.provider.id, serviceId: connectTarget.service.id, storeId });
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

  const connectionsFor = (providerId: string, serviceId: string) =>
    connections.filter((c) => c.provider === providerId && c.serviceId === serviceId);

  const renderConnection = (connection: ConnectionView) => {
    const status = STATUS_STYLES[connection.status];
    const manageable = canManage(connection);
    const busy = busyId === connection.id;
    const disconnected = connection.status === 'DISCONNECTED';
    return (
      <div key={connection.id} className="min-w-0 rounded-xl border border-border bg-card p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 items-start gap-2.5">
            <BrandLogo src={connection.serviceLogoPath} alt={`${connection.serviceName} logo`} tileClassName="size-9 p-1" />
            <div className="min-w-0">
              <p className="truncate font-medium">{connection.displayName}</p>
              <p className="truncate text-sm text-muted-foreground">
                {connection.serviceName} · {connection.providerName}
                {connection.email ? ` · ${connection.email}` : ''}
              </p>
            </div>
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
        {manageable ? (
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
            ) : disconnected ? (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void runConnectionAction(connection, 'reauthorize')}>
                <RefreshCw className="mr-1.5 size-4" /> Reauthorize
              </Button>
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

  const renderServiceConnections = (provider: ProviderCatalogEntry, service: ServiceCatalogEntry) => {
    const serviceConnections = connectionsFor(provider.id, service.id);
    if (serviceConnections.length === 0) return null;
    const business = serviceConnections.filter((c) => c.scopeType === 'BUSINESS');
    const storeScoped = serviceConnections.filter((c) => c.scopeType === 'STORE');
    const headingId = `connected-${provider.id}-${service.id}`;
    return (
      <section key={`${provider.id}-${service.id}`} aria-labelledby={headingId} className="min-w-0">
        <div className="mb-2 flex items-center gap-2.5">
          <BrandLogo src={service.logoPath} alt={`${service.name} logo`} tileClassName="size-8 p-1" />
          <h3 id={headingId} className="text-sm font-semibold">
            {service.name}
            <span className="ml-2 font-normal text-muted-foreground">{provider.name}</span>
          </h3>
        </div>
        {business.length > 0 ? (
          <div className="mb-3">
            <h4 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">Business connections</h4>
            <div className="grid min-w-0 gap-3 lg:grid-cols-2">{business.map(renderConnection)}</div>
          </div>
        ) : null}
        {storeScoped.length > 0 ? (
          <div>
            <h4 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">Store connections</h4>
            <div className="grid min-w-0 gap-3 lg:grid-cols-2">{storeScoped.map(renderConnection)}</div>
          </div>
        ) : null}
      </section>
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

      <section aria-labelledby="available-integrations" className="min-w-0">
        <h2 id="available-integrations" className="mb-3 text-base font-semibold">Available integrations</h2>
        {providers.length === 0 ? (
          <p className="text-sm text-muted-foreground">No integration providers are registered.</p>
        ) : (
          <div className="space-y-6">
            {providers.map((provider) => (
              <div key={provider.id} className="min-w-0">
                <div className="mb-3 flex flex-wrap items-center gap-3">
                  <BrandLogo src={provider.logoPath} alt={`${provider.name} logo`} tileClassName="size-10 p-1.5" />
                  <div className="min-w-0 flex-1">
                    <h3 className="font-semibold">{provider.name}</h3>
                    <p className="text-sm text-muted-foreground">{provider.description}</p>
                  </div>
                  {provider.configured ? (
                    <Badge variant="secondary">Platform configured</Badge>
                  ) : (
                    <Badge variant="outline">Not configured</Badge>
                  )}
                </div>
                <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                  {provider.services.map((service) => {
                    const serviceConnections = connectionsFor(provider.id, service.id);
                    const activeCount = serviceConnections.filter((c) => c.status !== 'DISCONNECTED').length;
                    const connectable = provider.configured && provider.supportsOAuth && canConnectAnywhere;
                    return (
                      <div key={service.id} className="flex min-w-0 flex-col rounded-xl border border-border bg-card p-4">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex min-w-0 items-start gap-2.5">
                            <BrandLogo src={service.logoPath} alt={`${service.name} logo`} tileClassName="size-11 p-1.5" />
                            <div className="min-w-0">
                              <p className="truncate font-medium">{service.name}</p>
                              <p className="text-xs text-muted-foreground">{provider.name}</p>
                            </div>
                          </div>
                          {activeCount > 0 ? (
                            <Badge variant="secondary">
                              {activeCount} connected account{activeCount === 1 ? '' : 's'}
                            </Badge>
                          ) : (
                            <Badge variant="outline">Not connected</Badge>
                          )}
                        </div>
                        <p className="mt-2 text-sm text-muted-foreground">{service.description}</p>
                        <div className="mt-3 space-y-1 text-xs text-muted-foreground">
                          <p className={canManageBusiness ? '' : 'opacity-60'}>
                            <Building2 className="mr-1 inline size-3.5 align-[-2px]" />
                            Business-wide{canManageBusiness ? ' — available to every store' : ' — no permission'}
                          </p>
                          <p className={manageableStores.length > 0 ? '' : 'opacity-60'}>
                            <Store className="mr-1 inline size-3.5 align-[-2px]" />
                            Specific store{manageableStores.length > 0 ? ' — only in a store you manage' : ' — no permission'}
                          </p>
                        </div>
                        {!provider.configured ? (
                          <p className="mt-2 text-xs text-muted-foreground">
                            Waiting for a Super Administrator to save the {provider.name} platform credentials.
                          </p>
                        ) : null}
                        <div className="mt-4 flex-1" />
                        <Button
                          size="sm"
                          className="self-start"
                          disabled={!connectable}
                          title={connectable ? undefined : !provider.configured ? 'Platform credentials are not saved yet' : 'You do not have permission to connect accounts'}
                          onClick={() => openConnect(provider, service)}
                        >
                          <PlugZap className="mr-1.5 size-4" /> Connect {service.name}
                        </Button>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section aria-labelledby="connected-accounts" className="min-w-0">
        <h2 id="connected-accounts" className="mb-3 text-base font-semibold">Connected accounts</h2>
        {connections.length === 0 ? (
          <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border px-4 py-10 text-center">
            <PlugZap className="size-6 text-muted-foreground" />
            <p className="font-medium">No connected accounts yet</p>
            <p className="max-w-sm text-sm text-muted-foreground">
              Connect a service above to link an external account. Drive and Sheets are connected separately.
            </p>
          </div>
        ) : (
          <div className="space-y-6">
            {providers.map((provider) =>
              provider.services.map((service) => renderServiceConnections(provider, service)),
            )}
            {/* Connections whose provider/service is no longer in the catalog still render. */}
            {connections
              .filter((c) => !providers.some((p) => p.id === c.provider && p.services.some((s) => s.id === c.serviceId)))
              .map(renderConnection)}
          </div>
        )}
      </section>

      <Dialog open={connectTarget !== null} onOpenChange={(open) => !open && setConnectTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {connectTarget ? `Connect ${connectTarget.service.name}` : 'Connect account'}
            </DialogTitle>
            <DialogDescription>
              {connectTarget
                ? `You will be redirected to ${connectTarget.provider.name} to authorize only ${connectTarget.service.name} for one account.`
                : ''}
            </DialogDescription>
          </DialogHeader>
          {connectTarget ? (
            <div className="flex items-center gap-3 rounded-lg border border-border bg-muted/40 p-3">
              <BrandLogo src={connectTarget.service.logoPath} alt={`${connectTarget.service.name} logo`} tileClassName="size-10 p-1.5" />
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{connectTarget.service.name}</p>
                <p className="truncate text-xs text-muted-foreground">
                  via {connectTarget.provider.name} · {connectTarget.service.description}
                </p>
              </div>
            </div>
          ) : null}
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
          <DialogFooter>
            <Button variant="outline" onClick={() => setConnectTarget(null)}>Cancel</Button>
            <Button
              disabled={
                starting ||
                !connectTarget?.provider.configured ||
                !connectTarget?.provider.supportsOAuth ||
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
