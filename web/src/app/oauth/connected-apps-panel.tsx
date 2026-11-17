// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Button } from '@cenacle/ui/components/button';
import { ConfirmDialog } from '@cenacle/ui/components/confirm-dialog';
import { Skeleton } from '@cenacle/ui/components/skeleton';
import { dateLocale } from '../../i18n/time-format';
import { authorizedAppsQuery, disconnectApp, type AuthorizedApp } from './oauth';

/** Settings → Connected apps (ADR 0061): apps the person allowed to act for them. */
export function ConnectedAppsPanel() {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const apps = useQuery(authorizedAppsQuery);
  const [leaving, setLeaving] = useState<AuthorizedApp | null>(null);
  if (!apps.data) return <Skeleton className="mt-4 h-40" />;
  const when = new Intl.DateTimeFormat(dateLocale(i18n.language), { dateStyle: 'medium' });
  return (
    <div className="flex flex-col gap-4 pt-4">
      <p className="text-sm text-muted-foreground">{t('oauth.connected.hint')}</p>
      {apps.data.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('oauth.connected.none')}</p>
      ) : (
        <ul className="divide-y rounded-[10px] border">
          {apps.data.map((app) => (
            <li key={app.id} className="flex flex-wrap items-center gap-3 px-3 py-2 text-sm">
              <div className="min-w-0 flex-1">
                <p className="font-medium">{app.name}</p>
                <p className="text-xs text-muted-foreground">
                  {app.scopes.includes('write') ? t('tokens.readWrite') : t('tokens.readOnly')}
                  {' · '}
                  {t('oauth.connected.since', { date: when.format(new Date(app.created_at)) })}
                  {' · '}
                  {app.last_used_at
                    ? t('tokens.used', { date: when.format(new Date(app.last_used_at)) })
                    : t('tokens.notUsed')}
                </p>
              </div>
              <Button size="sm" variant="outline" onClick={() => setLeaving(app)}>
                {t('oauth.connected.disconnect')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={leaving !== null}
        onOpenChange={(open) => !open && setLeaving(null)}
        severity="s2"
        title={t('oauth.connected.disconnectTitle', { name: leaving?.name ?? '' })}
        description={t('oauth.connected.disconnectHint')}
        confirmLabel={t('oauth.connected.disconnect')}
        onConfirm={async () => {
          if (leaving) await disconnectApp(leaving.id);
          setLeaving(null);
          await queryClient.invalidateQueries({ queryKey: authorizedAppsQuery.queryKey });
        }}
      />
    </div>
  );
}
