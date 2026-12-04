// SPDX-License-Identifier: AGPL-3.0-only
// More ways to see a list (ADR 0070): a calendar by a date column, a gallery
// of cards, a row's details with its comments, and the view editor.
import { useId, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  MessageSquareTextIcon,
  PlusIcon,
  Trash2Icon,
} from 'lucide-react';
import { ApiError } from '@cenacle/core/api';
import { useSession } from '../auth/session';
import { Button } from '@cenacle/ui/components/button';
import { ConfirmDialog } from '@cenacle/ui/components/confirm-dialog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@cenacle/ui/components/dialog';
import { InlineError } from '@cenacle/ui/components/error-state';
import { Input } from '@cenacle/ui/components/input';
import { Label } from '@cenacle/ui/components/label';
import { Skeleton } from '@cenacle/ui/components/skeleton';
import { cn } from '@cenacle/ui/lib/utils';
import { dateLocale } from '../../i18n/time-format';
import { sinceText } from '../profile/format';
import {
  createItemComment,
  createListView,
  deleteItemComment,
  deleteListView,
  itemCommentsQuery,
  STATUSES,
  updateItemComment,
  updateListView,
  type ItemList,
  type ListColumn,
  type ListItem,
  type ListViewDef,
  type ListViewInput,
} from './collab';
import { Cell } from './list-cells';
import { isoDay, monthWeeks, type ListViewFilter } from './list-filters';
import { control, useNames, useRowActions } from './list-hooks';

const MODERATED = ['automod_blocked', 'dlp_blocked', 'timed_out', 'read_only_channel'];

/** A row's value as text (names for people, words for statuses). */
function useShown() {
  const { t, i18n } = useTranslation();
  const { name } = useNames();
  const day = new Intl.DateTimeFormat(dateLocale(i18n.language), { dateStyle: 'medium' });
  return (c: ListColumn, v: string) =>
    !v
      ? ''
      : c.kind === 'person'
        ? name(v)
        : c.kind === 'status'
          ? t(`collab.status.${v}`)
          : c.kind === 'date'
            ? day.format(new Date(`${v}T00:00`))
            : c.kind === 'checkbox'
              ? v === 'true'
                ? '✓'
                : ''
              : v;
}

// --- a row's details and comments -----------------------------------------------------

