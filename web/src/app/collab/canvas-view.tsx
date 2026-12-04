// SPDX-License-Identifier: AGPL-3.0-only
import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  CheckIcon,
  EyeIcon,
  FilePlusIcon,
  HistoryIcon,
  LayoutTemplateIcon,
  MoreHorizontalIcon,
  MessageSquarePlusIcon,
  MessageSquareTextIcon,
  PencilIcon,
  PencilLineIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '@cenacle/core/api';
import type { SharedDoc } from '@cenacle/core/collab';
import { Button } from '@cenacle/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@cenacle/ui/components/dropdown-menu';
import { InlineError } from '@cenacle/ui/components/error-state';
import { Skeleton } from '@cenacle/ui/components/skeleton';
import { useSession } from '../auth/session';
import { useActiveWorkspace } from '../chat/active-workspace';
import { channelsQuery } from '../chat/data';
import { CanvasWriteButton, DocumentAIButton } from '../ai/ai-ui';
import { canvasAI } from '../ai/ai';
import { MessageBody } from '../chat/markdown/message-body';
import { sinceText } from '../profile/format';
import { CanvasComments, type Passage } from './canvas-comments';
import type { CanvasEditorHandle, CommentMark } from './canvas-editor';
import { CanvasHistoryDialog } from './canvas-history';
import { PagePath, PageTreeNav, type PageAsk } from './canvas-pages';
import { usePageTree } from './page-tree';
import { SaveTemplateDialog } from './canvas-templates';
import {
  bodyOf,
  CANVAS_MAX,
  cursorColor,
  decodeAnchor,
  encodeAnchor,
  replaceText,
  useSharedCanvas,
} from './canvas-shared';
import { canvasQuery, commentsQuery, type Canvas, type Tab } from './collab';

const CanvasEditor = lazy(() => import('./canvas-editor'));

/** A canvas: Markdown written together (ADR 0068), shown live to its readers. */
export function CanvasView({ canvasId, tab }: { canvasId: string; tab: Tab }) {
  const { t } = useTranslation();
  const query = useQuery(canvasQuery(canvasId));
  const canvas = query.data;
  if (query.isPending) {
    return (
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 p-6">
        <Skeleton className="h-8 w-1/2" />
        <Skeleton className="h-40" />
      </div>
    );
  }
  if (!canvas) {
    return (
      <div className="p-6">
        <InlineError
          title={t('collab.canvas.loadFailed')}
          problem={query.error instanceof ApiError ? query.error.problem : { status: 500 }}
        />
      </div>
    );
  }
  // A replaced document starts over.
  return <SharedCanvasView key={canvas.doc_id} canvas={canvas} tab={tab} />;
}

/** The names of the others editing, from the document's presence. */
function useEditors(doc: SharedDoc | null): string[] {
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    if (!doc) return;
    const { awareness } = doc;
    const update = () => {
      const seen = new Map<string, string>();
      awareness.getStates().forEach((state, client) => {
        const user = state.user as { id?: string; name?: string } | undefined;
        if (client !== doc.doc.clientID && user?.id && user.name) seen.set(user.id, user.name);
      });
      setNames([...seen.values()]);
    };
    awareness.on('change', update);
    update();
    return () => awareness.off('change', update);
  }, [doc]);
  return names;
}

