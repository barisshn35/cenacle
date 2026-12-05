// SPDX-License-Identifier: AGPL-3.0-only
import { SummarizeButton } from '../ai/ai-ui';
import { ChevronDownIcon, PanelRightIcon, SearchIcon } from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearch } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { Button } from '@cenacle/ui/components/button';
import { SidebarTrigger } from '@cenacle/ui/components/sidebar';
import { Logo } from '@cenacle/ui/brand';
import { useLayout } from '../../stores/layout';
import { useActiveChannel } from '../chat/active-channel';
import { useChannelKind } from '../chat/channel-kind';
import { ArchivedNotice, ChannelSettingsDialog } from '../chat/channel-settings';
import { Composer } from '../chat/composer';
import { channelsQuery, isConversation, membersQuery, type Channel } from '../chat/data';
import { NotMember } from '../chat/not-member';
import { usePermalink } from '../chat/permalink';
import { useActiveWorkspace } from '../chat/active-workspace';
import { isFuture } from '../community/community';
import { ForumView } from '../community/forum';
import { useQuickSwitcher } from '../chat/quick-switcher-state';
import { MessageList } from '../chat/message-list';
import { stopPicking, usePicking } from '../chat/message-select';
import { PickBar } from '../chat/pick-bar';
import { AwayNotice } from '../profile/away';
import { ChannelTabs, HOME_TAB } from '../collab/channel-tabs';
import { AppPage } from '../apps/app-page';
import { tabsQuery } from '../collab/collab';
import { ListView } from '../collab/list-view';
import { GovernanceChip } from '../compliance/classification';
import { UnlockPanel } from '../compliance/encrypted';
import { useCanWrite } from '../compliance/e2e';
import { useMLSChannel } from '../e2e/use-mls-channel';
import { dateLocale } from '../../i18n/time-format';
import { usePageTitle } from './use-page-title';
import { CallAction, ChannelCallBar } from '../calls/channel-call';
import { PlanMeetingAction } from '../meetings/plan-action';

// Canvases bring the shared-document code; loaded when one is opened.
const CanvasView = lazy(() =>
  import('../collab/canvas-view').then((m) => ({ default: m.CanvasView })),
);

/** Header buttons that open a panel: Brass while their panel is open. */
const HEADER_TOGGLE =
  'text-muted-foreground aria-pressed:bg-[color-mix(in_oklab,var(--accent-brand)_14%,transparent)] aria-pressed:text-accent-brand';