export function RowDetail({
  list,
  item,
  onClose,
}: {
  list: ItemList;
  item: ListItem;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const queryClient = useQueryClient();
  const { change } = useRowActions(list);
  const comments = useQuery(itemCommentsQuery(item.id));
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [deleting, setDeleting] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['item-comments', item.id] });
  const send = (e: FormEvent) => {
    e.preventDefault();
    if (!body.trim() || busy) return;
    setBusy(true);
    setError(null);
    createItemComment(item.id, body.trim())
      .then(() => {
        setBody('');
        void queryClient.invalidateQueries({ queryKey: ['list', list.id] });
        return refresh();
      })
      .catch(setError)
      .finally(() => setBusy(false));
  };
  const problem = error instanceof ApiError ? error.problem : error ? { status: 500 } : null;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl" data-testid="row-detail">
        <DialogHeader>
          <DialogTitle>{item.title}</DialogTitle>
          <DialogDescription>{t('collab.rows.hint')}</DialogDescription>
        </DialogHeader>
        {list.columns.length > 0 && (
          <dl className="grid grid-cols-[minmax(6rem,auto)_1fr] items-center gap-x-3 gap-y-1">
            {list.columns.map((c) => (
              <div key={c.id} className="contents">
                <dt className="text-sm text-muted-foreground">{c.name}</dt>
                <dd>
                  <Cell
                    column={c}
                    item={item}
                    label={c.name}
                    disabled={!list.can_edit}
                    onChange={(v) => void change(item, { values: { [c.id]: v } })}
                  />
                </dd>
              </div>
            ))}
          </dl>
        )}
        <section aria-labelledby={`${id}-comments`} className="flex flex-col gap-3">
          <h3 id={`${id}-comments`} className="flex items-center gap-2 text-sm font-medium">
            <MessageSquareTextIcon aria-hidden className="size-4" strokeWidth={1.75} />
            {t('collab.rows.comments')}
          </h3>
          {comments.isPending ? (
            <Skeleton className="h-12" />
          ) : comments.isError ? (
            <InlineError
              title={t('collab.comments.loadFailed')}
              problem={
                comments.error instanceof ApiError ? comments.error.problem : { status: 500 }
              }
            />
          ) : comments.data.length === 0 ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t('collab.rows.noComments')}
            </p>
          ) : (
            <ul className="flex flex-col gap-3">
              {comments.data.map((c) => (
                <li key={c.id} className="grid gap-1" data-testid="row-comment">
                  <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
                    <span className="font-medium">
                      {c.author?.display_name ?? t('collab.comments.someone')}
                    </span>
                    <time dateTime={c.created_at} className="text-xs text-muted-foreground">
                      {sinceText(new Date(c.created_at), i18n.language)}
                      {c.edited_at && ` · ${t('collab.comments.edited')}`}
                    </time>
                  </p>
                  {editing === c.id ? (
                    <form
                      className="grid gap-1.5"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void updateItemComment(c.id, draft.trim())
                          .then(() => {
                            setEditing(null);
                            return refresh();
                          })
                          .catch(setError);
                      }}
                    >
                      <textarea
                        aria-label={t('collab.comments.editLabel')}
                        rows={2}
                        maxLength={4000}
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        className="w-full resize-y rounded-lg border border-input bg-background px-2.5 py-1.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                      />
                      <div className="flex justify-end gap-2">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => setEditing(null)}
                        >
                          {t('collab.cancel')}
                        </Button>
                        <Button type="submit" size="sm" disabled={!draft.trim()}>
                          {t('collab.comments.save')}
                        </Button>
                      </div>
                    </form>
                  ) : (
                    <p className="text-sm break-words whitespace-pre-wrap">{c.body}</p>
                  )}
                  {editing !== c.id && (c.can_edit || c.can_delete) && (
                    <div className="flex gap-1">
                      {c.can_edit && (
                        <Button
                          variant="ghost"
                          size="xs"
                          onClick={() => {
                            setDraft(c.body);
                            setEditing(c.id);
                          }}
                        >
                          {t('collab.comments.edit')}
                        </Button>
                      )}
                      {c.can_delete && (
                        <Button variant="ghost" size="xs" onClick={() => setDeleting(c.id)}>
                          {t('collab.comments.delete')}
                        </Button>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          {list.can_edit && (
            <form onSubmit={send} className="grid gap-1.5">
              <label htmlFor={`${id}-new`} className="sr-only">
                {t('collab.comments.new')}
              </label>
              <textarea
                id={`${id}-new`}
                rows={2}
                maxLength={4000}
                value={body}
                placeholder={t('collab.comments.new')}
                onChange={(e) => setBody(e.target.value)}
                className="w-full resize-y rounded-lg border border-input bg-background px-2.5 py-1.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
              />
              {problem && (
                <InlineError
                  title={t('collab.comments.failed')}
                  problem={problem}
                  reason={
                    error instanceof ApiError && MODERATED.includes(error.problem.code ?? '')
                      ? error.problem.detail
                      : undefined
                  }
                />
              )}
              <Button
                type="submit"
                size="sm"
                className="justify-self-end"
                disabled={busy || !body.trim()}
                aria-busy={busy || undefined}
              >
                {t('collab.comments.send')}
              </Button>
            </form>
          )}
        </section>
        <ConfirmDialog
          open={deleting !== null}
          onOpenChange={(o) => !o && setDeleting(null)}
          severity="s2"
          irreversible
          title={t('collab.comments.deleteTitle')}
          description={t('collab.comments.deleteReply')}
          confirmLabel={t('collab.comments.delete')}
          onConfirm={async () => {
            if (!deleting) return;
            await deleteItemComment(deleting);
            await refresh();
            void queryClient.invalidateQueries({ queryKey: ['list', list.id] });
            setDeleting(null);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

/** A row's button: its title, opening its details. */
function RowButton({ item, onOpen }: { item: ListItem; onOpen: (item: ListItem) => void }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={() => onOpen(item)}
      className="flex min-h-target w-full items-center gap-1 rounded-md bg-well px-1.5 text-start text-xs hover:bg-hover"
    >
      <span className="min-w-0 flex-1 truncate">{item.title}</span>
      {(item.comment_count ?? 0) > 0 && (
        <span className="flex items-center gap-0.5 text-muted-foreground">
          <MessageSquareTextIcon aria-hidden className="size-3" strokeWidth={1.75} />
          <span className="sr-only">
            {t('collab.rows.commentCount', { count: item.comment_count })}
          </span>
          <span aria-hidden>{item.comment_count}</span>
        </span>
      )}
    </button>
  );
}

// --- calendar ---------------------------------------------------------------------------

export function CalendarLayout({
  list,
  items,
  column,
  onOpen,
}: {
  list: ItemList;
  items: ListItem[];
  column: ListColumn;
  onOpen: (item: ListItem) => void;
}) {
  const { t, i18n } = useTranslation();
  const { add } = useRowActions(list);
  const locale = dateLocale(i18n.language);
  const today = isoDay(new Date());
  const [month, setMonth] = useState(() => {
    const d = new Date();
    return { year: d.getFullYear(), month: d.getMonth() };
  });
  const weeks = monthWeeks(month.year, month.month);
  const byDay = new Map<string, ListItem[]>();
  for (const i of items) {
    const v = i.values[column.id];
    if (v) byDay.set(v, [...(byDay.get(v) ?? []), i]);
  }
  const undated = items.filter((i) => !i.values[column.id]);
  const title = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' }).format(
    new Date(month.year, month.month, 1),
  );
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short' });
  const longDay = new Intl.DateTimeFormat(locale, { dateStyle: 'full' });
  const shift = (by: number) =>
    setMonth(({ year, month: m }) => {
      const d = new Date(year, m + by, 1);
      return { year: d.getFullYear(), month: d.getMonth() };
    });
  const [adding, setAdding] = useState<string | null>(null);
  return (
    <div
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto px-6 pb-6"
      data-testid="calendar"
    >
      <div className="flex items-center gap-2">
        <Button
          variant="ghost"
          size="icon"
          aria-label={t('collab.views.previousMonth')}
          onClick={() => shift(-1)}
        >
          <ChevronLeftIcon strokeWidth={1.75} />
        </Button>
        <h3 className="min-w-40 text-center text-sm font-medium" aria-live="polite">
          {title}
        </h3>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t('collab.views.nextMonth')}
          onClick={() => shift(1)}
        >
          <ChevronRightIcon strokeWidth={1.75} />
        </Button>
        <Button
          variant="outline"
          onClick={() => setMonth({ year: new Date().getFullYear(), month: new Date().getMonth() })}
        >
          {t('collab.views.thisMonth')}
        </Button>
      </div>
      <table className="w-full table-fixed border-collapse text-sm max-sm:hidden">
        <caption className="sr-only">
          {t('collab.views.calendarOf', { column: column.name, month: title })}
        </caption>
        <thead>
          <tr>
            {weeks[0]!.map((d) => (
              <th key={d} scope="col" className="pb-1 text-xs font-medium text-muted-foreground">
                {weekday.format(new Date(`${d}T00:00`))}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((week) => (
            <tr key={week[0]}>
              {week.map((d) => {
                const inMonth = new Date(`${d}T00:00`).getMonth() === month.month;
                const rows = byDay.get(d) ?? [];
                return (
                  <td
                    key={d}
                    className={cn(
                      'h-24 border border-border p-1 align-top',
                      !inMonth && 'bg-muted/30 text-muted-foreground',
                    )}
                  >
                    <div className="flex items-center justify-between">
                      <span
                        className={cn(
                          'grid size-6 place-items-center rounded-full text-xs',
                          d === today && 'bg-primary font-semibold text-primary-foreground',
                        )}
                        aria-label={longDay.format(new Date(`${d}T00:00`))}
                      >
                        {Number(d.slice(8))}
                      </span>
                      {list.can_edit && (
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          aria-label={t('collab.views.addOn', {
                            day: longDay.format(new Date(`${d}T00:00`)),
                          })}
                          onClick={() => setAdding(d)}
                        >
                          <PlusIcon strokeWidth={1.75} />
                        </Button>
                      )}
                    </div>
                    <ul className="mt-1 flex flex-col gap-0.5">
                      {rows.map((i) => (
                        <li key={i.id}>
                          <RowButton item={i} onOpen={onOpen} />
                        </li>
                      ))}
                    </ul>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {/* Phones: the month's days with rows, in order. */}
      <ol className="flex flex-col gap-3 sm:hidden">
        {weeks
          .flat()
          .filter((d) => new Date(`${d}T00:00`).getMonth() === month.month && byDay.has(d))
          .map((d) => (
            <li key={d}>
              <h4 className="text-xs font-medium text-muted-foreground">
                {longDay.format(new Date(`${d}T00:00`))}
              </h4>
              <ul className="mt-1 flex flex-col gap-1">
                {byDay.get(d)!.map((i) => (
                  <li key={i.id}>
                    <RowButton item={i} onOpen={onOpen} />
                  </li>
                ))}
              </ul>
            </li>
          ))}
      </ol>
      {undated.length > 0 && (
        <section aria-label={t('collab.views.undated', { column: column.name })}>
          <h3 className="text-xs font-medium text-muted-foreground">
            {t('collab.views.undated', { column: column.name })}
          </h3>
          <ul className="mt-1 grid gap-1 sm:grid-cols-3">
            {undated.map((i) => (
              <li key={i.id}>
                <RowButton item={i} onOpen={onOpen} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {adding && (
        <AddOnDay
          day={longDay.format(new Date(`${adding}T00:00`))}
          onClose={() => setAdding(null)}
          onAdd={(title) => add(title, { [column.id]: adding })}
        />
      )}
    </div>
  );
}

function AddOnDay({
  day,
  onClose,
  onAdd,
}: {
  day: string;
  onClose: () => void;
  onAdd: (title: string) => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [title, setTitle] = useState('');
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!title.trim()) return;
            void onAdd(title.trim()).then(onClose);
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('collab.views.addOn', { day })}</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={id}>{t('collab.list.title')}</Label>
            <Input
              id={id}
              value={title}
              required
              maxLength={500}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t('collab.cancel')}
            </Button>
            <Button type="submit" disabled={!title.trim()}>
              {t('collab.list.add')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// --- gallery ---------------------------------------------------------------------------

export function GalleryLayout({
  list,
  items,
  fields,
  onOpen,
}: {
  list: ItemList;
  items: ListItem[];
  fields: string[];
  onOpen: (item: ListItem) => void;
}) {
  const { t } = useTranslation();
  const shown = useShown();
  const columns = fields
    .map((f) => list.columns.find((c) => c.id === f))
    .filter((c): c is ListColumn => !!c);
  return (
    <div className="min-h-0 flex-1 overflow-auto px-6 pb-6">
      {items.length === 0 ? (
        <p role="status" className="py-8 text-center text-sm text-muted-foreground">
          {t('collab.views.nothing')}
        </p>
      ) : (
        <ul
          className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
          data-testid="gallery"
        >
          {items.map((i) => (
            <li key={i.id}>
              <button
                type="button"
                onClick={() => onOpen(i)}
                className="flex h-full w-full flex-col gap-2 rounded-[10px] border border-border bg-card p-3 text-start text-sm hover:bg-hover focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
              >
                <span className="font-medium break-words">{i.title}</span>
                {columns.length > 0 && (
                  <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-xs">
                    {columns.map((c) => (
                      <div key={c.id} className="contents">
                        <dt className="text-muted-foreground">{c.name}</dt>
                        <dd className="truncate">{shown(c, i.values[c.id] ?? '') || '—'}</dd>
                      </div>
                    ))}
                  </dl>
                )}
                {(i.comment_count ?? 0) > 0 && (
                  <span className="text-xs text-muted-foreground">
                    {t('collab.rows.commentCount', { count: i.comment_count })}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// --- the view editor --------------------------------------------------------------------

const LAYOUTS = ['table', 'board', 'calendar', 'gallery'] as const;
const OPS: ListViewFilter['op'][] = [
  'is',
  'is_not',
  'contains',
  'empty',
  'not_empty',
  'before',
  'after',
  'me',
];

/** The operators that make sense for a column. */
function opsFor(kind: ListColumn['kind'] | 'title'): ListViewFilter['op'][] {
  return OPS.filter((op) =>
    op === 'before' || op === 'after'
      ? kind === 'date'
      : op === 'me'
        ? kind === 'person'
        : op === 'contains'
          ? kind === 'title' || kind === 'text'
          : true,
  );
}

export function ViewEditor({
  list,
  view,
  onClose,
  onSaved,
}: {
  list: ItemList;
  view: ListViewDef | null;
  onClose: () => void;
  onSaved: (view: ListViewDef | null) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const self = useSession().user.id;
  const { people } = useNames();
  const queryClient = useQueryClient();
  const groupable = list.columns.filter((c) => c.kind === 'status' || c.kind === 'select');
  const dated = list.columns.filter((c) => c.kind === 'date');
  const [name, setName] = useState(view?.name ?? '');
  const [layout, setLayout] = useState<ListViewInput['layout']>(view?.layout ?? 'table');
  const [filters, setFilters] = useState<ListViewFilter[]>(view?.config.filters ?? []);
  const [sort, setSort] = useState(view?.config.sort?.column ?? '');
  const [desc, setDesc] = useState(view?.config.sort?.desc ?? false);
  const [group, setGroup] = useState(view?.config.group ?? groupable[0]?.id ?? '');
  const [date, setDate] = useState(view?.config.date ?? dated[0]?.id ?? '');
  const [fields, setFields] = useState<string[]>(
    view?.config.fields ?? list.columns.slice(0, 3).map((c) => c.id),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [confirm, setConfirm] = useState(false);
  const kindOf = (column: string) =>
    column === 'title'
      ? ('title' as const)
      : (list.columns.find((c) => c.id === column)?.kind ?? 'text');
  const columnName = (column: string) =>
    column === 'title'
      ? t('collab.list.title')
      : (list.columns.find((c) => c.id === column)?.name ?? '');
  const patch = (i: number, p: Partial<ListViewFilter>) =>
    setFilters((cur) => cur.map((f, j) => (j === i ? { ...f, ...p } : f)));
  const unavailable =
    (layout === 'board' && groupable.length === 0) || (layout === 'calendar' && dated.length === 0);
  const save = (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const input: ListViewInput = {
      name: name.trim(),
      layout,
      config: {
        filters,
        ...(sort ? { sort: { column: sort, desc } } : {}),
        ...(layout === 'board' ? { group } : {}),
        ...(layout === 'calendar' ? { date } : {}),
        ...(layout === 'gallery' ? { fields } : {}),
      },
    };
    (view ? updateListView(view.id, input) : createListView(list.id, input))
      .then((saved) => {
        void queryClient.invalidateQueries({ queryKey: ['list', list.id] });
        onSaved(saved);
        onClose();
      })
      .catch(setError)
      .finally(() => setBusy(false));
  };
  const valueInput = (f: ListViewFilter, i: number) => {
    const kind = kindOf(f.column);
    const label = t('collab.views.value', { n: i + 1 });
    if (f.op === 'empty' || f.op === 'not_empty' || f.op === 'me') return null;
    if (f.op === 'before' || f.op === 'after') {
      return (
        <div className="flex items-center gap-2">
          <label className="flex min-h-target items-center gap-1.5 text-sm">
            <input
              type="checkbox"
              className="size-4 accent-primary"
              checked={f.value === 'today'}
              onChange={(e) => patch(i, { value: e.target.checked ? 'today' : '' })}
            />
            {t('collab.views.today')}
          </label>
          {f.value !== 'today' && (
            <input
              type="date"
              aria-label={label}
              className={control}
              value={f.value ?? ''}
              onChange={(e) => patch(i, { value: e.target.value })}
            />
          )}
        </div>
      );
    }
    const column = list.columns.find((c) => c.id === f.column);
    const options: [string, string][] | null =
      kind === 'status'
        ? STATUSES.map((s) => [s, t(`collab.status.${s}`)])
        : kind === 'select'
          ? (column?.options ?? []).map((o) => [o, o])
          : kind === 'person'
            ? people.map((p) => [p.id, p.id === self ? t('collab.views.me') : p.display_name])
            : kind === 'checkbox'
              ? [['true', '✓']]
              : null;
    return options ? (
      <select
        aria-label={label}
        className={control}
        value={f.value ?? ''}
        onChange={(e) => patch(i, { value: e.target.value })}
      >
        <option value="">—</option>
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    ) : (
      <Input
        aria-label={label}
        value={f.value ?? ''}
        maxLength={200}
        onChange={(e) => patch(i, { value: e.target.value })}
      />
    );
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="max-h-[90svh] overflow-y-auto sm:max-w-2xl"
        data-testid="view-editor"
      >
        <form className="flex flex-col gap-4" onSubmit={save}>
          <DialogHeader>
            <DialogTitle>
              {view ? t('collab.views.editTitle') : t('collab.views.newTitle')}
            </DialogTitle>
            <DialogDescription>{t('collab.views.hint')}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-name`}>{t('collab.views.name')}</Label>
            <Input
              id={`${id}-name`}
              value={name}
              required
              maxLength={80}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">{t('collab.views.layout')}</legend>
            <div className="flex flex-wrap gap-3">
              {LAYOUTS.map((l) => (
                <label key={l} className="flex min-h-target items-center gap-1.5 text-sm">
                  <input
                    type="radio"
                    name={`${id}-layout`}
                    className="size-4 accent-primary"
                    checked={layout === l}
                    onChange={() => setLayout(l)}
                  />
                  {t(`collab.views.layouts.${l}`)}
                </label>
              ))}
            </div>
            {unavailable && (
              <p className="text-sm text-muted-foreground" role="status">
                {layout === 'board' ? t('collab.views.needGroup') : t('collab.views.needDate')}
              </p>
            )}
            {layout === 'board' && groupable.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${id}-group`}>{t('collab.views.group')}</Label>
                <select
                  id={`${id}-group`}
                  className={control}
                  value={group}
                  onChange={(e) => setGroup(e.target.value)}
                >
                  {groupable.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {layout === 'calendar' && dated.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${id}-date`}>{t('collab.views.date')}</Label>
                <select
                  id={`${id}-date`}
                  className={control}
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                >
                  {dated.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {layout === 'gallery' && (
              <fieldset className="flex flex-col gap-1">
                <legend className="mb-1 text-sm">{t('collab.views.fields')}</legend>
                <div className="flex flex-wrap gap-x-4">
                  {list.columns.map((c) => (
                    <label key={c.id} className="flex min-h-target items-center gap-1.5 text-sm">
                      <input
                        type="checkbox"
                        className="size-4 accent-primary"
                        checked={fields.includes(c.id)}
                        disabled={!fields.includes(c.id) && fields.length >= 6}
                        onChange={(e) =>
                          setFields((cur) =>
                            e.target.checked ? [...cur, c.id] : cur.filter((f) => f !== c.id),
                          )
                        }
                      />
                      {c.name}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
          </fieldset>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">{t('collab.views.filters')}</legend>
            {filters.length === 0 && (
              <p className="text-sm text-muted-foreground">{t('collab.views.noFilters')}</p>
            )}
            {filters.map((f, i) => (
              <div
                key={i}
                className="grid items-center gap-2 sm:grid-cols-[1fr_1fr_1fr_auto]"
                data-testid="view-filter"
              >
                <select
                  aria-label={t('collab.views.column', { n: i + 1 })}
                  className={control}
                  value={f.column}
                  onChange={(e) => {
                    const ops = opsFor(kindOf(e.target.value));
                    patch(i, {
                      column: e.target.value,
                      op: ops.includes(f.op) ? f.op : ops[0]!,
                      value: '',
                    });
                  }}
                >
                  <option value="title">{t('collab.list.title')}</option>
                  {list.columns.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <select
                  aria-label={t('collab.views.op', { n: i + 1 })}
                  className={control}
                  value={f.op}
                  onChange={(e) =>
                    patch(i, { op: e.target.value as ListViewFilter['op'], value: '' })
                  }
                >
                  {opsFor(kindOf(f.column)).map((op) => (
                    <option key={op} value={op}>
                      {t(`collab.views.ops.${op}`)}
                    </option>
                  ))}
                </select>
                <div>{valueInput(f, i)}</div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('collab.views.removeFilter', { column: columnName(f.column) })}
                  onClick={() => setFilters((cur) => cur.filter((_, j) => j !== i))}
                >
                  <Trash2Icon strokeWidth={1.75} />
                </Button>
              </div>
            ))}
            <Button
              type="button"
              variant="outline"
              className="self-start"
              disabled={filters.length >= 10}
              onClick={() =>
                setFilters((cur) => [...cur, { column: 'title', op: 'contains', value: '' }])
              }
            >
              <PlusIcon strokeWidth={1.75} />
              {t('collab.views.addFilter')}
            </Button>
          </fieldset>
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-sort`}>{t('collab.views.sort')}</Label>
              <select
                id={`${id}-sort`}
                className={control}
                value={sort}
                onChange={(e) => setSort(e.target.value)}
              >
                <option value="">{t('collab.views.listOrder')}</option>
                <option value="title">{t('collab.list.title')}</option>
                {list.columns.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            {sort && (
              <label className="flex min-h-target items-center gap-1.5 self-end text-sm">
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  checked={desc}
                  onChange={(e) => setDesc(e.target.checked)}
                />
                {t('collab.views.descending')}
              </label>
            )}
          </div>
          {error !== null && (
            <InlineError
              title={t('collab.views.saveFailed')}
              problem={error instanceof ApiError ? error.problem : { status: 500 }}
              reason={error instanceof ApiError ? error.problem.detail : undefined}
            />
          )}
          <DialogFooter className="sm:justify-between">
            {view?.can_edit ? (
              <Button type="button" variant="ghost" onClick={() => setConfirm(true)}>
                <Trash2Icon strokeWidth={1.75} />
                {t('collab.views.delete')}
              </Button>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={onClose}>
                {t('collab.cancel')}
              </Button>
              <Button
                type="submit"
                disabled={busy || !name.trim() || unavailable}
                aria-busy={busy || undefined}
              >
                {t('collab.views.save')}
              </Button>
            </div>
          </DialogFooter>
        </form>
        {view && (
          <ConfirmDialog
            open={confirm}
            onOpenChange={setConfirm}
            severity="s2"
            irreversible
            title={t('collab.views.deleteTitle', { name: view.name })}
            description={t('collab.views.deleteHint')}
            confirmLabel={t('collab.views.delete')}
            onConfirm={async () => {
              await deleteListView(view.id);
              await queryClient.invalidateQueries({ queryKey: ['list', list.id] });
              onSaved(null);
              onClose();
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
