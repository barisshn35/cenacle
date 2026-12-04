// SPDX-License-Identifier: AGPL-3.0-only
// A canvas's shared document (ADR 0068): one Yjs text, "body", with the
// Markdown. Loaded with the canvas view, so Yjs stays out of the main bundle.
import { useEffect, useRef, useState } from 'react';
import * as Y from 'yjs';
import {
  apiDocTransport,
  fromBase64,
  SharedDoc,
  toBase64,
  type SharedDocStatus,
} from '@cenacle/core/collab';
import { trackDoc } from './live-docs';

/** The longest text the editor lets people write (the server keeps up to it). */
export const CANVAS_MAX = 200_000;

export const bodyOf = (doc: Y.Doc) => doc.getText('body');

export interface SharedCanvas {
  doc: SharedDoc | null;
  /** The live text; null until the document is loaded, and while it was never written to. */
  text: string | null;
  loaded: boolean;
  status: SharedDocStatus;
}

/**
 * Opens a canvas's shared document while the view shows it. A document never
 * written to is filled from the canvas's kept text by the first person who
 * may edit it (the server takes one first update only).
 */
export function useSharedCanvas(docId: string, body: string): SharedCanvas {
  const [doc, setDoc] = useState<SharedDoc | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState<SharedDocStatus>('loading');
  const bodyRef = useRef(body);
  useEffect(() => {
    bodyRef.current = body;
  }, [body]);

  useEffect(() => {
    let loaded = false;
    let timer: number | undefined;
    // Others' typing is shown at most every 120 ms.
    const show = () => {
      timer = undefined;
      // A document never written to (one a reader cannot fill) shows the kept text.
      const body = bodyOf(shared.doc);
      setText(shared.blank && body.length === 0 ? null : body.toString());
      setReady(true);
    };
    const changed = () => {
      if (loaded && timer === undefined) timer = window.setTimeout(show, 120);
    };
    const shared: SharedDoc = new SharedDoc(docId, apiDocTransport, {
      text: (d) => bodyOf(d).toString(),
      onStatus(s) {
        setStatus(s);
        if (loaded || (s !== 'synced' && s !== 'readonly')) return;
        loaded = true;
        const seed = bodyRef.current;
        const fill =
          shared.blank && shared.editable && seed
            ? shared.fill((d) => bodyOf(d).insert(0, seed)).catch(() => false)
            : Promise.resolve(false);
        void fill.then(show);
      },
    });
    bodyOf(shared.doc).observe(changed);
    const untrack = trackDoc(shared);
    setDoc(shared);
    void shared.start();
    // Leaving with changes not sent yet: the browser asks first.
    const leaving = (e: BeforeUnloadEvent) => {
      if (shared.unsent) e.preventDefault();
    };
    window.addEventListener('beforeunload', leaving);
    return () => {
      window.removeEventListener('beforeunload', leaving);
      window.clearTimeout(timer);
      bodyOf(shared.doc).unobserve(changed);
      untrack();
      setDoc(null);
      setText(null);
      setReady(false);
      setStatus('loading');
      void shared.close().catch(() => shared.destroy());
    };
  }, [docId]);

  return { doc, text, loaded: ready, status };
}

/**
 * Where a comment's passage is, as Yjs relative positions: they follow the
 * text as others edit around it. Encoded as [length of start][start][end].
 */
export function encodeAnchor(ytext: Y.Text, from: number, to: number): string {
  const a = Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(ytext, from));
  const b = Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(ytext, to, -1));
  const out = new Uint8Array(2 + a.length + b.length);
  out[0] = a.length >> 8;
  out[1] = a.length & 0xff;
  out.set(a, 2);
  out.set(b, 2 + a.length);
  return toBase64(out);
}

/** The passage an anchor names now, or null when it was deleted. */
export function decodeAnchor(doc: Y.Doc, anchor: string): { from: number; to: number } | null {
  try {
    const bytes = fromBase64(anchor);
    const n = ((bytes[0] ?? 0) << 8) | (bytes[1] ?? 0);
    const pos = (b: Uint8Array) =>
      Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(b), doc);
    const a = pos(bytes.subarray(2, 2 + n));
    const b = pos(bytes.subarray(2 + n));
    if (!a || !b || b.index <= a.index) return null;
    return { from: a.index, to: b.index };
  } catch {
    return null;
  }
}

/**
 * Changes the text to another in one change (restoring a version), keeping
 * what both share at the start and the end, so comments there stay put.
 */
export function replaceText(doc: Y.Doc, text: string, origin?: unknown) {
  const body = bodyOf(doc);
  const now = body.toString();
  let start = 0;
  while (start < now.length && start < text.length && now[start] === text[start]) start++;
  let end = 0;
  while (
    end < now.length - start &&
    end < text.length - start &&
    now[now.length - 1 - end] === text[text.length - 1 - end]
  ) {
    end++;
  }
  doc.transact(() => {
    body.delete(start, now.length - start - end);
    body.insert(start, text.slice(start, text.length - end));
  }, origin);
}

/** Cursor colours of the people editing, by their id (dark ink reads on all). */
const CURSORS = ['#5b9bea', '#eb6834', '#1baf7a', '#eda100', '#c58af9', '#e8799f'];

export function cursorColor(userId: string): { color: string; colorLight: string } {
  let h = 0;
  for (let i = 0; i < userId.length; i++) h = (h * 31 + userId.charCodeAt(i)) >>> 0;
  const color = CURSORS[h % CURSORS.length] ?? '#5b9bea';
  return { color, colorLight: `${color}40` };
}
