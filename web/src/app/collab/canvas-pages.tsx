// SPDX-License-Identifier: AGPL-3.0-only
// The pages of a canvas tab (ADR 0069): a tree beside the canvas, the path
// above it, and the dialogs that add, rename, move and delete pages.
import { useId, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronRightIcon,
  FilePlusIcon,
  FileTextIcon,
  FolderInputIcon,
  MoreHorizontalIcon,
  PencilIcon,
  Trash2Icon,
} from 'lucide-react';
import { ApiError } from '@cenacle/core/api';
import { Button } from '@cenacle/ui/components/button';
import { ConfirmDialog } from '@cenacle/ui/components/confirm-dialog';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@cenacle/ui/components/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@cenacle/ui/components/dropdown-menu';
import { InlineError } from '@cenacle/ui/components/error-state';
import { Input } from '@cenacle/ui/components/input';
import { Label } from '@cenacle/ui/components/label';
import { cn } from '@cenacle/ui/lib/utils';
import { TemplatePicker } from './canvas-templates';
import { MAX_DEPTH, type PageTree } from './page-tree';
import { templateBody, type TemplateChoice } from './templates';
import {
  createPage,
  deletePage,
  templatesQuery,
  updatePage,
  type CanvasPage,
  type Tab,
} from './collab';

function PageLink({
  tab,
  page,
  current,
  children,
  className,
}: {
  tab: Tab;
  page?: string;
  current: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Link
      to="/c/$channelId"
      params={{ channelId: tab.channel_id }}
      search={{ tab: tab.id, page }}
      aria-current={current ? 'page' : undefined}
      className={className}
    >
      {children}
    </Link>
  );
}

/** Tab › page › page: where the open page is. */
export function PagePath({ tab, tree, current }: { tab: Tab; tree: PageTree; current: string }) {
  const { t } = useTranslation();
  const path = tree.path(current);
  if (path.length === 0) return null;
  return (
    <nav aria-label={t('collab.pages.path')}>
      <ol className="flex flex-wrap items-center gap-1 text-sm text-muted-foreground">
        <li>
          <PageLink tab={tab} current={false} className="underline-offset-2 hover:underline">
            {tab.title}
          </PageLink>
        </li>
        {path.slice(0, -1).map((p) => (
          <li key={p.id} className="flex items-center gap-1">
            <ChevronRightIcon aria-hidden className="size-3.5" strokeWidth={1.75} />
            <PageLink
              tab={tab}
              page={p.id}
              current={false}
              className="underline-offset-2 hover:underline"
            >
              {p.title}
            </PageLink>
          </li>
        ))}
      </ol>
    </nav>
  );
}

type Asked =
  | { kind: 'new'; parent: string }
  | { kind: 'rename'; page: CanvasPage }
  | { kind: 'move'; page: CanvasPage }
  | { kind: 'delete'; page: CanvasPage };

