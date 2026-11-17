// SPDX-License-Identifier: AGPL-3.0-only
import { useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { ApiError } from '@cenacle/core/api';
import { Button } from '@cenacle/ui/components/button';
import { ConfirmDialog } from '@cenacle/ui/components/confirm-dialog';
import { InlineError } from '@cenacle/ui/components/error-state';
import { Input } from '@cenacle/ui/components/input';
import { Label } from '@cenacle/ui/components/label';
import { Skeleton } from '@cenacle/ui/components/skeleton';
import { copy } from '../assistants/token-form';
import {
  createOAuthApp,
  deleteOAuthApp,
  oauthAppsQuery,
  rotateOAuthAppSecret,
  updateOAuthApp,
  type OAuthApp,
  type OAuthAppInput,
} from '../oauth/oauth';

const areaClass =
  'rounded-lg border border-input bg-background px-3 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50';

/** What an app's form holds; a new app starts empty. */
function inputOf(app?: OAuthApp): OAuthAppInput {
  return {
    name: app?.name ?? '',
    description: app?.description ?? '',
    homepage_url: app?.homepage_url ?? '',
    redirect_uris: app?.redirect_uris ?? [],
    scopes: app?.scopes ?? ['read'],
    confidential: app?.confidential ?? true,
    disabled: app?.disabled ?? false,
  };
}

/** System console → Apps (ADR 0061): OAuth apps people may allow to act for them. */
export function OAuthAppsPanel() {
  const { t } = useTranslation();
  const id = useId();
  const queryClient = useQueryClient();
  const apps = useQuery(oauthAppsQuery);
  // undefined: no form; null: a new app; an app: editing it.
  const [editing, setEditing] = useState<OAuthApp | null | undefined>(undefined);
  const [secret, setSecret] = useState<{ app: string; secret: string } | null>(null);
  const [removing, setRemoving] = useState<OAuthApp | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: oauthAppsQuery.queryKey });
  const rotate = useMutation({
    mutationFn: (app: OAuthApp) => rotateOAuthAppSecret(app.id).then((r) => ({ app, r })),
    onSuccess: ({ app, r }) => setSecret({ app: app.name, secret: r.client_secret }),
    onError: () => toast.error(t('console.changeFailed')),
  });
  const toggle = useMutation({
    mutationFn: (app: OAuthApp) =>
      updateOAuthApp(app.id, { ...inputOf(app), disabled: !app.disabled }),
    onSuccess: () => refresh(),
    onError: () => toast.error(t('console.changeFailed')),
  });
  if (!apps.data) return <Skeleton className="h-40" />;

  return (
    <div className="flex flex-col gap-6">
      <p className="max-w-xl text-sm text-muted-foreground">
        {t('console.oauthApps.hint', {
          authorize: `${window.location.origin}/api/oauth/authorize`,
        })}
      </p>
      {secret && (
        <section
          aria-labelledby={`${id}-secret`}
          className="flex max-w-xl flex-col gap-2 rounded-[10px] border border-accent-brand/50 p-3"
        >
          <h3 id={`${id}-secret`} className="text-sm font-semibold">
            {t('console.oauthApps.secretTitle', { name: secret.app })}
          </h3>
          <p className="text-sm text-muted-foreground">{t('console.oauthApps.secretOnce')}</p>
          <div className="flex gap-2">
            <Input
              id={`${id}-secret-value`}
              aria-label={t('console.oauthApps.secret')}
              readOnly
              value={secret.secret}
              onFocus={(e) => e.target.select()}
            />
            <Button onClick={() => copy(secret.secret, t('tokens.copied'), `${id}-secret-value`)}>
              {t('tokens.copy')}
            </Button>
          </div>
          <Button variant="outline" className="self-start" onClick={() => setSecret(null)}>
            {t('tokens.done')}
          </Button>
        </section>
      )}
      {editing === undefined ? (
        <Button className="self-start" onClick={() => setEditing(null)}>
          {t('console.oauthApps.register')}
        </Button>
      ) : (
        <AppForm
          key={editing?.id ?? 'new'}
          app={editing ?? undefined}
          onDone={(made) => {
            setEditing(undefined);
            if (made?.client_secret) setSecret({ app: made.name, secret: made.client_secret });
            void refresh();
          }}
        />
      )}
      {apps.data.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('console.oauthApps.none')}</p>
      ) : (
        <ul className="divide-y rounded-[10px] border">
          {apps.data.map((app) => (
            <li key={app.id} className="flex flex-col gap-2 px-3 py-2.5 text-sm">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="font-medium">{app.name}</span>
                <span className="text-xs text-muted-foreground">
                  {app.confidential
                    ? t('console.oauthApps.confidential')
                    : t('console.oauthApps.public')}
                  {' · '}
                  {app.scopes.includes('write') ? t('tokens.readWrite') : t('tokens.readOnly')}
                  {' · '}
                  {t('console.oauthApps.people', { count: app.people })}
                  {app.disabled && ` · ${t('console.oauthApps.disabled')}`}
                </span>
              </div>
              <p className="font-mono text-xs break-all text-muted-foreground">
                {t('console.oauthApps.clientId')}: {app.id}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => setEditing(app)}>
                  {t('console.oauthApps.edit')}
                </Button>
                {app.confidential && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={rotate.isPending}
                    onClick={() => rotate.mutate(app)}
                  >
                    {t('console.oauthApps.newSecret')}
                  </Button>
                )}
                <Button size="sm" variant="outline" onClick={() => toggle.mutate(app)}>
                  {app.disabled ? t('glossary.enable') : t('glossary.disable')}
                </Button>
                <Button size="sm" variant="outline" onClick={() => setRemoving(app)}>
                  {t('glossary.delete')}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        severity="s3"
        title={t('console.oauthApps.removeTitle', { name: removing?.name ?? '' })}
        description={t('console.oauthApps.removeHint', { count: removing?.people ?? 0 })}
        confirmLabel={t('glossary.delete')}
        irreversible
        confirmationText={removing?.name}
        onConfirm={async () => {
          if (removing) await deleteOAuthApp(removing.id);
          setRemoving(null);
          await refresh();
        }}
      />
    </div>
  );
}

