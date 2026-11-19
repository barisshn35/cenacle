// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import { MessagesSquareIcon, Trash2Icon } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Button } from '@cenacle/ui/components/button';
import { showUndoToast } from '@cenacle/ui/components/undo-toast';
import { useIsMobile } from '@cenacle/ui/hooks/use-mobile';
import { useLayout } from '../../stores/layout';
import { dateLocale } from '../../i18n/time-format';
import { ChannelIcon } from '../chat/channel-icon';
import { scheduledQuery } from '../chat/commands';
import type { Channel } from '../chat/data';
import { ScheduledList } from '../chat/send-later';
import { plainText } from '../search/search';
import { BoardTabs } from '../shell/board';
import {
  discardDraft,
  draftsQuery,
  restoreDraft,
  type DraftItem,
  useWorkspaceDrafts,
} from './drafts';

/**
 * Drafts (G30): what was typed and not sent, in every channel and thread,
 * beside what is scheduled to go out later.
 */
export function DraftsView() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<'drafts' | 'scheduled'>('drafts');
  // Typed a moment ago in a channel: read again whenever the view opens.
  const drafts = useQuery({ ...draftsQuery, refetchOnMount: 'always' });
  const items = useWorkspaceDrafts(drafts.data);
  const scheduled = useQuery(scheduledQuery).data ?? [];
  const synced = !!drafts.data?.synced;
  const mobile = useIsMobile();
  const note =
    tab === 'drafts' && drafts.data ? t(synced ? 'drafts.syncedNote' : 'drafts.deviceNote') : '';
  const clock = new Intl.DateTimeFormat(dateLocale(i18n.language), { timeStyle: 'short' });
  const day = new Intl.DateTimeFormat(dateLocale(i18n.language), { dateStyle: 'medium' });
  const when = (ms: number) => {
    const d = new Date(ms);
    return d.toDateString() === new Date().toDateString() ? clock.format(d) : day.format(d);
  };

  const open = (d: DraftItem) => {
    void navigate({ to: '/c/$channelId', params: { channelId: d.channelId } });
    if (d.rootId) useLayout.getState().openThread({ channelId: d.channelId, rootId: d.rootId });
  };
  const remove = (d: DraftItem) => {
    discardDraft(queryClient, synced, d).then(
      () =>
        showUndoToast({
          message: t('drafts.deleted'),
          onUndo: () => restoreDraft(queryClient, synced, d),
        }),
      () => {
        toast.error(t('drafts.deleteFailed'));
        void queryClient.invalidateQueries({ queryKey: draftsQuery.queryKey });
      },
    );
  };

  const row = (d: DraftItem & { channel: Channel }) => {
    const where = d.channel.name;
    return (
      <li
        key={`${d.channelId}:${d.rootId ?? ''}`}
        data-testid="draft"
        className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-start sm:gap-4"
      >
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px]">
            <span className="flex min-w-0 items-center gap-1.5 font-semibold">
              <ChannelIcon channel={d.channel} className="size-4 shrink-0 text-muted-foreground" />
              <span className="truncate">{where}</span>
            </span>
            {d.rootId && (
              <span className="flex items-center gap-1 text-muted-foreground">
                <MessagesSquareIcon aria-hidden className="size-3.5" strokeWidth={1.75} />
                {t('drafts.inThread')}
              </span>
            )}
            <time
              dateTime={new Date(d.updatedAt).toISOString()}
              className="text-muted-foreground tabular-nums"
            >
              {when(d.updatedAt)}
            </time>
          </p>
          <button
            type="button"
            className="line-clamp-2 min-h-target w-full rounded-sm text-start text-[14px] break-words outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
            onClick={() => open(d)}
          >
            {plainText(d.body)}
          </button>
        </div>
        <span className="flex shrink-0 items-center gap-1.5">
          <Button
            size="sm"
            variant="outline"
            aria-label={t('drafts.openNamed', { channel: where })}
            onClick={() => open(d)}
          >
            {t('drafts.open')}
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={t('drafts.deleteNamed', { channel: where })}
            onClick={() => remove(d)}
          >
            <Trash2Icon strokeWidth={1.75} />
          </Button>
        </span>
      </li>
    );
  };

  return (
    <>
      <div className="max-sm:px-4">
        <BoardTabs
          label={t('home.drafts')}
          value={tab}
          onChange={setTab}
          tabs={[
            { key: 'drafts', label: t('drafts.tabs.drafts'), count: items.length },
            { key: 'scheduled', label: t('drafts.tabs.scheduled'), count: scheduled.length },
          ]}
          note={mobile ? undefined : note || undefined}
        />
      </div>
      <div role="tabpanel" aria-labelledby={`tab-${tab}`} className="max-sm:px-4">
        {tab === 'scheduled' ? (
          <ScheduledList inView />
        ) : items.length === 0 ? (
          <p role="status" className="py-8 text-center text-sm text-muted-foreground">
            {drafts.isPending ? '' : t('drafts.none')}
          </p>
        ) : (
          <ul className="flex max-w-[1000px] flex-col divide-y rounded-[10px] border border-rule-strong">
            {items.map(row)}
          </ul>
        )}
        {mobile && note && <p className="mt-3 text-xs text-muted-foreground">{note}</p>}
      </div>
    </>
  );
}