/** The tree of a tab's pages, with their actions for people who can post. */
export function PageTreeNav({
  tab,
  tree,
  current,
  canEdit,
  workspaceId,
  asked,
  setAsked,
}: {
  tab: Tab;
  tree: PageTree;
  current: string;
  canEdit: boolean;
  workspaceId: string;
  asked: Asked | null;
  setAsked: (a: Asked | null) => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['canvas-pages', tree.rootId] });
  const move = (page: CanvasPage, by: -1 | 1) => {
    const siblings = tree.children(page.parent_id);
    const i = siblings.findIndex((p) => p.id === page.id);
    const next = siblings[i + by];
    if (!next) return;
    const after = siblings[i + 2 * by];
    const position = after ? (next.position + after.position) / 2 : next.position + by;
    void updatePage(page.id, { position }).then(refresh);
  };
  const item = (page: CanvasPage): ReactNode => {
    const kids = tree.children(page.id);
    const siblings = tree.children(page.parent_id);
    const at = siblings.findIndex((p) => p.id === page.id);
    return (
      <li key={page.id}>
        <div className="group flex items-center gap-1">
          <PageLink
            tab={tab}
            page={page.id}
            current={page.id === current}
            className={cn(
              'flex min-h-target min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 text-sm hover:bg-hover',
              page.id === current && 'bg-well font-medium',
            )}
          >
            <FileTextIcon aria-hidden className="size-3.5 shrink-0" strokeWidth={1.75} />
            <span className="truncate">{page.title}</span>
          </PageLink>
          {canEdit && (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t('collab.pages.actions', { title: page.title })}
                  />
                }
              >
                <MoreHorizontalIcon strokeWidth={1.75} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {tree.depth(page.id) < MAX_DEPTH && (
                  <DropdownMenuItem onClick={() => setAsked({ kind: 'new', parent: page.id })}>
                    <FilePlusIcon strokeWidth={1.75} />
                    {t('collab.pages.newUnder')}
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onClick={() => setAsked({ kind: 'rename', page })}>
                  <PencilIcon strokeWidth={1.75} />
                  {t('collab.pages.rename')}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setAsked({ kind: 'move', page })}>
                  <FolderInputIcon strokeWidth={1.75} />
                  {t('collab.pages.move')}
                </DropdownMenuItem>
                {at > 0 && (
                  <DropdownMenuItem onClick={() => move(page, -1)}>
                    <ArrowUpIcon strokeWidth={1.75} />
                    {t('collab.pages.up')}
                  </DropdownMenuItem>
                )}
                {at < siblings.length - 1 && (
                  <DropdownMenuItem onClick={() => move(page, 1)}>
                    <ArrowDownIcon strokeWidth={1.75} />
                    {t('collab.pages.down')}
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  onClick={() => setAsked({ kind: 'delete', page })}
                >
                  <Trash2Icon strokeWidth={1.75} />
                  {t('collab.pages.delete')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
        {kids.length > 0 && (
          <ul className="ms-3 border-s border-border ps-1.5">{kids.map(item)}</ul>
        )}
      </li>
    );
  };
  return (
    <nav aria-label={t('collab.pages.of', { title: tab.title })} className="flex flex-col gap-1">
      <PageLink
        tab={tab}
        current={current === tree.rootId}
        className={cn(
          'flex min-h-target items-center rounded-md px-1.5 text-sm font-medium hover:bg-hover',
          current === tree.rootId && 'bg-well',
        )}
      >
        {tab.title}
      </PageLink>
      <ul className="flex flex-col">{tree.children(tree.rootId).map(item)}</ul>
      <PageDialogs
        tab={tab}
        tree={tree}
        current={current}
        workspaceId={workspaceId}
        asked={asked}
        setAsked={setAsked}
      />
    </nav>
  );
}

function PageDialogs({
  tab,
  tree,
  current,
  workspaceId,
  asked,
  setAsked,
}: {
  tab: Tab;
  tree: PageTree;
  current: string;
  workspaceId: string;
  asked: Asked | null;
  setAsked: (a: Asked | null) => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['canvas-pages', tree.rootId] });
  const go = (page?: string) =>
    void navigate({
      to: '/c/$channelId',
      params: { channelId: tab.channel_id },
      search: { tab: tab.id, page },
    });
  const close = () => setAsked(null);
  if (asked?.kind === 'delete') {
    return (
      <ConfirmDialog
        open
        onOpenChange={(o) => !o && close()}
        severity="s2"
        irreversible
        title={t('collab.pages.deleteTitle', { title: asked.page.title })}
        description={t('collab.pages.deleteHint')}
        confirmLabel={t('collab.pages.delete')}
        onConfirm={async () => {
          await deletePage(asked.page.id);
          // The open page went with it: its parent opens.
          if (current === asked.page.id || tree.under(current, asked.page.id)) {
            go(asked.page.parent_id === tree.rootId ? undefined : asked.page.parent_id);
          }
          await refresh();
          close();
        }}
      />
    );
  }
  if (asked?.kind === 'new') {
    return (
      <NewPageDialog
        workspaceId={workspaceId}
        onClose={close}
        onSave={async (title, body) => {
          const page = await createPage(asked.parent, body ? { title, body } : { title });
          await refresh();
          go(page.id);
        }}
      />
    );
  }
  if (asked?.kind === 'rename') {
    return (
      <PageForm
        title={t('collab.pages.renameTitle')}
        confirm={t('collab.pages.save')}
        onClose={close}
        onSave={async (fields) => {
          await updatePage(asked.page.id, { title: fields.title });
          await refresh();
        }}
        initialTitle={asked.page.title}
      />
    );
  }
  if (asked?.kind === 'move') {
    const page = asked.page;
    const height = Math.max(
      1,
      ...tree.pages
        .filter((p) => tree.under(p.id, page.id))
        .map((p) => tree.depth(p.id) - tree.depth(page.id) + 1),
    );
    const targets = [
      { id: tree.rootId, label: tab.title, depth: 0 },
      ...tree.pages
        .filter((p) => !tree.under(p.id, page.id))
        .map((p) => ({ id: p.id, label: p.title, depth: tree.depth(p.id) })),
    ].filter((p) => p.depth + height <= MAX_DEPTH && p.id !== page.parent_id);
    return (
      <PageForm
        title={t('collab.pages.moveTitle', { title: page.title })}
        confirm={t('collab.pages.moveConfirm')}
        onClose={close}
        onSave={async (fields) => {
          await updatePage(page.id, { parent_id: fields.parent });
          await refresh();
        }}
        targets={targets}
      />
    );
  }
  return null;
}

/** A page's title (rename) or its new place (move). */
function PageForm({
  title,
  confirm,
  initialTitle,
  targets,
  onClose,
  onSave,
}: {
  title: string;
  confirm: string;
  initialTitle?: string;
  targets?: { id: string; label: string; depth: number }[];
  onClose: () => void;
  onSave: (fields: { title: string; parent: string }) => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [name, setName] = useState(initialTitle ?? '');
  const [parent, setParent] = useState(targets?.[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            setBusy(true);
            setError(null);
            onSave({ title: name.trim(), parent })
              .then(onClose)
              .catch(setError)
              .finally(() => setBusy(false));
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
          {targets ? (
            targets.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('collab.pages.nowhere')}</p>
            ) : (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${id}-parent`}>{t('collab.pages.under')}</Label>
                <select
                  id={`${id}-parent`}
                  value={parent}
                  onChange={(e) => setParent(e.target.value)}
                  className="h-8 rounded-lg border border-input bg-background px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  {targets.map((p) => (
                    <option key={p.id} value={p.id}>
                      {`${'— '.repeat(p.depth)}${p.label}`}
                    </option>
                  ))}
                </select>
              </div>
            )
          ) : (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-title`}>{t('collab.pages.title')}</Label>
              <Input
                id={`${id}-title`}
                value={name}
                required
                maxLength={80}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
          )}
          {error !== null && (
            <InlineError
              title={t('collab.pages.failed')}
              problem={error instanceof ApiError ? error.problem : { status: 500 }}
            />
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t('collab.cancel')}
            </Button>
            <Button
              type="submit"
              disabled={busy || (targets ? !parent : !name.trim())}
              aria-busy={busy || undefined}
            >
              {confirm}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function NewPageDialog({
  workspaceId,
  onClose,
  onSave,
}: {
  workspaceId: string;
  onClose: () => void;
  onSave: (title: string, body: string) => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [title, setTitle] = useState('');
  const [template, setTemplate] = useState<TemplateChoice>('blank');
  const templates = useQuery(templatesQuery(workspaceId)).data;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            setBusy(true);
            setError(null);
            onSave(title.trim(), templateBody(template, templates, t))
              .then(onClose)
              .catch(setError)
              .finally(() => setBusy(false));
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('collab.pages.newTitle')}</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-title`}>{t('collab.pages.title')}</Label>
            <Input
              id={`${id}-title`}
              value={title}
              required
              maxLength={80}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>
          <TemplatePicker workspaceId={workspaceId} value={template} onChange={setTemplate} />
          {error !== null && (
            <InlineError
              title={t('collab.pages.failed')}
              problem={error instanceof ApiError ? error.problem : { status: 500 }}
              reason={
                error instanceof ApiError && error.problem.code === 'dlp_blocked'
                  ? error.problem.detail
                  : undefined
              }
            />
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t('collab.cancel')}
            </Button>
            <Button type="submit" disabled={busy || !title.trim()} aria-busy={busy || undefined}>
              {t('collab.pages.create')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export type { Asked as PageAsk };
