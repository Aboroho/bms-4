'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { AlertTriangle, CheckCircle2, KeyRound, Trash2 } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { CopyButton } from '@/components/shared/copy-button';
import type { OAuthConfigurationView, ProviderCredentialView } from '../../shared';
import {
  clearProviderCredentialsAction,
  saveProviderCredentialsAction,
  testProviderCredentialsAction,
} from '../../server/actions';

/**
 * Super-Administrator platform credential forms, generated from each
 * provider's declarative field definitions. Secret fields are write-only:
 * the server never returns stored values, so a blank secret field means
 * "keep the saved value".
 */

/**
 * OAuth operator diagnostics (the exact redirect URI to register, its
 * source and any configuration problems). Server-computed from the same
 * resolver the OAuth flow uses; only ever rendered on this Super
 * Administrator page. Contains no credentials or tokens.
 */
function OAuthConfigSection({ config }: { config: OAuthConfigurationView }) {
  return (
    <div className="mt-4 rounded-lg border border-border bg-muted/40 p-3">
      <p className="text-sm font-medium">{config.title}</p>
      {config.valid && config.redirectUri ? (
        <div className="mt-2 space-y-2">
          <p className="text-xs text-muted-foreground">
            Authorized redirect URI (from {config.source ?? 'configuration'}): Google requires an
            exact match, so copy this URI rather than typing it.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded bg-background px-2 py-1 text-xs">{config.redirectUri}</code>
            <CopyButton value={config.redirectUri} label="Copy" className="shrink-0" />
          </div>
        </div>
      ) : (
        <div className="mt-2 space-y-2">
          <p className="flex items-start gap-1.5 text-sm text-destructive">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
            <span>OAuth cannot start until this is fixed:</span>
          </p>
          <ul className="list-inside list-disc space-y-1 text-sm text-destructive">
            {config.problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </div>
      )}
      {config.instructions.length > 0 ? (
        <ol className="mt-3 list-inside list-decimal space-y-1 text-xs text-muted-foreground">
          {config.instructions.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}

function ProviderCredentialCard({ view }: { view: ProviderCredentialView }) {
  const router = useRouter();
  const [values, setValues] = React.useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    for (const field of view.fields) initial[field.key] = field.secret ? '' : field.value ?? '';
    return initial;
  });
  const [fieldErrors, setFieldErrors] = React.useState<Record<string, string[]>>({});
  const [saving, setSaving] = React.useState(false);
  const [testing, setTesting] = React.useState(false);
  const [problems, setProblems] = React.useState<string[] | null>(null);
  const [confirmClear, setConfirmClear] = React.useState(false);

  const save = async () => {
    setSaving(true);
    setFieldErrors({});
    setProblems(null);
    try {
      const result = await saveProviderCredentialsAction({ provider: view.provider, values });
      if (!result.ok) {
        toast.error(result.error);
        if (result.fieldErrors) setFieldErrors(result.fieldErrors);
        return;
      }
      toast.success(`${view.providerName} credentials saved.`);
      router.refresh();
    } finally {
      setSaving(false);
    }
  };

  const test = async () => {
    setTesting(true);
    setProblems(null);
    try {
      const result = await testProviderCredentialsAction({ provider: view.provider });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      setProblems(result.data.problems);
      if (result.data.problems.length === 0) toast.success('Provider configuration is valid.');
      else toast.error('Provider configuration has problems.');
    } finally {
      setTesting(false);
    }
  };

  const clear = async () => {
    const result = await clearProviderCredentialsAction({ provider: view.provider });
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    toast.success(`${view.providerName} credentials cleared.`);
    setConfirmClear(false);
    router.refresh();
  };

  return (
    <section aria-labelledby={`creds-${view.provider}`} className="rounded-xl border border-border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 items-start gap-3">
          {view.logoPath ? (
            <span className="flex size-11 shrink-0 items-center justify-center rounded-lg border border-border bg-background p-1.5">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={view.logoPath} alt={`${view.providerName} logo`} className="size-full object-contain" />
            </span>
          ) : null}
          <div className="min-w-0">
            <h2 id={`creds-${view.provider}`} className="flex items-center gap-2 text-base font-semibold">
              <KeyRound className="size-4" /> {view.providerName}
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">{view.description}</p>
          </div>
        </div>
        <Badge variant={view.configured ? 'secondary' : 'outline'}>
          {view.unreadable ? 'Unreadable values' : view.configured ? 'Configured' : 'Not configured'}
        </Badge>
      </div>

      {view.unreadable ? (
        <p className="mt-3 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          Stored values cannot be decrypted with the server&rsquo;s encryption key. Save the credentials again to replace them.
        </p>
      ) : null}

      {view.oauthConfig ? <OAuthConfigSection config={view.oauthConfig} /> : null}

      <div className="mt-4 space-y-4">
        {view.fields.map((field) => {
          const id = `${view.provider}-${field.key}`;
          const errors = fieldErrors[field.key];
          return (
            <div key={field.key} className="space-y-1.5">
              <Label htmlFor={id}>
                {field.label}
                {field.required ? ' *' : ''}
                {field.secret && field.configured ? (
                  <Badge variant="secondary" className="ml-2">Saved</Badge>
                ) : null}
              </Label>
              <Input
                id={id}
                type={field.type === 'secret' ? 'password' : field.type === 'url' ? 'url' : 'text'}
                autoComplete={field.secret ? 'new-password' : 'off'}
                placeholder={field.secret && field.configured ? '•••••••• — leave blank to keep' : field.placeholder ?? ''}
                value={values[field.key] ?? ''}
                onChange={(event) => setValues((prev) => ({ ...prev, [field.key]: event.target.value }))}
              />
              {field.helpText ? <p className="text-xs text-muted-foreground">{field.helpText}</p> : null}
              {field.secret && field.configured ? (
                <p className="text-xs text-muted-foreground">A value is saved. Enter a new one only to rotate it.</p>
              ) : null}
              {errors?.map((message) => (
                <p key={message} className="text-sm text-destructive">{message}</p>
              ))}
            </div>
          );
        })}
      </div>

      {problems !== null ? (
        problems.length === 0 ? (
          <p className="mt-3 flex items-center gap-2 text-sm text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="size-4" /> Configuration is valid and complete.
          </p>
        ) : (
          <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-destructive">
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        )
      ) : null}

      <div className="mt-5 flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={saving} onClick={() => void save()}>
          {saving ? 'Saving…' : 'Save credentials'}
        </Button>
        <Button size="sm" variant="outline" disabled={testing} onClick={() => void test()}>
          Test configuration
        </Button>
        {confirmClear ? (
          <>
            <Button size="sm" variant="destructive" onClick={() => void clear()}>
              Confirm clear
            </Button>
            <Button size="sm" variant="outline" onClick={() => setConfirmClear(false)}>
              Cancel
            </Button>
          </>
        ) : (
          <Button size="sm" variant="outline" disabled={!view.configured && !view.unreadable} onClick={() => setConfirmClear(true)}>
            <Trash2 className="mr-1.5 size-4" /> Clear
          </Button>
        )}
        {view.updatedAt ? (
          <span className="text-xs text-muted-foreground">Last saved {new Date(view.updatedAt).toLocaleString()}</span>
        ) : null}
      </div>
    </section>
  );
}

export function IntegrationCredentialsManager({ views }: { views: ProviderCredentialView[] }) {
  return (
    <div className="space-y-4">
      <p className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
        Platform credentials belong to this BMS deployment and are shared by every connected account. They are encrypted
        at rest and are never shown again after saving — secret fields stay blank unless you are rotating them.
      </p>
      {views.map((view) => (
        <ProviderCredentialCard key={`${view.provider}-${view.updatedAt ?? 'none'}`} view={view} />
      ))}
      {views.length === 0 ? <p className="text-sm text-muted-foreground">No integration providers are registered.</p> : null}
    </div>
  );
}
