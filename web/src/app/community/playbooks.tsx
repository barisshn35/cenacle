// SPDX-License-Identifier: AGPL-3.0-only
import { useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { PlayIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { ApiError } from '@cenacle/core/api';
import { Button } from '@cenacle/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@cenacle/ui/components/dialog';
import { Input } from '@cenacle/ui/components/input';
import { Label } from '@cenacle/ui/components/label';
import { Skeleton } from '@cenacle/ui/components/skeleton';
import { useIsMobile } from '@cenacle/ui/hooks/use-mobile';
import { Board, BoardGroup, BoardSection } from '../shell/board';
import { boardCell, boardRow } from '../shell/board-styles';
import { cn } from '@cenacle/ui/lib/utils';
import { useActiveWorkspace } from '../chat/active-workspace';
import { channelsQuery } from '../chat/data';
import { ChannelIcon } from '../chat/channel-icon';
import { UserAvatar } from '../profile/avatar';
import { dateLocale } from '../../i18n/time-format';
import { workspaceMembersQuery } from '../chat/workspaces';
import { PlaybookStatsDialog, RunDialog } from './playbook-runs';
import {
  applyRun,
  archivePlaybook,
  channelRunsQuery,
  createPlaybook,
  finishRun,
  playbooksQuery,
  startRun,
  updatePlaybook,
  updateRunItem,
  workspaceRunsQuery,
  type Playbook,
  type PlaybookInput,
  type Run,
} from './community';

const selectClass =
  'min-h-target h-8 w-full rounded-lg border border-input bg-background px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50';
const areaClass =
  'rounded-lg border border-input bg-background px-3 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50';

/** The workspace's playbooks: start a run; owners and admins write them. */
export function PlaybooksList() {
  const { t, i18n } = useTranslation();
  const ws = useActiveWorkspace();
  const queryClient = useQueryClient();
  const mobile = useIsMobile();
  const navigate = useNavigate();
  const channels = useQuery(channelsQuery).data ?? [];
  const playbooks = useQuery(playbooksQuery(ws.id));
  const runsQueryData = useQuery(workspaceRunsQuery(ws.id)).data ?? [];
  const [editing, setEditing] = useState<Playbook | 'new' | null>(null);
  const [starting, setStarting] = useState<Playbook | null>(null);
  const [stats, setStats] = useState<Playbook | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['playbooks', ws.id] });
  const archive = useMutation({
    mutationFn: (p: Playbook) => archivePlaybook(p.id),
    onSuccess: refresh,
    onError: () => toast.error(t('community.playbooks.failed')),
  });
  const list = playbooks.data ?? [];
  const contents = (p: Playbook) =>
    t('community.playbooks.summary', {
      lists: p.checklists.length,
      items: p.checklists.reduce((n, c) => n + c.items.length, 0),
      runs: p.runs_active,
    });
  const actions = (p: Playbook) => (
    <span className="flex flex-wrap justify-end gap-1.5">
      <Button
        size="sm"
        variant="outline"
        aria-label={t('community.playbooks.startNamed', { name: p.name })}
        onClick={() => setStarting(p)}
      >
        <PlayIcon strokeWidth={1.75} />
        {t('community.playbooks.start')}
      </Button>
      <Button
        size="sm"
        variant="outline"
        aria-label={t('community.runs.statsNamed', { name: p.name })}
        onClick={() => setStats(p)}
      >
        {t('community.runs.stats')}
      </Button>
      {ws.admin && (
        <>
          <Button
            size="sm"
            variant="outline"
            aria-label={t('community.playbooks.editNamed', { name: p.name })}
            onClick={() => setEditing(p)}
          >
            {t('community.playbooks.edit')}
          </Button>
          <Button
            size="sm"
            variant="outline"
            aria-label={t('community.playbooks.archiveNamed', { name: p.name })}
            disabled={archive.isPending}
            onClick={() => archive.mutate(p)}
          >
            {t('community.playbooks.archive')}
          </Button>
        </>
      )}
    </span>
  );
  const runs = runsQueryData;
  const progress = (r: Run) => {
    const items = r.checklists.flatMap((c) => c.items);
    return { done: items.filter((i) => i.done_at || i.skipped).length, total: items.length };
  };
  const runOpen = (r: Run) => (
    <Button
      size="sm"
      variant="outline"
      aria-label={t('community.playbooks.openRun', { name: r.name })}
      onClick={() => void navigate({ to: '/c/$channelId', params: { channelId: r.channel_id } })}
    >
      {t('community.playbooks.open')}
    </Button>
  );
  const runChannel = (r: Run) => {
    const c = channels.find((x) => x.id === r.channel_id);
    return (
      <span className="flex min-w-0 items-center gap-1.5">
        {c && <ChannelIcon channel={c} className="size-4 shrink-0 text-muted-foreground" />}
        <span className="truncate">{c?.name ?? '—'}</span>
      </span>
    );
  };
  const runPlaybook = (r: Run) => list.find((p) => p.id === r.playbook_id)?.name ?? '—';
  const started = new Intl.DateTimeFormat(dateLocale(i18n.language), {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
  return (
    <>
      {ws.admin && (
        <div className="flex max-sm:px-4">
          <Button className="ms-auto" onClick={() => setEditing('new')}>
            <PlusIcon strokeWidth={1.75} />
            {t('community.playbooks.new')}
          </Button>
        </div>
      )}
      {runs.length > 0 && (
        <BoardSection title={t('community.playbooks.runsTitle')} count={runs.length}>
          {mobile ? (
            <ul className="flex flex-col border-t">
              {runs.map((r) => {
                const p = progress(r);
                return (
                  <li
                    key={r.id}
                    data-testid="run"
                    className="flex flex-col gap-1.5 border-b px-4 py-3 text-sm"
                  >
                    <span className="font-semibold">{r.name}</span>
                    <span className="text-xs text-muted-foreground">
                      {runPlaybook(r)} · {t('community.playbooks.progress', p)}
                    </span>
                    <span className="flex items-center gap-2 text-[13px]">
                      {runChannel(r)}
                      <span className="ms-auto">{runOpen(r)}</span>
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <Board
              label={t('community.playbooks.runsTitle')}
              minWidth="min-w-[52rem]"
              columns={[
                { label: t('community.playbooks.columns.run') },
                { label: t('community.playbooks.columns.playbook'), width: 'w-[180px]' },
                { label: t('community.playbooks.columns.channel'), width: 'w-[160px]' },
                { label: t('community.playbooks.columns.owner'), width: 'w-[170px]' },
                { label: t('community.playbooks.columns.progress'), width: 'w-[120px]' },
                {
                  label: (
                    <span className="sr-only">{t('community.playbooks.columns.actions')}</span>
                  ),
                  width: 'w-[84px]',
                },
              ]}
            >
              <BoardGroup span={6}>
                {runs.map((r) => {
                  const p = progress(r);
                  return (
                    <tr key={r.id} data-testid="run" className={cn(boardRow(), 'text-sm')}>
                      <td className={boardCell}>
                        <span className="block font-semibold">{r.name}</span>
                        <span className="block text-xs text-muted-foreground">
                          {t('community.playbooks.startedAt', {
                            time: started.format(new Date(r.created_at)),
                          })}
                        </span>
                      </td>
                      <td className={boardCell}>{runPlaybook(r)}</td>
                      <td className={boardCell}>{runChannel(r)}</td>
                      <td className={boardCell}>
                        {r.owner ? (
                          <span className="flex min-w-0 items-center gap-2">
                            <UserAvatar userId={r.owner.id} name={r.owner.display_name} size="xs" />
                            <span className="truncate">{r.owner.display_name}</span>
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className={boardCell}>
                        <span className="block tabular-nums">
                          {t('community.playbooks.progressShort', p)}
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          {t('community.playbooks.itemsDone')}
                        </span>
                      </td>
                      <td className={cn(boardCell, 'text-right')}>{runOpen(r)}</td>
                    </tr>
                  );
                })}
              </BoardGroup>
            </Board>
          )}
        </BoardSection>
      )}
      {playbooks.isPending ? (
        <Skeleton className="h-20" />
      ) : list.length === 0 ? (
        <p role="status" className="py-8 text-center text-sm text-muted-foreground">
          {t('community.playbooks.none')}
        </p>
      ) : (
        <BoardSection title={t('community.playbooks.title')} count={list.length}>
          {mobile ? (
            <ul className="flex flex-col border-t">
              {list.map((p) => (
                <li
                  key={p.id}
                  data-testid="playbook"
                  className="flex flex-col gap-1.5 border-b px-4 py-3 text-sm"
                >
                  <h3 className="font-semibold">{p.name}</h3>
                  {p.description && (
                    <p className="line-clamp-2 text-[13px] text-muted-foreground">
                      {p.description}
                    </p>
                  )}
                  <p className="text-xs text-muted-foreground">{contents(p)}</p>
                  <div className="flex justify-start">{actions(p)}</div>
                </li>
              ))}
            </ul>
          ) : (
            <Board
              label={t('community.playbooks.title')}
              minWidth="min-w-[48rem]"
              columns={[
                { label: t('community.playbooks.columns.name') },
                { label: t('community.playbooks.columns.contents'), width: 'w-[280px]' },
                {
                  label: t('community.playbooks.columns.actions'),
                  width: 'w-[260px]',
                  align: 'end',
                },
              ]}
            >
              <BoardGroup span={3}>
                {list.map((p) => (
                  <tr key={p.id} data-testid="playbook" className={cn(boardRow(), 'text-sm')}>
                    <td className={boardCell}>
                      <span className="block font-semibold">{p.name}</span>
                      {p.description && (
                        <span className="line-clamp-1 text-[13px] text-muted-foreground">
                          {p.description}
                        </span>
                      )}
                    </td>
                    <td className={cn(boardCell, 'text-[13px] text-muted-foreground')}>
                      {contents(p)}
                    </td>
                    <td className={boardCell}>{actions(p)}</td>
                  </tr>
                ))}
              </BoardGroup>
            </Board>
          )}
        </BoardSection>
      )}
      {editing && ws.id && (
        <PlaybookEditor
          workspaceId={ws.id}
          playbook={editing === 'new' ? null : editing}
          onClose={() => {
            setEditing(null);
            void refresh();
          }}
        />
      )}
      {stats && <PlaybookStatsDialog playbook={stats} onClose={() => setStats(null)} />}
      {starting && ws.id && (
        <StartRunDialog workspaceId={ws.id} playbook={starting} onClose={() => setStarting(null)} />
      )}
    </>
  );
}

type Draft = { title: string; items: string };
/** An item's default assignee and due time (minutes after the run starts), by checklist and title. */
type ItemMeta = Record<string, { assignee?: string; due?: number }>;
type MetricDraft = {
  id: string;
  name: string;
  kind: 'number' | 'duration' | 'amount';
  target: string;
};

const REMIND_EVERY = [0, 30, 60, 120, 240, 480, 1440] as const;

/** A metric's id from its name, unique among the others. */
function metricId(name: string, taken: string[]): string {
  const base =
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 28) || 'metric';
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}_${n}`;
  return id;
}

function PlaybookEditor({
  workspaceId,
  playbook,
  onClose,
}: {
  workspaceId: string;
  playbook: Playbook | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const ids = { name: useId(), description: useId() };
  const [name, setName] = useState(playbook?.name ?? '');
  const [description, setDescription] = useState(playbook?.description ?? '');
  const [lists, setLists] = useState<Draft[]>(
    playbook?.checklists.map((c) => ({
      title: c.title,
      items: c.items.map((i) => i.title).join('\n'),
    })) ?? [{ title: '', items: '' }],
  );
  const [meta, setMeta] = useState<ItemMeta[]>(
    playbook?.checklists.map((c) =>
      Object.fromEntries(
        c.items.map((i) => [i.title, { assignee: i.assignee_id, due: i.due_after_minutes }]),
      ),
    ) ?? [{}],
  );
  const settings = playbook?.settings ?? {};
  const [runChannel, setRunChannel] = useState(settings.channel ?? 'choose');
  const [invite, setInvite] = useState<string[]>(settings.invite ?? []);
  const [broadcast, setBroadcast] = useState(settings.broadcast_channel_id ?? '');
  const [every, setEvery] = useState(settings.update_every_minutes ?? 0);
  const [retro, setRetro] = useState(settings.retro ?? false);
  const [template, setTemplate] = useState(settings.retro_template ?? '');
  const [metrics, setMetrics] = useState<MetricDraft[]>(
    (settings.metrics ?? []).map((m) => ({
      ...m,
      target: m.target !== undefined ? String(m.target) : '',
    })),
  );
  const people = (useQuery(workspaceMembersQuery(workspaceId)).data ?? [])
    .filter((m) => !m.user.is_bot)
    .map((m) => m.user);
  const channels = (useQuery(channelsQuery).data ?? []).filter(
    (c) =>
      c.workspace_id === workspaceId && c.kind !== 'direct' && c.kind !== 'group' && !c.encrypted,
  );
  const itemTitles = (l: Draft) =>
    l.items
      .split('\n')
      .map((x) => x.trim())
      .filter(Boolean);
  const setItemMeta = (i: number, title: string, p: { assignee?: string; due?: number }) =>
    setMeta((cur) => {
      const next = [...cur];
      next[i] = { ...(next[i] ?? {}), [title]: { ...(next[i]?.[title] ?? {}), ...p } };
      return next;
    });
  const save = useMutation({
    mutationFn: () => {
      const body: PlaybookInput = {
        name: name.trim(),
        description: description.trim(),
        checklists: lists.map((l, i) => ({
          title: l.title.trim(),
          items: itemTitles(l).map((title) => {
            const m = meta[i]?.[title];
            return {
              title,
              ...(m?.assignee ? { assignee_id: m.assignee } : {}),
              ...(m?.due ? { due_after_minutes: m.due } : {}),
            };
          }),
        })),
        settings: {
          channel: runChannel,
          ...(runChannel !== 'choose' ? { invite } : {}),
          ...(broadcast ? { broadcast_channel_id: broadcast } : {}),
          update_every_minutes: every,
          retro,
          ...(retro
            ? {
                retro_template: template,
                metrics: metrics
                  .filter((m) => m.name.trim())
                  .map((m) => ({
                    id: m.id,
                    name: m.name.trim(),
                    kind: m.kind,
                    ...(m.target.trim() && Number.isFinite(Number(m.target))
                      ? { target: Number(m.target) }
                      : {}),
                  })),
              }
            : {}),
        },
      };
      return playbook ? updatePlaybook(playbook.id, body) : createPlaybook(workspaceId, body);
    },
    onSuccess: onClose,
    onError: (err) =>
      toast.error(
        (err instanceof ApiError && err.problem.detail) || t('community.playbooks.failed'),
      ),
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {playbook ? t('community.playbooks.edit') : t('community.playbooks.new')}
          </DialogTitle>
          <DialogDescription>{t('community.playbooks.editorHint')}</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <div className="grid gap-1">
            <Label htmlFor={ids.name}>{t('community.playbooks.name')}</Label>
            <Input
              id={ids.name}
              value={name}
              maxLength={120}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="grid gap-1">
            <Label htmlFor={ids.description}>{t('community.playbooks.description')}</Label>
            <textarea
              id={ids.description}
              rows={2}
              value={description}
              maxLength={4000}
              onChange={(e) => setDescription(e.target.value)}
              className={areaClass}
            />
          </div>
          {lists.map((l, i) => (
            <fieldset key={i} className="flex flex-col gap-1.5 rounded-lg border p-3">
              <legend className="px-1 text-sm font-medium">
                {t('community.playbooks.checklist', { n: i + 1 })}
              </legend>
              <Input
                aria-label={t('community.playbooks.checklistTitle', { n: i + 1 })}
                placeholder={t('community.playbooks.checklistTitlePlaceholder')}
                value={l.title}
                maxLength={120}
                onChange={(e) =>
                  setLists(lists.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))
                }
              />
              <textarea
                aria-label={t('community.playbooks.items', { n: i + 1 })}
                placeholder={t('community.playbooks.itemsPlaceholder')}
                rows={4}
                value={l.items}
                onChange={(e) =>
                  setLists(lists.map((x, j) => (j === i ? { ...x, items: e.target.value } : x)))
                }
                className={areaClass}
              />
              {itemTitles(l).length > 0 && (
                <details className="rounded-md border border-border p-2 text-sm">
                  <summary className="min-h-target cursor-pointer py-1">
                    {t('community.runs.itemDefaults')}
                  </summary>
                  <div className="grid gap-2 pt-2">
                    {itemTitles(l).map((title) => (
                      <div
                        key={title}
                        className="grid items-center gap-2 sm:grid-cols-[1fr_10rem_7rem]"
                      >
                        <span className="truncate">{title}</span>
                        <select
                          aria-label={t('community.runs.assignee', { item: title })}
                          className={selectClass}
                          value={meta[i]?.[title]?.assignee ?? ''}
                          onChange={(e) =>
                            setItemMeta(i, title, { assignee: e.target.value || undefined })
                          }
                        >
                          <option value="">{t('community.runs.nobody')}</option>
                          {people.map((u) => (
                            <option key={u.id} value={u.id}>
                              {u.display_name}
                            </option>
                          ))}
                        </select>
                        <Input
                          type="number"
                          min={0}
                          max={720}
                          step="0.5"
                          aria-label={t('community.runs.dueHours', { item: title })}
                          placeholder={t('community.runs.hours')}
                          value={meta[i]?.[title]?.due ? String(meta[i]![title]!.due! / 60) : ''}
                          onChange={(e) =>
                            setItemMeta(i, title, {
                              due: e.target.value
                                ? Math.round(Number(e.target.value) * 60) || undefined
                                : undefined,
                            })
                          }
                        />
                      </div>
                    ))}
                  </div>
                </details>
              )}
              {lists.length > 1 && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="self-start"
                  onClick={() => {
                    setLists(lists.filter((_, j) => j !== i));
                    setMeta(meta.filter((_, j) => j !== i));
                  }}
                >
                  <Trash2Icon strokeWidth={1.75} />
                  {t('community.playbooks.removeChecklist')}
                </Button>
              )}
            </fieldset>
          ))}
          {lists.length < 20 && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="self-start"
              onClick={() => {
                setLists([...lists, { title: '', items: '' }]);
                setMeta([...meta, {}]);
              }}
            >
              <PlusIcon strokeWidth={1.75} />
              {t('community.playbooks.addChecklist')}
            </Button>
          )}
          <fieldset
            className="flex flex-col gap-3 rounded-lg border p-3"
            data-testid="playbook-settings"
          >
            <legend className="px-1 text-sm font-medium">{t('community.runs.settings')}</legend>
            <fieldset className="grid gap-1">
              <legend className="mb-1 text-sm">{t('community.runs.where')}</legend>
              {(['choose', 'private', 'public'] as const).map((v) => (
                <label key={v} className="flex min-h-target items-center gap-2 text-sm">
                  <input
                    type="radio"
                    name="run-channel"
                    className="size-4 accent-primary"
                    checked={runChannel === v}
                    onChange={() => setRunChannel(v)}
                  />
                  {t(`community.runs.channel_${v}`)}
                </label>
              ))}
            </fieldset>
            {runChannel !== 'choose' && (
              <fieldset className="grid gap-1">
                <legend className="mb-1 text-sm">{t('community.runs.invite')}</legend>
                <div className="max-h-36 overflow-y-auto rounded-lg border p-2">
                  {people.map((u) => (
                    <label key={u.id} className="flex min-h-target items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        className="size-4 accent-primary"
                        checked={invite.includes(u.id)}
                        disabled={!invite.includes(u.id) && invite.length >= 50}
                        onChange={(e) =>
                          setInvite((cur) =>
                            e.target.checked ? [...cur, u.id] : cur.filter((x) => x !== u.id),
                          )
                        }
                      />
                      {u.display_name}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="grid gap-1">
                <Label htmlFor={`${ids.name}-broadcast`}>{t('community.runs.broadcast')}</Label>
                <select
                  id={`${ids.name}-broadcast`}
                  className={selectClass}
                  value={broadcast}
                  onChange={(e) => setBroadcast(e.target.value)}
                >
                  <option value="">{t('community.runs.noBroadcast')}</option>
                  {channels.map((c) => (
                    <option key={c.id} value={c.id}>
                      #{c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid gap-1">
                <Label htmlFor={`${ids.name}-every`}>{t('community.runs.remind')}</Label>
                <select
                  id={`${ids.name}-every`}
                  className={selectClass}
                  value={every}
                  onChange={(e) => setEvery(Number(e.target.value))}
                >
                  {REMIND_EVERY.map((m) => (
                    <option key={m} value={m}>
                      {m === 0
                        ? t('community.runs.never')
                        : m < 60
                          ? t('community.runs.everyMinutes', { count: m })
                          : t('community.runs.everyHours', { count: m / 60 })}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <label className="flex min-h-target items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4 accent-primary"
                checked={retro}
                onChange={(e) => setRetro(e.target.checked)}
              />
              {t('community.runs.retroToggle')}
            </label>
            {retro && (
              <>
                <div className="grid gap-1">
                  <Label htmlFor={`${ids.name}-template`}>{t('community.runs.template')}</Label>
                  <textarea
                    id={`${ids.name}-template`}
                    rows={4}
                    maxLength={20000}
                    value={template}
                    onChange={(e) => setTemplate(e.target.value)}
                    className={areaClass}
                  />
                </div>
                <fieldset className="grid gap-2">
                  <legend className="mb-1 text-sm">{t('community.runs.metrics')}</legend>
                  {metrics.map((m, i) => (
                    <div
                      key={i}
                      className="grid items-center gap-2 sm:grid-cols-[1fr_8rem_6rem_auto]"
                    >
                      <Input
                        aria-label={t('community.runs.metricName', { n: i + 1 })}
                        value={m.name}
                        maxLength={80}
                        onChange={(e) =>
                          setMetrics((cur) =>
                            cur.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)),
                          )
                        }
                      />
                      <select
                        aria-label={t('community.runs.metricKind', { n: i + 1 })}
                        className={selectClass}
                        value={m.kind}
                        onChange={(e) =>
                          setMetrics((cur) =>
                            cur.map((x, j) =>
                              j === i ? { ...x, kind: e.target.value as MetricDraft['kind'] } : x,
                            ),
                          )
                        }
                      >
                        {(['number', 'duration', 'amount'] as const).map((k) => (
                          <option key={k} value={k}>
                            {t(`community.runs.kind_${k}`)}
                          </option>
                        ))}
                      </select>
                      <Input
                        aria-label={t('community.runs.metricTarget', { n: i + 1 })}
                        inputMode="decimal"
                        placeholder={t('community.runs.targetPlaceholder')}
                        value={m.target}
                        onChange={(e) =>
                          setMetrics((cur) =>
                            cur.map((x, j) => (j === i ? { ...x, target: e.target.value } : x)),
                          )
                        }
                      />
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label={t('community.runs.removeMetric', { n: i + 1 })}
                        onClick={() => setMetrics((cur) => cur.filter((_, j) => j !== i))}
                      >
                        <Trash2Icon strokeWidth={1.75} />
                      </Button>
                    </div>
                  ))}
                  {metrics.length < 4 && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="self-start"
                      onClick={() =>
                        setMetrics((cur) => [
                          ...cur,
                          {
                            id: metricId(
                              `metric ${cur.length + 1}`,
                              cur.map((x) => x.id),
                            ),
                            name: '',
                            kind: 'number',
                            target: '',
                          },
                        ])
                      }
                    >
                      <PlusIcon strokeWidth={1.75} />
                      {t('community.runs.addMetric')}
                    </Button>
                  )}
                </fieldset>
              </>
            )}
          </fieldset>
          <DialogFooter>
            <Button type="submit" disabled={save.isPending || !name.trim()}>
              {t('community.playbooks.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function StartRunDialog({
  workspaceId,
  playbook,
  onClose,
}: {
  workspaceId: string;
  playbook: Playbook;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const ids = { name: useId(), channel: useId() };
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const channels = (useQuery(channelsQuery).data ?? []).filter(
    (c) =>
      c.workspace_id === workspaceId && c.can_post && c.kind !== 'direct' && c.kind !== 'group',
  );
  const [name, setName] = useState(playbook.name);
  const [channel, setChannel] = useState(channels[0]?.id ?? '');
  // The playbook may make a channel for each run.
  const own = playbook.settings?.channel === 'public' || playbook.settings?.channel === 'private';
  const start = useMutation({
    mutationFn: () => startRun(playbook.id, own ? null : channel, name.trim()),
    onSuccess: (run) => {
      applyRun(queryClient, run);
      void queryClient.invalidateQueries({ queryKey: ['runs', run.channel_id] });
      onClose();
      void navigate({ to: '/c/$channelId', params: { channelId: run.channel_id } });
    },
    onError: (err) =>
      toast.error(
        (err instanceof ApiError && err.problem.detail) || t('community.playbooks.failed'),
      ),
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('community.playbooks.startTitle', { name: playbook.name })}</DialogTitle>
          <DialogDescription>{t('community.playbooks.startHint')}</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim() && (own || channel)) start.mutate();
          }}
        >
          <div className="grid gap-1">
            <Label htmlFor={ids.name}>{t('community.playbooks.runName')}</Label>
            <Input
              id={ids.name}
              value={name}
              maxLength={120}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          {own ? (
            <p className="text-sm text-muted-foreground" role="status">
              {t(`community.runs.ownChannel_${playbook.settings?.channel}`)}
            </p>
          ) : (
            <div className="grid gap-1">
              <Label htmlFor={ids.channel}>{t('community.playbooks.channel')}</Label>
              <select
                id={ids.channel}
                className={selectClass}
                value={channel}
                onChange={(e) => setChannel(e.target.value)}
              >
                {channels.map((c) => (
                  <option key={c.id} value={c.id}>
                    #{c.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          <DialogFooter>
            <Button type="submit" disabled={start.isPending || !name.trim() || (!own && !channel)}>
              {t('community.playbooks.start')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** In the channel details: the runs of playbooks here, checked off as they go. */
export function RunsSection({ channelId, canPost }: { channelId: string; canPost: boolean }) {
  const { t } = useTranslation();
  const runs = useQuery(channelRunsQuery(channelId));
  const channel = useQuery(channelsQuery).data?.find((c) => c.id === channelId);
  const [opened, setOpened] = useState<string | null>(null);
  const list = runs.data ?? [];
  if (list.length === 0) return null;
  return (
    <section aria-labelledby="runs-title" className="flex flex-col gap-2" data-testid="runs">
      <h3 id="runs-title" className="text-[13px] font-semibold text-foreground">
        {t('community.playbooks.runs')}
      </h3>
      {list.map((r) => (
        <RunCard key={r.id} run={r} canPost={canPost} onOpen={() => setOpened(r.id)} />
      ))}
      {opened && (
        <RunDialog
          runId={opened}
          channel={{ id: channelId, can_post: canPost, can_manage: channel?.can_manage ?? false }}
          onClose={() => setOpened(null)}
        />
      )}
    </section>
  );
}

function RunCard({ run, canPost, onOpen }: { run: Run; canPost: boolean; onOpen: () => void }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(run.status === 'active');
  const total = run.checklists.reduce((n, c) => n + c.items.length, 0);
  const done = run.checklists.reduce(
    (n, c) => n + c.items.filter((i) => i.done_at || i.skipped).length,
    0,
  );
  const active = run.status === 'active';
  const check = useMutation({
    mutationFn: (c: { checklist: number; item: number; done: boolean }) => updateRunItem(run.id, c),
    onSuccess: (r) => applyRun(queryClient, r),
    onError: () => toast.error(t('community.playbooks.failed')),
  });
  const finish = useMutation({
    mutationFn: () => finishRun(run.id),
    onSuccess: (r) => applyRun(queryClient, r),
    onError: (err) =>
      toast.error(
        (err instanceof ApiError && err.problem.detail) || t('community.playbooks.failed'),
      ),
  });
  return (
    <div className="flex flex-col gap-2 rounded-lg border p-2 text-sm" data-testid="run">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex min-h-target items-center gap-2 text-start outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <span className="min-w-0 flex-1 truncate font-medium">{run.name}</span>
        <span className="text-xs text-muted-foreground tabular-nums">
          {active
            ? t('community.playbooks.progress', { done, total })
            : t('community.playbooks.finished')}
        </span>
      </button>
      {open && (
        <>
          {run.checklists.map((c, ci) => (
            <fieldset key={ci} className="flex flex-col">
              <legend className="mb-1 text-xs font-medium text-muted-foreground">{c.title}</legend>
              {c.items.map((it, ii) => (
                <label key={ii} data-target className="flex min-h-target items-center gap-2">
                  <input
                    type="checkbox"
                    data-target-exempt
                    className="size-4 accent-primary"
                    checked={!!it.done_at}
                    disabled={!active || !canPost || check.isPending}
                    onChange={(e) =>
                      check.mutate({ checklist: ci, item: ii, done: e.target.checked })
                    }
                  />
                  <span
                    className={cn(
                      it.done_at && 'text-muted-foreground line-through',
                      it.skipped && 'text-muted-foreground italic',
                    )}
                  >
                    {it.title}
                  </span>
                </label>
              ))}
            </fieldset>
          ))}
          {run.summary && (
            <p className="line-clamp-2 text-xs text-muted-foreground">{run.summary}</p>
          )}
          <div className="flex flex-wrap gap-1.5">
            <Button
              size="sm"
              variant="outline"
              aria-label={t('community.runs.openNamed', { name: run.name })}
              onClick={onOpen}
            >
              {t('community.runs.open')}
            </Button>
            {active && canPost && (
              <Button
                size="sm"
                variant="outline"
                disabled={finish.isPending}
                onClick={() => finish.mutate()}
              >
                {t('community.playbooks.finish')}
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