export function ChannelView({ mobile = false }: { mobile?: boolean }) {
  const { t } = useTranslation();
  const { id, channel } = useActiveChannel();
  const picking = usePicking((s) => s.channelId !== null && s.channelId === id);
  // Moving to another channel ends picking in this one.
  useEffect(() => {
    if (usePicking.getState().channelId !== id) stopPicking();
  }, [id]);
  const detailsOpen = useLayout((s) => s.detailsOpen);
  const rightView = useLayout((s) => s.rightView);
  const show = useLayout((s) => s.show);
  const setDetailsOpen = useLayout((s) => s.setDetailsOpen);
  const showing = (view: typeof rightView) => detailsOpen && rightView === view;
  const toggle = (view: typeof rightView) => (showing(view) ? setDetailsOpen(false) : show(view));
  const name = channel?.name ?? '';
  const [settingsOpen, setSettingsOpen] = useState(false);
  const channelsLoaded = useQuery(channelsQuery).isSuccess;
  const { workspace } = useActiveWorkspace();
  usePageTitle(name, workspace?.name);
  usePermalink(channel ? id : undefined);
  const { tab: tabId, page } = useSearch({ strict: false }) as { tab?: string; page?: string };
  const tabs = useQuery({ ...tabsQuery(id ?? ''), enabled: !!channel && !!tabId });
  const tab = tabId ? tabs.data?.find((x) => x.id === tabId) : undefined;
  const canWrite = useCanWrite(channel);
  useMLSChannel(channel);

  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="flex h-full min-w-0 flex-col bg-background outline-none"
      aria-labelledby="channel-title"
    >
      {/* The room's actions sit quietly at the top end; its title is centred
          under them, a room one enters (ADR 0073). */}
      <header className="shrink-0 px-4 pt-2 max-sm:px-2">
        <div className="flex min-h-10 items-center gap-1">
          {mobile && (
            <>
              <SidebarTrigger />
              <Logo variant="icon" size={24} />
            </>
          )}
          <div className="flex-1" />
          {id && channel && !channel.encrypted && <SummarizeButton channelId={id} />}
          {channel && <PlanMeetingAction channel={channel} />}
          {channel && <CallAction channel={channel} />}
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('search.open')}
            aria-keyshortcuts="Control+Shift+F Meta+Shift+F"
            aria-pressed={showing('search')}
            className={HEADER_TOGGLE}
            onClick={() => toggle('search')}
          >
            <SearchIcon strokeWidth={1.75} />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('shell.toggleDetails')}
            aria-pressed={showing('details')}
            className={HEADER_TOGGLE}
            onClick={() => toggle('details')}
          >
            <PanelRightIcon strokeWidth={1.75} />
          </Button>
        </div>
        <div
          key={id}
          className="room-title mx-auto flex max-w-[700px] min-w-0 flex-col items-center px-2 pb-1 text-center"
        >
          <h1
            id="channel-title"
            className="max-w-full font-display text-[46px] leading-[1.08] font-semibold tracking-[-0.01em] text-display max-sm:text-[28px] [@media(max-height:760px)]:text-[34px]"
          >
            {channel && !isConversation(channel) ? (
              // The channel's name opens its settings: details, members and roles,
              // notifications.
              <button
                type="button"
                className="inline-flex max-w-full min-h-target items-center gap-1.5 rounded-md px-1 outline-none hover:bg-muted/70 focus-visible:ring-3 focus-visible:ring-ring/50"
                aria-haspopup="dialog"
                title={t('channels.settingsWindow')}
                onClick={() => setSettingsOpen(true)}
              >
                <span className="truncate pb-1">{name}</span>
                <ChevronDownIcon
                  aria-hidden
                  className="size-5 shrink-0 text-muted-foreground max-sm:size-4"
                  strokeWidth={1.75}
                />
              </button>
            ) : (
              <span className="block truncate pb-1">{name}</span>
            )}
          </h1>
          {channel?.topic && (
            <p className="mt-1 line-clamp-2 max-w-[60ch] text-[15px] leading-[1.45] text-muted-foreground max-sm:line-clamp-1 max-sm:text-sm">
              {channel.topic}
            </p>
          )}
          {channel && <RoomFacts channel={channel} onOpen={() => show('details')} />}
          <span aria-hidden className="room-rule mt-3.5 h-px w-14 bg-title-rule max-sm:mt-2.5" />
        </div>
      </header>
      {channel && settingsOpen && (
        <ChannelSettingsDialog
          channel={channel}
          open
          onOpenChange={(open) => !open && setSettingsOpen(false)}
        />
      )}
      {id && channel && (
        <ChannelTabs channel={channel} active={tabId === HOME_TAB ? HOME_TAB : tab?.id} />
      )}
      {channel && <ChannelCallBar channel={channel} />}

      {id && channel && tabId === HOME_TAB ? (
        <AppPage key={`home-${id}`} channelId={id} />
      ) : id && tab?.kind === 'app' ? (
        <AppPage key={tab.id} channelId={id} tabId={tab.id} />
      ) : tab?.canvas_id ? (
        <Suspense fallback={<div className="min-h-0 flex-1" />}>
          <CanvasView key={page ?? tab.canvas_id} canvasId={page ?? tab.canvas_id} tab={tab} />
        </Suspense>
      ) : tab?.list_id ? (
        <ListView key={tab.list_id} listId={tab.list_id} />
      ) : id && channel?.kind === 'forum' ? (
        <ForumView key={`forum-${id}`} channel={channel} />
      ) : id && channel ? (
        <>
          <MessageList key={`log-${id}`} channel={channel} />
          {picking ? (
            <PickBar />
          ) : channel.archived ? (
            <ArchivedNotice channel={channel} />
          ) : channel.can_post && isFuture(workspace?.timeout_until) ? (
            <footer className="shrink-0 px-4 pb-4">
              <p
                role="status"
                data-testid="timed-out-notice"
                className="mx-auto max-w-(--reading-column) rounded-[10px] border border-dashed border-rule-strong px-4 py-3 text-sm text-muted-foreground"
              >
                {t('community.moderation.timedOutNotice', {
                  time: new Intl.DateTimeFormat(dateLocale(), {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  }).format(new Date(workspace!.timeout_until!)),
                })}
              </p>
            </footer>
          ) : channel.can_post && channel.encrypted && !canWrite ? (
            <UnlockPanel channel={channel} />
          ) : channel.can_post ? (
            <>
              {channel.kind === 'direct' && channel.participants[0] && (
                <AwayNotice userId={channel.participants[0].id} name={name} />
              )}
              <Composer
                key={`composer-${id}`}
                channelId={id}
                channelName={name}
                slowMode={channel.can_manage ? 0 : (channel.slow_mode_seconds ?? 0)}
              />
            </>
          ) : (
            <footer className="shrink-0 px-4 pb-4">
              <p
                data-testid="read-only-notice"
                className="mx-auto max-w-(--reading-column) rounded-[10px] border border-dashed border-rule-strong px-4 py-3 text-sm text-muted-foreground"
              >
                {t('channels.readOnly', { channel: name })}
              </p>
            </footer>
          )}
        </>
      ) : id && channelsLoaded ? (
        <NotMember channelId={id} />
      ) : id ? (
        <div className="flex-1" />
      ) : (
        <NoChannel />
      )}
    </main>
  );
}