function SharedCanvasView({ canvas, tab }: { canvas: Canvas; tab: Tab }) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const session = useSession();
  const self = session.user.id;
  const shared = useSharedCanvas(canvas.doc_id, canvas.body);
  const { doc, status } = shared;
  const text = shared.text ?? canvas.body;
  const loaded = shared.loaded;
  const canEdit = canvas.can_edit && loaded && status !== 'readonly' && status !== 'error';
  const [editMode, setEditing] = useState(false);
  // The editor leaves when the person can no longer edit (e.g. removed).
  const editing = editMode && (canEdit || !loaded);
  const [preview, setPreview] = useState(false);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [passage, setPassage] = useState<Passage | null>(null);
  const editor = useRef<CanvasEditorHandle>(null);
  const article = useRef<HTMLElement>(null);
  const editors = useEditors(doc);
  const tree = usePageTree(tab);
  const [asked, setAsked] = useState<PageAsk | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [templateOpen, setTemplateOpen] = useState(false);
  const channels = useQuery(channelsQuery).data;
  const active = useActiveWorkspace();
  const workspaceId =
    channels?.find((c) => c.id === canvas.channel_id)?.workspace_id ?? active.id ?? '';
  const hasPages = (tree?.pages.length ?? 0) > 0;
  const comments = useQuery(commentsQuery(canvas.id));
  const open = (comments.data ?? []).filter((c) => !c.parent_id && !c.resolved_at);

  // Others see one's cursor only while one edits.
  useEffect(() => {
    if (!doc) return;
    if (editing) {
      doc.awareness.setLocalStateField('user', {
        id: self,
        name: session.user.display_name,
        ...cursorColor(self),
      });
    } else {
      doc.awareness.setLocalState(null);
    }
  }, [doc, editing, self, session.user.display_name]);

  const marks = useMemo<CommentMark[]>(() => {
    if (!doc || !editing) return [];
    return open.flatMap((c) => {
      const at = c.anchor ? decodeAnchor(doc.doc, c.anchor) : null;
      return at ? [{ id: c.id, ...at }] : [];
    });
    // Positions are taken when the comments change; the editor moves them with the text.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, editing, comments.data]);

  const stop = () => {
    setEditing(false);
    setPreview(false);
    void doc?.snapshotNow().catch(() => undefined);
  };
  // Comment on the chosen passage: the editor's selection, or text selected on the page.
  const passageNow = (): Passage | null => {
    let chosen: Passage | null = null;
    if (editing && editor.current && doc) {
      const sel = editor.current.selection();
      if (sel?.text.trim()) {
        chosen = {
          quote: sel.text.trim().slice(0, 500),
          anchor: encodeAnchor(bodyOf(doc.doc), sel.from, sel.to),
        };
      }
    } else {
      const sel = window.getSelection();
      const quote = sel?.toString().trim().slice(0, 500);
      if (quote && sel && article.current?.contains(sel.anchorNode)) {
        const at = text.indexOf(quote);
        chosen = {
          quote,
          anchor: at >= 0 && doc ? encodeAnchor(bodyOf(doc.doc), at, at + quote.length) : undefined,
        };
      }
    }
    return chosen;
  };
  // A tap on a touch screen clears the selection before the click: it is read on the way down.
  const picked = useRef<Passage | null>(null);
  const pick = () => {
    picked.current = passageNow();
  };
  const commentOn = () => {
    setPassage(passageNow() ?? picked.current);
    picked.current = null;
    setCommentsOpen(true);
  };
  const restore = (old: string) => {
    if (!doc) return;
    // The text as it is now is kept as a version first, so the restore can be undone.
    void doc
      .snapshotNow()
      .catch(() => undefined)
      .then(() => replaceText(doc.doc, old));
  };

  const others =
    editors.length > 0
      ? t('collab.canvas.editing', { names: editors.join(', '), count: editors.length })
      : null;
  const saved = editing
    ? status === 'saving'
      ? t('collab.canvas.saving')
      : status === 'offline'
        ? t('collab.canvas.offline')
        : status === 'error'
          ? t('collab.canvas.saveFailed')
          : t('collab.canvas.saved')
    : canvas.updated_by && text
      ? t('collab.canvas.editedBy', {
          name: canvas.updated_by.display_name,
          when: sinceText(new Date(canvas.updated_at), i18n.language),
        })
      : null;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-4 p-6 lg:flex-row lg:items-start">
        {tree && (hasPages || asked) && (
          <aside className="lg:sticky lg:top-0 lg:w-56 lg:shrink-0" data-testid="canvas-pages">
            <details open className="group lg:[&>summary]:hidden">
              <summary className="min-h-target cursor-pointer py-1 text-sm font-medium">
                {t('collab.pages.summary', { count: tree.pages.length })}
              </summary>
              <PageTreeNav
                tab={tab}
                tree={tree}
                current={canvas.id}
                canEdit={canvas.can_edit}
                workspaceId={workspaceId}
                asked={asked}
                setAsked={setAsked}
              />
            </details>
          </aside>
        )}
        <article
          ref={article}
          aria-labelledby={`${id}-title`}
          className="mx-auto flex w-full max-w-3xl min-w-0 flex-1 flex-col gap-4"
          data-testid="canvas"
        >
          {tree && <PagePath tab={tab} tree={tree} current={canvas.id} />}
          <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <h2 id={`${id}-title`} className="font-display text-2xl font-medium">
              {canvas.title}
            </h2>
            <p className="min-w-0 flex-1 text-sm text-muted-foreground" role="status">
              {[saved, others].filter(Boolean).join(' · ')}
            </p>
            {editing ? (
              <div className="flex flex-wrap gap-2">
                <CanvasWriteButton
                  canvasId={canvas.id}
                  draft={() => (doc ? bodyOf(doc.doc).toString() : text)}
                  onInsert={(s) => editor.current?.insert(s)}
                />
                <Button variant="ghost" onPointerDown={pick} onClick={commentOn}>
                  <MessageSquarePlusIcon strokeWidth={1.75} />
                  {t('collab.comments.comment')}
                </Button>
                <Button
                  variant="ghost"
                  aria-pressed={preview}
                  onClick={() => setPreview((p) => !p)}
                >
                  <EyeIcon strokeWidth={1.75} />
                  {t('collab.canvas.preview')}
                </Button>
                <Button onClick={stop}>
                  <CheckIcon strokeWidth={1.75} />
                  {t('collab.canvas.done')}
                </Button>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                {text.trim() && (
                  <DocumentAIButton name={canvas.title} request={(r) => canvasAI(canvas.id, r)} />
                )}
                <Button
                  variant="ghost"
                  aria-pressed={commentsOpen}
                  onPointerDown={pick}
                  onClick={() => (commentsOpen ? setCommentsOpen(false) : commentOn())}
                >
                  <MessageSquareTextIcon strokeWidth={1.75} />
                  {open.length > 0
                    ? t('collab.comments.count', { count: open.length })
                    : t('collab.comments.title')}
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={t('collab.canvas.more', { title: canvas.title })}
                      />
                    }
                  >
                    <MoreHorizontalIcon strokeWidth={1.75} />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {canvas.can_edit && tree && tree.depth(canvas.id) < 5 && (
                      <DropdownMenuItem
                        onClick={() => setAsked({ kind: 'new', parent: canvas.id })}
                      >
                        <FilePlusIcon strokeWidth={1.75} />
                        {t('collab.pages.new')}
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem onClick={() => setHistoryOpen(true)}>
                      <HistoryIcon strokeWidth={1.75} />
                      {t('collab.history.open')}
                    </DropdownMenuItem>
                    {canvas.can_edit && text.trim() && (
                      <DropdownMenuItem onClick={() => setTemplateOpen(true)}>
                        <LayoutTemplateIcon strokeWidth={1.75} />
                        {t('collab.templates.save')}
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
                {canvas.can_edit && (
                  <Button
                    variant="outline"
                    onClick={() => setEditing(true)}
                    disabled={!canEdit}
                    aria-busy={!loaded || undefined}
                  >
                    <PencilIcon strokeWidth={1.75} />
                    {t('collab.canvas.edit')}
                  </Button>
                )}
              </div>
            )}
          </header>
          {editing && text.length >= CANVAS_MAX && (
            <p role="status" className="text-sm text-muted-foreground">
              {t('collab.canvas.full')}
            </p>
          )}
          {editing && doc && (
            <div hidden={preview}>
              <Suspense fallback={<Skeleton className="h-[60vh]" />}>
                <CanvasEditor
                  ref={editor}
                  ytext={bodyOf(doc.doc)}
                  awareness={doc.awareness}
                  readOnly={!canEdit}
                  marks={marks}
                  describedBy={`${id}-hint`}
                />
              </Suspense>
              <p id={`${id}-hint`} className="mt-2 text-xs text-muted-foreground">
                {t('collab.canvas.hint')}
              </p>
            </div>
          )}
          {(!editing || preview) &&
            (text ? (
              <div className="rounded-lg [&_ol]:list-decimal [&_ol]:ps-6 [&_ul]:list-disc [&_ul]:ps-6 [&>div>*+*]:mt-3">
                <MessageBody body={text} mentions={[]} selfId={self} document />
              </div>
            ) : (
              <div
                role="status"
                className="flex flex-col items-center gap-3 rounded-[10px] border border-dashed border-rule-strong px-6 py-12 text-center"
              >
                <PencilLineIcon
                  aria-hidden
                  className="size-6 text-muted-foreground"
                  strokeWidth={1.75}
                />
                <p className="text-sm text-muted-foreground">
                  {canvas.can_edit ? t('collab.canvas.emptyEdit') : t('collab.canvas.empty')}
                </p>
              </div>
            ))}
        </article>
        {historyOpen && (
          <CanvasHistoryDialog
            docId={canvas.doc_id}
            title={canvas.title}
            open
            setOpen={setHistoryOpen}
            onRestore={canEdit ? restore : undefined}
          />
        )}
        {templateOpen && (
          <SaveTemplateDialog
            workspaceId={workspaceId}
            title={canvas.title}
            body={() => (doc ? bodyOf(doc.doc).toString() : text)}
            open
            setOpen={setTemplateOpen}
          />
        )}
        {commentsOpen && (
          <CanvasComments
            canvasId={canvas.id}
            canComment={canvas.can_edit}
            passage={passage}
            onClearPassage={() => setPassage(null)}
            onClose={() => {
              setCommentsOpen(false);
              setPassage(null);
            }}
            onJump={(c) => {
              if (!editing || !doc || !c.anchor) return undefined;
              const at = decodeAnchor(doc.doc, c.anchor);
              return at ? () => editor.current?.select(at.from, at.to) : undefined;
            }}
          />
        )}
      </div>
    </div>
  );
}
