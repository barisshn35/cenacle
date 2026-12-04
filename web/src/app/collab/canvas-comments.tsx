// SPDX-License-Identifier: AGPL-3.0-only
// The comments of a canvas (ADR 0068): threads on the canvas or a passage of
// it, one level of replies, resolved threads folded away.
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { MessageSquareTextIcon, XIcon } from 'lucide-react';
import { ApiError } from '@cenacle/core/api';
import { Button } from '@cenacle/ui/components/button';
import { ConfirmDialog } from '@cenacle/ui/components/confirm-dialog';
import { InlineError } from '@cenacle/ui/components/error-state';
import { Skeleton } from '@cenacle/ui/components/skeleton';
import type { ProblemLike } from '@cenacle/ui/lib/errors';
import { sinceText } from '../profile/format';
import {
  commentsQuery,
  createComment,
  deleteComment,
  updateComment,
  type CanvasComment,
} from './collab';

/** A passage chosen to comment on. */
export interface Passage {
  quote: string;
  anchor?: string;
}

const MODERATED = ['automod_blocked', 'dlp_blocked', 'timed_out', 'read_only_channel'];

function problemOf(err: unknown): ProblemLike {
  return err instanceof ApiError ? err.problem : { status: 500 };
}

function CommentForm({
  label,
  submit,
  initial = '',
  onCancel,
  focus,
}: {
  label: string;
  submit: (body: string) => Promise<unknown>;
  initial?: string;
  onCancel?: () => void;
  /** Takes the focus when shown (a reply or an edit was asked for). */
  focus?: boolean;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [body, setBody] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (focus) field.current?.focus();
  }, [focus]);
  const send = (e: FormEvent) => {
    e.preventDefault();
    if (!body.trim() || busy) return;
    setBusy(true);
    setError(null);
    submit(body.trim())
      .then(() => setBody(''))
      .catch(setError)
      .finally(() => setBusy(false));
  };
  const problem = error ? problemOf(error) : null;
  const detail = error instanceof ApiError ? error.problem.detail : undefined;
  return (
    <form onSubmit={send} className="grid gap-1.5">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <textarea
        id={id}
        rows={2}
        maxLength={4000}
        value={body}
        placeholder={label}
        ref={field}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send(e);
          if (e.key === 'Escape' && onCancel) onCancel();
        }}
        className="w-full resize-y rounded-lg border border-input bg-background px-2.5 py-1.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
      />
      {problem && (
        <InlineError
          title={t('collab.comments.failed')}
          problem={problem}
          reason={MODERATED.includes(problem.code ?? '') ? detail : undefined}
        />
      )}
      <div className="flex justify-end gap-2">
        {onCancel && (
          <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
            {t('collab.cancel')}
          </Button>
        )}
        <Button
          type="submit"
          size="sm"
          disabled={busy || !body.trim()}
          aria-busy={busy || undefined}
        >
          {initial ? t('collab.comments.save') : t('collab.comments.send')}
        </Button>
      </div>
    </form>
  );
}

function Comment({
  comment,
  canComment,
  onJump,
  reply,
}: {
  comment: CanvasComment;
  canComment: boolean;
  onJump?: () => void;
  reply?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: ['canvas-comments', comment.canvas_id] });
  const top = !comment.parent_id;
  return (
    <div className="grid gap-1" data-testid="canvas-comment">
      <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
        <span className="font-medium">
          {comment.author?.display_name ?? t('collab.comments.someone')}
        </span>
        <time dateTime={comment.created_at} className="text-xs text-muted-foreground">
          {sinceText(new Date(comment.created_at), i18n.language)}
          {comment.edited_at && ` · ${t('collab.comments.edited')}`}
        </time>
      </p>
      {top && comment.quote && (
        <blockquote className="border-s-2 border-primary/60 ps-2 text-sm text-muted-foreground">
          {onJump ? (
            <button
              type="button"
              onClick={onJump}
              className="text-start underline-offset-2 hover:underline focus-visible:underline"
              aria-label={t('collab.comments.jump', { quote: comment.quote })}
            >
              {comment.quote}
            </button>
          ) : (
            comment.quote
          )}
        </blockquote>
      )}
      {editing ? (
        <CommentForm
          label={t('collab.comments.editLabel')}
          initial={comment.body}
          focus
          onCancel={() => setEditing(false)}
          submit={(body) =>
            updateComment(comment.id, { body }).then(() => {
              setEditing(false);
              return refresh();
            })
          }
        />
      ) : (
        <p className="text-sm whitespace-pre-wrap break-words">{comment.body}</p>
      )}
      {!editing && (
        <div className="flex flex-wrap gap-1">
          {reply && canComment && (
            <Button variant="ghost" size="xs" onClick={reply}>
              {t('collab.comments.reply')}
            </Button>
          )}
          {top && canComment && (
            <Button
              variant="ghost"
              size="xs"
              onClick={() =>
                void updateComment(comment.id, { resolved: !comment.resolved_at }).then(refresh)
              }
            >
              {comment.resolved_at ? t('collab.comments.reopen') : t('collab.comments.resolve')}
            </Button>
          )}
          {comment.can_edit && (
            <Button variant="ghost" size="xs" onClick={() => setEditing(true)}>
              {t('collab.comments.edit')}
            </Button>
          )}
          {comment.can_delete && (
            <Button variant="ghost" size="xs" onClick={() => setConfirm(true)}>
              {t('collab.comments.delete')}
            </Button>
          )}
        </div>
      )}
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        severity="s2"
        irreversible
        title={t('collab.comments.deleteTitle')}
        description={top ? t('collab.comments.deleteThread') : t('collab.comments.deleteReply')}
        confirmLabel={t('collab.comments.delete')}
        onConfirm={() => deleteComment(comment.id).then(refresh)}
      />
    </div>
  );
}

