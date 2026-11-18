// SPDX-License-Identifier: AGPL-3.0-only
import { useId, useState } from 'react';
import { CheckIcon, DownloadIcon } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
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
import { showUndoToast } from '@cenacle/ui/components/undo-toast';
import { useSystemConsole } from '../admin/console-state';
import { SettingsDialog } from '../auth/settings-dialog';
import { ChannelDirectory } from '../chat/channel-directory';
import { desktop, downloadsQuery } from '../desktop/desktop';
import { useProfileDialogs } from '../profile/dialogs-state';
import {
  gettingStartedQuery,
  setGettingStarted,
  type GettingStarted,
  type GettingStartedStep,
} from './getting-started';

type Item = GettingStarted['steps'][number];

/**
 * Getting started (G49): in the foot of the sidebar until the steps are done
 * or the person hides them. Steps Cenacle can tell count by themselves; the
 * others are marked done.
 */
export function GettingStartedEntry() {
  const { t } = useTranslation();
  const list = useQuery(gettingStartedQuery);
  const [open, setOpen] = useState(false);
  const data = list.data;
  if (!data || data.hidden) return null;
  const all = [...data.steps, ...data.admin_steps];
  const done = all.filter((s) => s.done).length;
  if (done === all.length) return null;
  return (
    <>
      <button
        type="button"
        data-testid="getting-started"
        className="flex min-h-target w-full flex-col gap-1.5 rounded-lg px-2 py-1.5 text-start outline-none hover:bg-sidebar-hover focus-visible:ring-2 focus-visible:ring-sidebar-ring"
        onClick={() => setOpen(true)}
      >
        <span className="flex w-full items-baseline justify-between gap-2 text-[13px]">
          <span className="font-medium">{t('gettingStarted.title')}</span>
          <span className="text-xs text-sidebar-muted-foreground tabular-nums">
            {t('gettingStarted.progress', { done, count: all.length })}
          </span>
        </span>
        <span className="h-1 w-full overflow-hidden rounded-full bg-sidebar-border" aria-hidden>
          <span
            className="block h-full rounded-full bg-sidebar-primary"
            style={{ width: `${(done / all.length) * 100}%` }}
          />
        </span>
      </button>
      {open && <GettingStartedDialog data={data} onOpenChange={setOpen} />}
    </>
  );
}

