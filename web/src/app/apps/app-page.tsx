// SPDX-License-Identifier: AGPL-3.0-only
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCwIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '@cenacle/core/api';
import { Button } from '@cenacle/ui/components/button';
import { ErrorState } from '@cenacle/ui/components/error-state';
import { Skeleton } from '@cenacle/ui/components/skeleton';
import { useSession } from '../auth/session';
import { Attachments } from '../chat/attachments';
import { showResult, type Result } from '../chat/interactions-state';
import { MessageBody } from '../chat/markdown/message-body';
import { openAppView, type AppView } from './apps';

/**
 * An app's page: its home in the conversation with it, or a channel tab.
 * The app draws it for this person when it opens; its buttons ask the app,
 * whose answer can replace the page.
 */
export function AppPage({ channelId, tabId }: { channelId: string; tabId?: string }) {
  const { t } = useTranslation();
  const self = useSession().user.id;
  const queryClient = useQueryClient();
  const key = ['app-view', channelId, tabId ?? 'home'];
  const view = useQuery({
    queryKey: key,
    queryFn: () => openAppView(channelId, tabId),
    // Drawn per opening: not shared, not refreshed behind the person's back.
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const onResult = (r: Result) => {
    if (r.view) queryClient.setQueryData<AppView>(key, r.view);
    showResult(r);
  };

  return (
    <section
      aria-label={view.data ? t('apps.pageOf', { app: view.data.app_name }) : t('apps.page')}
      className="min-h-0 flex-1 overflow-y-auto"
      data-testid="app-page"
    >
      <div className="mx-auto flex max-w-3xl flex-col gap-3 px-4 py-5">
        {view.isPending ? (
          <div role="status" aria-label={t('apps.loading')} className="flex flex-col gap-2">
            <Skeleton className="h-5 w-2/3" />
            <Skeleton className="h-20 w-full" />
          </div>
        ) : view.isError ? (
          <ErrorState
            title={
              view.error instanceof ApiError && view.error.problem.code === 'no_app'
                ? t('apps.noPage')
                : t('interactions.failed')
            }
            problem={view.error instanceof ApiError ? view.error.problem : { status: 500 }}
            actions={<Button onClick={() => void view.refetch()}>{t('ui:errors.retry')}</Button>}
          />
        ) : (
          <>
            <div className="flex items-start justify-between gap-3">
              <p className="text-xs text-muted-foreground">
                {t('apps.drawnBy', { app: view.data.app_name })}
              </p>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void view.refetch()}
                disabled={view.isFetching}
                aria-busy={view.isFetching || undefined}
              >
                <RefreshCwIcon strokeWidth={1.75} />
                {t('apps.refresh')}
              </Button>
            </div>
            {view.data.text && <MessageBody body={view.data.text} mentions={[]} selfId={self} />}
            <Attachments
              items={view.data.attachments}
              selfId={self}
              view={{ id: view.data.id, onResult }}
            />
          </>
        )}
      </div>
    </section>
  );
}