function Thread({
  first,
  replies,
  canComment,
  onJump,
}: {
  first: CanvasComment;
  replies: CanvasComment[];
  canComment: boolean;
  onJump?: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [replying, setReplying] = useState(false);
  return (
    <li
      className="grid gap-3 rounded-lg border border-border bg-background p-3"
      aria-label={t('collab.comments.thread', { name: first.author?.display_name ?? '' })}
    >
      <Comment
        comment={first}
        canComment={canComment}
        onJump={onJump}
        reply={first.resolved_at ? undefined : () => setReplying(true)}
      />
      {replies.length > 0 && (
        <ul className="grid gap-3 border-s border-border ps-3">
          {replies.map((r) => (
            <li key={r.id}>
              <Comment comment={r} canComment={canComment} />
            </li>
          ))}
        </ul>
      )}
      {replying && (
        <CommentForm
          label={t('collab.comments.replyLabel')}
          focus
          onCancel={() => setReplying(false)}
          submit={(body) =>
            createComment(first.canvas_id, { body, parent_id: first.id }).then(() => {
              setReplying(false);
              return queryClient.invalidateQueries({
                queryKey: ['canvas-comments', first.canvas_id],
              });
            })
          }
        />
      )}
    </li>
  );
}

export function CanvasComments({
  canvasId,
  canComment,
  passage,
  onClearPassage,
  onJump,
  onClose,
}: {
  canvasId: string;
  canComment: boolean;
  passage: Passage | null;
  onClearPassage: () => void;
  /** Shows a thread's passage, when it is still in the text. */
  onJump?: (comment: CanvasComment) => (() => void) | undefined;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const query = useQuery(commentsQuery(canvasId));
  const [showResolved, setShowResolved] = useState(false);
  const all = query.data ?? [];
  const threads = all.filter((c) => !c.parent_id);
  const repliesOf = (id: string) => all.filter((c) => c.parent_id === id);
  const open = threads.filter((c) => !c.resolved_at);
  const resolved = threads.filter((c) => c.resolved_at);
  const list = (items: CanvasComment[]) => (
    <ul className="grid gap-3">
      {items.map((c) => (
        <Thread
          key={c.id}
          first={c}
          replies={repliesOf(c.id)}
          canComment={canComment}
          onJump={onJump?.(c)}
        />
      ))}
    </ul>
  );
  return (
    <aside
      aria-labelledby={`${canvasId}-comments`}
      className="flex w-full flex-col gap-3 rounded-lg border border-border bg-panel p-3 lg:w-80 lg:shrink-0"
      data-testid="canvas-comments"
    >
      <header className="flex items-center gap-2">
        <MessageSquareTextIcon aria-hidden className="size-4" strokeWidth={1.75} />
        <h3 id={`${canvasId}-comments`} className="flex-1 text-sm font-medium">
          {t('collab.comments.title')}
        </h3>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t('collab.comments.close')}
          onClick={onClose}
        >
          <XIcon strokeWidth={1.75} />
        </Button>
      </header>
      {canComment && (
        <div className="grid gap-1.5">
          {passage && (
            <div className="flex items-start gap-1 rounded-md bg-background p-2 text-sm">
              <blockquote className="min-w-0 flex-1 border-s-2 border-primary/60 ps-2 text-muted-foreground">
                <span className="sr-only">{t('collab.comments.on')} </span>
                {passage.quote}
              </blockquote>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={t('collab.comments.clearPassage')}
                onClick={onClearPassage}
              >
                <XIcon strokeWidth={1.75} />
              </Button>
            </div>
          )}
          <CommentForm
            label={passage ? t('collab.comments.onPassage') : t('collab.comments.new')}
            submit={(body) =>
              createComment(canvasId, {
                body,
                ...(passage ? { quote: passage.quote, anchor: passage.anchor } : {}),
              }).then(() => {
                onClearPassage();
                return queryClient.invalidateQueries({ queryKey: ['canvas-comments', canvasId] });
              })
            }
          />
        </div>
      )}
      {query.isPending ? (
        <Skeleton className="h-16" />
      ) : query.isError ? (
        <InlineError title={t('collab.comments.loadFailed')} problem={problemOf(query.error)} />
      ) : open.length === 0 ? (
        <p className="text-sm text-muted-foreground" role="status">
          {resolved.length > 0
            ? t('collab.comments.allResolved')
            : canComment
              ? t('collab.comments.emptyComment')
              : t('collab.comments.empty')}
        </p>
      ) : (
        list(open)
      )}
      {resolved.length > 0 && (
        <div className="grid gap-2">
          <Button
            variant="ghost"
            size="sm"
            className="justify-self-start"
            aria-expanded={showResolved}
            onClick={() => setShowResolved((s) => !s)}
          >
            {t('collab.comments.resolved', { count: resolved.length })}
          </Button>
          {showResolved && list(resolved)}
        </div>
      )}
    </aside>
  );
}
