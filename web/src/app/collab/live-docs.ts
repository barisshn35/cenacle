// SPDX-License-Identifier: AGPL-3.0-only
// The shared documents open on this page (ADR 0058, 0068): the event stream
// feeds them, and they catch up after a reconnection. Only their shape is
// imported here, so the editor's code stays out of the main bundle.
import type { DocEvent } from '@cenacle/core/collab';

interface LiveDoc {
  receive(ev: DocEvent): void;
  resync(): void;
}

const open = new Set<LiveDoc>();

/** Keeps a document fed while it is open; returns the function that stops it. */
export function trackDoc(doc: LiveDoc): () => void {
  open.add(doc);
  return () => open.delete(doc);
}

/** Applies doc.updated and doc.presence; false for other events. */
export function applyDocEvent(type: string, data: unknown): boolean {
  if (type !== 'doc.updated' && type !== 'doc.presence') return false;
  for (const doc of open) doc.receive({ type, data } as DocEvent);
  return true;
}

/** Events may have been missed: every open document fetches what follows. */
export function resyncDocs(): void {
  for (const doc of open) doc.resync();
}
