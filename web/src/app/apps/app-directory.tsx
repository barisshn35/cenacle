// SPDX-License-Identifier: AGPL-3.0-only
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Button } from '@cenacle/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@cenacle/ui/components/dialog';
import { UserAvatar } from '../profile/avatar';
import { reloadChannels } from '../chat/data';
import { appsQuery, openAppConversation, type App } from './apps';

/** The workspace's apps: what each offers, and the way to its conversation. */
export function AppDirectory({
  workspaceId,
  open,
  onOpenChange,
}: {
  workspaceId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const apps = useQuery({ ...appsQuery(workspaceId), enabled: open }).data ?? [];
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const openApp = useMutation({
    mutationFn: (a: App) => openAppConversation(a.bot_id),
    onSuccess: async ({ channel_id }) => {
      await reloadChannels(queryClient);
      onOpenChange(false);
      void navigate({
        to: '/c/$channelId',
        params: { channelId: channel_id },
        search: { tab: undefined },
      });
    },
    onError: () => toast.error(t('apps.openFailed')),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90svh] grid-rows-[auto_minmax(0,1fr)] sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('apps.directoryTitle')}</DialogTitle>
          <DialogDescription>{t('apps.directoryHint')}</DialogDescription>
        </DialogHeader>
        <ul className="-mx-1 flex min-h-0 flex-col gap-1 overflow-y-auto px-1" data-testid="apps">
          {apps.map((a) => (
            <li
              key={a.bot_id}
              className="flex flex-col gap-2 rounded-lg border p-3 sm:flex-row sm:items-start"
            >
              <div className="flex min-w-0 flex-1 gap-3">
                <UserAvatar userId={a.user_id} name={a.name} size="sm" />
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{a.name}</p>
                  {a.description && (
                    <p className="text-sm text-muted-foreground">{a.description}</p>
                  )}
                  <dl className="mt-1.5 grid gap-1 text-xs">
                    {a.commands.length > 0 && (
                      <Offer label={t('apps.commands')}>
                        {a.commands.map((c) => `/${c.trigger}`).join(', ')}
                      </Offer>
                    )}
                    {a.message_actions.length > 0 && (
                      <Offer label={t('apps.messageActions')}>
                        {a.message_actions.map((x) => x.label).join(', ')}
                      </Offer>
                    )}
                    {a.link_domains.length > 0 && (
                      <Offer label={t('apps.linkDomains')}>{a.link_domains.join(', ')}</Offer>
                    )}
                    {a.views && <Offer label={t('apps.page')}>{t('apps.hasPage')}</Offer>}
                  </dl>
                </div>
              </div>
              <Button
                size="sm"
                variant="outline"
                className="self-start"
                disabled={openApp.isPending}
                aria-busy={
                  (openApp.isPending && openApp.variables?.bot_id === a.bot_id) || undefined
                }
                onClick={() => openApp.mutate(a)}
              >
                {t('apps.open', { app: a.name })}
              </Button>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}

function Offer({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-1.5">
      <dt className="shrink-0 text-muted-foreground">{label}:</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}
