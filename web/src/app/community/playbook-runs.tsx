// SPDX-License-Identifier: AGPL-3.0-only
// A playbook run in full (ADR 0072): its status updates, items with who and
// when, its timeline and its retrospective; and a playbook's numbers.
import { useEffect, useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { ApiError } from '@cenacle/core/api';
import { Button } from '@cenacle/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@cenacle/ui/components/dialog';
import { InlineError } from '@cenacle/ui/components/error-state';
import { Input } from '@cenacle/ui/components/input';
import { Label } from '@cenacle/ui/components/label';
import { Skeleton } from '@cenacle/ui/components/skeleton';
import { cn } from '@cenacle/ui/lib/utils';
import { useSession } from '../auth/session';
import { membersQuery, type Channel } from '../chat/data';
import { MessageBody } from '../chat/markdown/message-body';
import { dateLocale } from '../../i18n/time-format';
import {
  applyRun,
  playbookStatsQuery,
  postRunUpdate,
  runQuery,
  runTimelineQuery,
  saveRetrospective,
  setRunOwner,
  updateRunItem,
  type Playbook,
  type Run,
} from './community';

const control =
  'min-h-target h-8 w-full rounded-lg border border-input bg-background px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50';
const area =
  'w-full rounded-lg border border-input bg-background px-3 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50';

/** A date-time input's value (local time) for an ISO time, and back. */
function localValue(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function failed(t: (k: string) => string) {
  return (err: unknown) =>
    toast.error((err instanceof ApiError && err.problem.detail) || t('community.playbooks.failed'));
}

/** A metric's value as people read it. */
function metricText(kind: string, value: number, locale?: string): string {
  const n = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  if (kind === 'duration') {
    const h = Math.floor(value / 60);
    const m = Math.round(value % 60);
    return h > 0 ? `${n.format(h)} h ${n.format(m)} min` : `${n.format(value)} min`;
  }
  return n.format(value);
}

export function RunDialog({
  runId,
  channel,
  onClose,
}: {
  runId: string;
  channel: Pick<Channel, 'id' | 'can_post' | 'can_manage'>;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const self = useSession().user.id;
  const queryClient = useQueryClient();
  const query = useQuery(runQuery(runId));
  const timeline = useQuery(runTimelineQuery(runId));
  const members = (useQuery(membersQuery(channel.id)).data ?? []).filter((m) => !m.user.is_bot);
  const [update, setUpdate] = useState('');
  const [retro, setRetro] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  // What is due or late is checked every minute while the run is open.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const locale = dateLocale(i18n.language);
  const when = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  const done = (r: Run) => {
    applyRun(queryClient, r);
    queryClient.setQueryData(['run', r.id], r);
  };
  const post = useMutation({
    mutationFn: () => postRunUpdate(runId, update.trim()),
    onSuccess: (r) => {
      done(r);
      setUpdate('');
      toast.success(t('community.runs.updatePosted'));
    },
    onError: failed(t),
  });
  const item = useMutation({
    mutationFn: (c: Parameters<typeof updateRunItem>[1]) => updateRunItem(runId, c),
    onSuccess: done,
    onError: failed(t),
  });
  const owner = useMutation({
    mutationFn: (to: string) => setRunOwner(runId, to),
    onSuccess: done,
    onError: failed(t),
  });
  const save = useMutation({
    mutationFn: (r: Run) =>
      saveRetrospective(
        runId,
        (retro ?? r.retro ?? '').trim(),
        Object.fromEntries(
          Object.entries(values)
            .filter(([, v]) => v.trim() !== '' && Number.isFinite(Number(v)))
            .map(([k, v]) => [k, Number(v)]),
        ),
      ),
    onSuccess: (r) => {
      done(r);
      setRetro(null);
      toast.success(t('community.runs.retroSaved'));
    },
    onError: failed(t),
  });
  const run = query.data;
  if (!run) {
    return (
      <Dialog open onOpenChange={(o) => !o && onClose()}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t('community.runs.title')}</DialogTitle>
          </DialogHeader>
          {query.isError ? (
            <InlineError
              title={t('community.runs.loadFailed')}
              problem={query.error instanceof ApiError ? query.error.problem : { status: 500 }}
            />
          ) : (
            <Skeleton className="h-40" />
          )}
        </DialogContent>
      </Dialog>
    );
  }
  const active = run.status === 'active';
  const canUpdate = active && channel.can_post;
  const canManage = run.owner?.id === self || channel.can_manage;
  const updateDue = active && run.next_update_at && new Date(run.next_update_at).getTime() <= now;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="max-h-[90svh] overflow-y-auto sm:max-w-2xl"
        data-testid="run-dialog"
      >
        <DialogHeader>
          <DialogTitle>{run.name}</DialogTitle>
          <DialogDescription>
            {active
              ? t('community.runs.activeSince', { when: when.format(new Date(run.created_at)) })
              : t('community.runs.finishedAt', {
                  when: when.format(new Date(run.finished_at ?? run.created_at)),
                })}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-owner`}>{t('community.runs.owner')}</Label>
          {canManage && active ? (
            <select
              id={`${id}-owner`}
              className={control}
              value={run.owner?.id ?? ''}
              disabled={owner.isPending}
              onChange={(e) => e.target.value && owner.mutate(e.target.value)}
            >
              {members.map((m) => (
                <option key={m.user.id} value={m.user.id}>
                  {m.user.display_name}
                </option>
              ))}
            </select>
          ) : (
            <p id={`${id}-owner`} className="text-sm">
              {run.owner?.display_name ?? '—'}
            </p>
          )}
        </div>

        <section aria-labelledby={`${id}-status`} className="grid gap-2">
          <h3 id={`${id}-status`} className="text-sm font-semibold">
            {t('community.runs.status')}
          </h3>
          {run.summary ? (
            <div className="rounded-lg border border-border bg-panel p-3 text-sm">
              <MessageBody body={run.summary} mentions={[]} selfId={self} />
              {run.summary_at && (
                <p className="mt-1 text-xs text-muted-foreground">
                  {when.format(new Date(run.summary_at))}
                </p>
              )}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{t('community.runs.noUpdate')}</p>
          )}
          {active && run.next_update_at && (
            <p
              role="status"
              className={cn(
                'text-xs',
                updateDue ? 'font-medium text-foreground' : 'text-muted-foreground',
              )}
            >
              {updateDue
                ? t('community.runs.updateDue')
                : t('community.runs.nextUpdate', {
                    when: when.format(new Date(run.next_update_at)),
                  })}
            </p>
          )}
          {canUpdate && (
            <form
              className="grid gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                if (update.trim()) post.mutate();
              }}
            >
              <label htmlFor={`${id}-update`} className="sr-only">
                {t('community.runs.writeUpdate')}
              </label>
              <textarea
                id={`${id}-update`}
                rows={3}
                maxLength={4000}
                value={update}
                placeholder={t('community.runs.writeUpdate')}
                onChange={(e) => setUpdate(e.target.value)}
                className={area}
              />
              <Button
                type="submit"
                className="justify-self-start"
                disabled={post.isPending || !update.trim()}
                aria-busy={post.isPending || undefined}
              >
                {t('community.runs.postUpdate')}
              </Button>
            </form>
          )}
        </section>

        <section aria-labelledby={`${id}-items`} className="grid gap-3">
          <h3 id={`${id}-items`} className="text-sm font-semibold">
            {t('community.runs.items')}
          </h3>
          {run.checklists.map((c, ci) => (
            <fieldset key={ci} className="grid gap-2">
              <legend className="mb-1 text-xs font-medium text-muted-foreground">{c.title}</legend>
              {c.items.map((it, ii) => {
                const late =
                  !it.done_at && !it.skipped && it.due_at && new Date(it.due_at).getTime() <= now;
                return (
                  <div
                    key={ii}
                    className="grid items-center gap-2 rounded-lg border border-border p-2 sm:grid-cols-[1fr_11rem_13rem]"
                    data-testid="run-item"
                  >
                    <label className="flex min-h-target items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        className="size-4 accent-primary"
                        checked={!!it.done_at}
                        disabled={!canUpdate || item.isPending}
                        onChange={(e) =>
                          item.mutate({ checklist: ci, item: ii, done: e.target.checked })
                        }
                      />
                      <span className={cn(it.done_at && 'text-muted-foreground line-through')}>
                        {it.title}
                      </span>
                      {late && (
                        <span className="rounded-sm bg-warning/15 px-1 text-xs font-medium text-foreground">
                          {t('community.runs.late')}
                        </span>
                      )}
                    </label>
                    <select
                      aria-label={t('community.runs.assignee', { item: it.title })}
                      className={control}
                      value={it.assignee_id ?? ''}
                      disabled={!canUpdate || item.isPending}
                      onChange={(e) =>
                        e.target.value &&
                        item.mutate({ checklist: ci, item: ii, assignee_id: e.target.value })
                      }
                    >
                      <option value="">{t('community.runs.nobody')}</option>
                      {members.map((m) => (
                        <option key={m.user.id} value={m.user.id}>
                          {m.user.display_name}
                        </option>
                      ))}
                    </select>
                    <input
                      type="datetime-local"
                      aria-label={t('community.runs.due', { item: it.title })}
                      className={control}
                      value={localValue(it.due_at)}
                      disabled={!canUpdate || item.isPending}
                      onChange={(e) =>
                        item.mutate(
                          e.target.value
                            ? {
                                checklist: ci,
                                item: ii,
                                due_at: new Date(e.target.value).toISOString(),
                              }
                            : { checklist: ci, item: ii, clear_due: true },
                        )
                      }
                    />
                  </div>
                );
              })}
            </fieldset>
          ))}
        </section>

        {run.has_retro && (
          <section aria-labelledby={`${id}-retro`} className="grid gap-2">
            <h3 id={`${id}-retro`} className="text-sm font-semibold">
              {t('community.runs.retro')}
            </h3>
            {active ? (
              <p className="text-sm text-muted-foreground">{t('community.runs.retroAfter')}</p>
            ) : canManage && (retro !== null || !run.retro_at) ? (
              <form
                className="grid gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  save.mutate(run);
                }}
              >
                <label htmlFor={`${id}-retro-text`} className="sr-only">
                  {t('community.runs.retro')}
                </label>
                <textarea
                  id={`${id}-retro-text`}
                  rows={8}
                  maxLength={20000}
                  value={retro ?? run.retro ?? run.retro_template ?? ''}
                  onChange={(e) => setRetro(e.target.value)}
                  className={area}
                />
                {(run.metrics ?? []).length > 0 && (
                  <div className="grid gap-2 sm:grid-cols-2">
                    {(run.metrics ?? []).map((m) => (
                      <div key={m.id} className="grid gap-1">
                        <Label htmlFor={`${id}-m-${m.id}`}>
                          {m.kind === 'duration'
                            ? t('community.runs.minutes', { name: m.name })
                            : m.name}
                        </Label>
                        <Input
                          id={`${id}-m-${m.id}`}
                          inputMode="decimal"
                          value={values[m.id] ?? (m.value !== undefined ? String(m.value) : '')}
                          onChange={(e) => setValues((v) => ({ ...v, [m.id]: e.target.value }))}
                        />
                      </div>
                    ))}
                  </div>
                )}
                <Button type="submit" className="justify-self-start" disabled={save.isPending}>
                  {t('community.runs.saveRetro')}
                </Button>
              </form>
            ) : run.retro_at ? (
              <div className="grid gap-2">
                <div className="rounded-lg border border-border p-3 text-sm [&_ul]:list-disc [&_ul]:ps-6">
                  <MessageBody body={run.retro ?? ''} mentions={[]} selfId={self} document />
                </div>
                {(run.metrics ?? []).length > 0 && (
                  <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                    {(run.metrics ?? []).map((m) => (
                      <div key={m.id} className="contents">
                        <dt className="text-muted-foreground">{m.name}</dt>
                        <dd>
                          {m.value !== undefined ? metricText(m.kind, m.value, locale) : '—'}
                          {m.target !== undefined &&
                            ` (${t('community.runs.target', { value: metricText(m.kind, m.target, locale) })})`}
                        </dd>
                      </div>
                    ))}
                  </dl>
                )}
                {canManage && (
                  <Button
                    variant="outline"
                    className="justify-self-start"
                    onClick={() => setRetro(run.retro ?? '')}
                  >
                    {t('community.runs.editRetro')}
                  </Button>
                )}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">{t('community.runs.noRetro')}</p>
            )}
          </section>
        )}

        <section aria-labelledby={`${id}-timeline`} className="grid gap-2">
          <h3 id={`${id}-timeline`} className="text-sm font-semibold">
            {t('community.runs.timeline')}
          </h3>
          {timeline.isPending ? (
            <Skeleton className="h-16" />
          ) : (
            <ol className="grid gap-2 border-s border-border ps-3" data-testid="run-timeline">
              {(timeline.data ?? []).map((e) => (
                <li key={e.id} className="text-sm">
                  <p>
                    <span className="font-medium">
                      {e.user?.display_name ?? t('community.runs.someone')}
                    </span>{' '}
                    {t(`community.runs.events.${e.kind}`, { text: e.text })}
                  </p>
                  {e.kind === 'update' && e.text && (
                    <p className="line-clamp-3 text-muted-foreground">{e.text}</p>
                  )}
                  <time dateTime={e.created_at} className="text-xs text-muted-foreground">
                    {when.format(new Date(e.created_at))}
                  </time>
                </li>
              ))}
            </ol>
          )}
        </section>
      </DialogContent>
    </Dialog>
  );
}

/** How a playbook's runs went. */
export function PlaybookStatsDialog({
  playbook,
  onClose,
}: {
  playbook: Playbook;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = dateLocale(i18n.language);
  const stats = useQuery(playbookStatsQuery(playbook.id));
  const s = stats.data;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg" data-testid="playbook-stats">
        <DialogHeader>
          <DialogTitle>{t('community.runs.statsTitle', { name: playbook.name })}</DialogTitle>
          <DialogDescription>{t('community.runs.statsHint')}</DialogDescription>
        </DialogHeader>
        {!s ? (
          <Skeleton className="h-24" />
        ) : (
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-2 text-sm">
            <dt className="text-muted-foreground">{t('community.runs.statRuns')}</dt>
            <dd className="text-end tabular-nums">{s.runs}</dd>
            <dt className="text-muted-foreground">{t('community.runs.statActive')}</dt>
            <dd className="text-end tabular-nums">{s.active}</dd>
            <dt className="text-muted-foreground">{t('community.runs.statFinished')}</dt>
            <dd className="text-end tabular-nums">{s.finished}</dd>
            <dt className="text-muted-foreground">{t('community.runs.statDuration')}</dt>
            <dd className="text-end tabular-nums">
              {s.average_minutes !== undefined
                ? metricText('duration', s.average_minutes, locale)
                : '—'}
            </dd>
            {s.metrics.map((m) => (
              <div key={m.id} className="contents">
                <dt className="text-muted-foreground">
                  {m.name}
                  {m.target !== undefined &&
                    ` (${t('community.runs.target', { value: metricText(m.kind, m.target, locale) })})`}
                </dt>
                <dd className="text-end tabular-nums">
                  {m.average !== undefined
                    ? t('community.runs.average', {
                        value: metricText(m.kind, m.average, locale),
                        count: m.count,
                      })
                    : '—'}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </DialogContent>
    </Dialog>
  );
}