function AppForm({
  app,
  onDone,
}: {
  app?: OAuthApp;
  onDone: (made?: OAuthApp & { client_secret?: string }) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [input, setInput] = useState(() => inputOf(app));
  const [uris, setUris] = useState(input.redirect_uris.join('\n'));
  const save = useMutation({
    mutationFn: () => {
      const body = {
        ...input,
        redirect_uris: uris
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean),
      };
      return app ? updateOAuthApp(app.id, body) : createOAuthApp(body);
    },
    onSuccess: (made) => onDone(app ? undefined : made),
  });
  const set = (patch: Partial<OAuthAppInput>) => setInput((v) => ({ ...v, ...patch }));
  return (
    <form
      aria-labelledby={`${id}-title`}
      className="flex max-w-xl flex-col gap-3 rounded-[10px] border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <h3 id={`${id}-title`} className="text-sm font-semibold">
        {app
          ? t('console.oauthApps.editTitle', { name: app.name })
          : t('console.oauthApps.register')}
      </h3>
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-name`}>{t('console.oauthApps.name')}</Label>
        <Input
          id={`${id}-name`}
          required
          maxLength={80}
          value={input.name}
          onChange={(e) => set({ name: e.target.value })}
        />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-description`}>{t('console.oauthApps.description')}</Label>
        <Input
          id={`${id}-description`}
          maxLength={300}
          value={input.description}
          onChange={(e) => set({ description: e.target.value })}
        />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-home`}>{t('console.oauthApps.homepage')}</Label>
        <Input
          id={`${id}-home`}
          type="url"
          maxLength={2000}
          placeholder="https://"
          value={input.homepage_url}
          onChange={(e) => set({ homepage_url: e.target.value })}
        />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-uris`}>{t('console.oauthApps.redirects')}</Label>
        <textarea
          id={`${id}-uris`}
          rows={3}
          required
          className={areaClass}
          aria-describedby={`${id}-uris-hint`}
          value={uris}
          onChange={(e) => setUris(e.target.value)}
        />
        <p id={`${id}-uris-hint`} className="text-xs text-muted-foreground">
          {t('console.oauthApps.redirectsHint')}
        </p>
      </div>
      <fieldset className="grid gap-1">
        <legend className="mb-1 text-sm font-medium">{t('console.oauthApps.mayAsk')}</legend>
        <label data-target className="flex min-h-target items-center gap-2 text-sm">
          <input type="checkbox" checked disabled className="size-4" data-target-exempt />
          {t('tokens.scopes.read')}
        </label>
        <label data-target className="flex min-h-target items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="size-4"
            data-target-exempt
            checked={input.scopes.includes('write')}
            onChange={(e) => set({ scopes: e.target.checked ? ['read', 'write'] : ['read'] })}
          />
          {t('tokens.scopes.write')}
        </label>
      </fieldset>
      {!app && (
        <div className="flex min-h-target items-start gap-2.5 text-sm">
          <input
            id={`${id}-secret`}
            type="checkbox"
            className="mt-1 size-4"
            // Its label, beside it, is the larger target.
            data-target-exempt
            aria-describedby={`${id}-secret-hint`}
            checked={input.confidential}
            onChange={(e) => set({ confidential: e.target.checked })}
          />
          <div>
            <label htmlFor={`${id}-secret`} className="font-medium">
              {t('console.oauthApps.hasSecret')}
            </label>
            <p id={`${id}-secret-hint`} className="text-xs text-muted-foreground">
              {t('console.oauthApps.hasSecretHint')}
            </p>
          </div>
        </div>
      )}
      {save.isError && (
        <InlineError
          problem={save.error instanceof ApiError ? save.error.problem : { status: 500 }}
        />
      )}
      <div className="flex gap-2">
        <Button type="submit" disabled={save.isPending} aria-busy={save.isPending || undefined}>
          {app ? t('console.oauthApps.save') : t('console.oauthApps.registerSubmit')}
        </Button>
        <Button type="button" variant="outline" onClick={() => onDone()}>
          {t('console.oauthApps.cancel')}
        </Button>
      </div>
    </form>
  );
}
