// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef, type RefObject } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError } from '@cenacle/core/api';
import { draftsQuery, localDrafts, localKey, serverDraft, syncDraft, unsyncDraft } from './drafts';

/** How long typing pauses before the server gets the draft. */
const SERVER_AFTER = 1500;

/**
 * A composer's draft (ADR 0063): the device's copy shows at once and is saved
 * as typed; the server's copy follows shortly after typing pauses, and
 * replaces the device's when it is newer and nothing was typed meanwhile.
 * Encrypted channels' drafts (`unsaved`) are kept nowhere.
 */
export function useDraft({
  channelId,
  rootId,
  body,
  latest,
  unsaved,
  apply,
}: {
  channelId: string;
  rootId: string | null;
  body: string;
  /** The text now (also while the composer goes away). */
  latest: RefObject<string>;
  unsaved: RefObject<boolean>;
  apply: (text: string) => void;
}) {
  const queryClient = useQueryClient();
  // The device's draft has been read; until then nothing is saved.
  const loaded = useRef(false);
  // The server keeps drafts, and the text it holds for this one ('' none).
  const synced = useRef(false);
  const onServer = useRef('');
  const key = localKey(channelId, rootId);
  const id = key.channelId;

  const push = (text: string) => {
    if (!synced.current || unsaved.current) return;
    const next = text.trim() === '' ? '' : text;
    if (next === onServer.current) return;
    const was = onServer.current;
    onServer.current = next;
    const done =
      next === ''
        ? unsyncDraft(queryClient, channelId, rootId)
        : syncDraft(queryClient, channelId, rootId, next);
    done.catch((err: unknown) => {
      // It stays on the device and goes up with the next change.
      if (onServer.current === next) onServer.current = was;
      if (err instanceof ApiError && err.problem.code === 'drafts_off') {
        synced.current = false;
        void queryClient.invalidateQueries({ queryKey: draftsQuery.queryKey });
      }
    });
  };
  useEffect(() => {
    let cancelled = false;
    const k = localKey(channelId, rootId);
    void (async () => {
      const local = await localDrafts.get(k).catch(() => undefined);
      if (cancelled) return;
      loaded.current = true;
      if (latest.current === '') {
        if (local) apply(local.body);
      } else if (!unsaved.current) {
        // Typed before the draft arrived: what was typed wins.
        void localDrafts.save(k, latest.current).catch(() => undefined);
      }
      const shown = latest.current;
      if (unsaved.current) return;
      const data = await queryClient.fetchQuery(draftsQuery).catch(() => undefined);
      if (cancelled || !data?.synced) return;
      synced.current = true;
      const server = serverDraft(data, channelId, rootId);
      onServer.current = server?.body ?? '';
      if (latest.current === shown) {
        let text = shown;
        if (
          server &&
          (!local || local.synced || Date.parse(server.updated_at) >= local.updatedAt)
        ) {
          text = server.body;
        } else if (!server && local?.synced) {
          // Sent or thrown away on another device.
          text = '';
        }
        if (text !== shown) {
          apply(text);
          void localDrafts.save(k, text, true).catch(() => undefined);
        }
      }
      push(latest.current);
    })();
    // What is typed when the composer goes away (not when it came).
    const text = latest;
    const off = unsaved;
    return () => {
      cancelled = true;
      if (loaded.current && !off.current) {
        void localDrafts
          .save(k, text.current, text.current === onServer.current)
          .catch(() => undefined);
        push(text.current);
      }
      loaded.current = false;
      synced.current = false;
    };
    // Composers are keyed by channel and thread: `id` never changes for one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // The device's copy shortly after typing stops; the server's a little later
  // (at once when the text is gone, e.g. sent).
  useEffect(() => {
    if (!loaded.current || unsaved.current) return;
    const device = setTimeout(() => {
      void localDrafts.save(key, body, body === onServer.current).catch(() => undefined);
    }, 300);
    if (body.trim() === '') {
      push(body);
      return () => clearTimeout(device);
    }
    const server = setTimeout(() => push(body), SERVER_AFTER);
    return () => {
      clearTimeout(device);
      clearTimeout(server);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [body, id]);

  /** The draft was sent: it goes everywhere. */
  return () => {
    void localDrafts.delete(key).catch(() => undefined);
    push('');
  };
}