function GettingStartedDialog({
  data,
  onOpenChange,
}: {
  data: GettingStarted;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const change = useMutation({
    mutationFn: setGettingStarted,
    onSuccess: (next) => queryClient.setQueryData(gettingStartedQuery.queryKey, next),
    onError: () => toast.error(t('gettingStarted.failed')),
  });
  const hide = () =>
    change.mutate(
      { hidden: true },
      {
        onSuccess: () => {
          onOpenChange(false);
          showUndoToast({
            message: t('gettingStarted.hidden'),
            onUndo: async () => {
              queryClient.setQueryData(
                gettingStartedQuery.queryKey,
                await setGettingStarted({ hidden: false }),
              );
            },
          });
        },
      },
    );
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[90svh] overflow-y-auto sm:max-w-lg"
        data-testid="getting-started-dialog"
      >
        <DialogHeader>
          <DialogTitle>{t('gettingStarted.title')}</DialogTitle>
          <DialogDescription>{t('gettingStarted.lede')}</DialogDescription>
        </DialogHeader>
        <Steps
          title={t('gettingStarted.you')}
          items={data.steps}
          onMark={(key, on) => change.mutate(on ? { mark: key } : { unmark: key })}
          onAction={() => onOpenChange(false)}
        />
        {data.admin_steps.length > 0 && (
          <Steps
            title={t('gettingStarted.server')}
            items={data.admin_steps}
            onMark={(key, on) => change.mutate(on ? { mark: key } : { unmark: key })}
            onAction={() => onOpenChange(false)}
          />
        )}
        <div className="flex justify-end">
          <Button variant="ghost" disabled={change.isPending} onClick={hide}>
            {t('gettingStarted.hide')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Steps({
  title,
  items,
  onMark,
  onAction,
}: {
  title: string;
  items: Item[];
  onMark: (key: GettingStartedStep, on: boolean) => void;
  onAction: () => void;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h3 id={id} className="text-sm font-semibold">
        {title}
      </h3>
      <ol className="flex flex-col divide-y rounded-[10px] border">
        {items.map((item) => (
          <Step key={item.key} item={item} onMark={onMark} onAction={onAction} />
        ))}
      </ol>
    </section>
  );
}

function Step({
  item,
  onMark,
  onAction,
}: {
  item: Item;
  onMark: (key: GettingStartedStep, on: boolean) => void;
  onAction: () => void;
}) {
  const { t } = useTranslation();
  const openProfile = useProfileDialogs((s) => s.open);
  const showConsole = useSystemConsole((s) => s.show);
  const downloads = useQuery({ ...downloadsQuery, enabled: item.key === 'desktop' && !desktop });
  const queryClient = useQueryClient();
  const [dialog, setDialog] = useState<'directory' | 'notifications' | 'downloads' | null>(null);
  // Back from a place the step leads to: whatever was done there counts.
  const closeDialog = () => {
    setDialog(null);
    void queryClient.invalidateQueries({ queryKey: gettingStartedQuery.queryKey });
  };
  const key = item.key;
  const action: { label: string; run: () => void } | null = (() => {
    if (item.done) return null;
    switch (key) {
      case 'picture':
        return {
          label: t('gettingStarted.actions.picture'),
          run: () => {
            onAction();
            openProfile('edit');
          },
        };
      case 'channel':
        return { label: t('gettingStarted.actions.channel'), run: () => setDialog('directory') };
      case 'notifications':
        return {
          label: t('gettingStarted.actions.notifications'),
          run: () => setDialog('notifications'),
        };
      case 'desktop':
        return downloads.data?.files.length
          ? { label: t('gettingStarted.actions.desktop'), run: () => setDialog('downloads') }
          : null;
      case 'mail':
        return {
          label: t('gettingStarted.actions.mail'),
          run: () => {
            onAction();
            showConsole('notifications');
          },
        };
      default:
        return null;
    }
  })();
  return (
    <li className="flex flex-wrap items-start gap-3 px-3 py-2.5 text-sm">
      <span
        className={
          item.done
            ? 'mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground'
            : 'mt-0.5 size-5 shrink-0 rounded-full border-2 border-rule-strong'
        }
        aria-hidden
      >
        {item.done && <CheckIcon className="size-3.5" strokeWidth={2.5} />}
      </span>
      <div className="min-w-0 flex-1">
        <p className={item.done ? 'font-medium text-muted-foreground' : 'font-medium'}>
          {t(`gettingStarted.steps.${key}.title`)}
          <span className="sr-only">
            {' — '}
            {item.done ? t('gettingStarted.done') : t('gettingStarted.toDo')}
          </span>
        </p>
        {!item.done && (
          <p className="text-xs text-muted-foreground">{t(`gettingStarted.steps.${key}.hint`)}</p>
        )}
        {dialog === 'downloads' && downloads.data && (
          <ul className="mt-2 flex flex-col gap-1.5">
            {downloads.data.files.map((f) => (
              <li key={f.file}>
                <a
                  href={`/downloads/desktop/${encodeURIComponent(f.file)}`}
                  download
                  className="inline-flex min-h-target items-center gap-2 text-sm underline underline-offset-4"
                >
                  <DownloadIcon aria-hidden className="size-4" strokeWidth={1.75} />
                  {f.file}
                </a>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex shrink-0 gap-1.5">
        {action && (
          <Button size="sm" variant="outline" onClick={action.run}>
            {action.label}
          </Button>
        )}
        {(!item.done || item.marked) && (
          <Button
            size="sm"
            variant="ghost"
            aria-label={t(item.marked ? 'gettingStarted.unmarkNamed' : 'gettingStarted.markNamed', {
              step: t(`gettingStarted.steps.${key}.title`),
            })}
            onClick={() => onMark(key, !item.marked)}
          >
            {item.marked ? t('gettingStarted.unmark') : t('gettingStarted.mark')}
          </Button>
        )}
      </div>
      {dialog === 'directory' && <ChannelDirectory open onOpenChange={closeDialog} />}
      {dialog === 'notifications' && (
        <SettingsDialog open initialTab="notifications" onOpenChange={closeDialog} />
      )}
    </li>
  );
}