/** The kind of the room, its governance and its size, as quiet pills under its title. */
function RoomFacts({ channel, onOpen }: { channel: Channel; onOpen: () => void }) {
  const { t } = useTranslation();
  const [Icon, kind] = useChannelKind(channel, true);
  const members = useQuery({ ...membersQuery(channel.id), enabled: !isConversation(channel) }).data;
  const pill =
    'inline-flex h-7 items-center gap-1.5 rounded-full border border-border px-2.5 text-[12.5px] whitespace-nowrap text-muted-foreground';
  return (
    <div className="mt-3 flex max-w-full flex-wrap justify-center gap-2 max-sm:mt-2">
      {/* The icon names the kind for screen readers, once. */}
      <span className={pill}>
        <Icon role="img" aria-label={kind} className="size-3.5 shrink-0" strokeWidth={1.75} />
        <span aria-hidden>{kind}</span>
      </span>
      {/* On phones governance and size stay in the room panel. */}
      <span className="contents max-sm:hidden">
        <GovernanceChip channel={channel} onOpen={onOpen} />
      </span>
      {members && (
        <button
          type="button"
          onClick={onOpen}
          className={`${pill} hit-target outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 max-sm:hidden`}
        >
          {t('channels.membersCount', { count: members.length })}
        </button>
      )}
    </div>
  );
}

/** A workspace without channels to open (new, or all left). */
function NoChannel() {
  const { t } = useTranslation();
  const openSwitcher = useQuickSwitcher((s) => s.setOpen);
  return (
    <div
      role="status"
      className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center"
    >
      <p className="font-display text-2xl font-medium">{t('chat.noChannels')}</p>
      <p className="text-muted-foreground">{t('chat.noChannelsHint')}</p>
      <Button variant="outline" onClick={() => openSwitcher(true)}>
        {t('shell.jumpTo')}
      </Button>
    </div>
  );
}
