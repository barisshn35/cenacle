// SPDX-License-Identifier: AGPL-3.0-only
// A shared document as the server keeps it (ADR 0058, 0068), in memory: the
// updates in order, one first update only, snapshots and versions recorded.
import type { Page } from '@playwright/test';
import * as Y from 'yjs';
import { Awareness, encodeAwarenessUpdate } from 'y-protocols/awareness';

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const bytes = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));

export interface MockDoc {
  updates: Uint8Array[];
  snapshots: { seq: number; text: string }[];
  firsts: number;
  /** The text as the server's updates make it. */
  text(): string;
  /** Someone else's change: stored, and sent as doc.updated through `emit`. */
  remote(change: (text: Y.Text) => void): void;
  /** Someone else's cursor at a position, sent as doc.presence. */
  cursor(name: string, id: string, at: number): void;
}

export async function mockDoc(
  page: Page,
  docId: string,
  emit: (type: string, data: unknown) => void,
  opts: {
    canEdit?: boolean;
    versions?: { id: string; seq: number; created_at: string; author_name: string; text: string }[];
  } = {},
): Promise<MockDoc> {
  const updates: Uint8Array[] = [];
  const snapshots: { seq: number; text: string }[] = [];
  const other = new Y.Doc();
  const awareness = new Awareness(other);
  const doc: MockDoc = {
    updates,
    snapshots,
    firsts: 0,
    text() {
      const d = new Y.Doc();
      for (const u of updates) Y.applyUpdate(d, u);
      return d.getText('body').toString();
    },
    remote(change) {
      for (const u of updates) Y.applyUpdate(other, u);
      const before = Y.encodeStateVector(other);
      change(other.getText('body'));
      const update = Y.encodeStateAsUpdate(other, before);
      updates.push(update);
      emit('doc.updated', { doc_id: docId, seq: updates.length, data: b64(update) });
    },
    cursor(name, id, at) {
      for (const u of updates) Y.applyUpdate(other, u);
      const text = other.getText('body');
      const pos = Y.createRelativePositionFromTypeIndex(text, at);
      awareness.setLocalState({
        user: { id, name, color: '#1baf7a', colorLight: '#1baf7a40' },
        cursor: { anchor: pos, head: pos },
      });
      emit('doc.presence', {
        doc_id: docId,
        data: b64(encodeAwarenessUpdate(awareness, [other.clientID])),
      });
    },
  };
  await page.route(`**/api/docs/${docId}`, (route) =>
    route.fulfill({
      json: {
        id: docId,
        channel_id: 'c',
        kind: 'canvas',
        state: null,
        state_seq: 0,
        updates: updates.map((u, i) => ({ seq: i + 1, data: b64(u) })),
        last_seq: updates.length,
        more: false,
        can_edit: opts.canEdit ?? true,
      },
    }),
  );
  await page.route(`**/api/docs/${docId}/updates*`, (route) => {
    if (route.request().method() === 'GET') {
      const after = Number(new URL(route.request().url()).searchParams.get('after') ?? 0);
      return route.fulfill({
        json: {
          updates: updates
            .map((u, i) => ({ seq: i + 1, data: b64(u) }))
            .filter((u) => u.seq > after),
          last_seq: updates.length,
          more: false,
        },
      });
    }
    const { data, first } = route.request().postDataJSON() as { data: string; first?: boolean };
    if (first) {
      doc.firsts++;
      if (updates.length > 0) {
        return route.fulfill({
          status: 409,
          contentType: 'application/problem+json',
          json: { status: 409, code: 'doc_not_empty', detail: 'Someone filled it in first.' },
        });
      }
    }
    updates.push(bytes(data));
    return route.fulfill({ json: { seq: updates.length } });
  });
  await page.route(`**/api/docs/${docId}/snapshot`, (route) => {
    snapshots.push(route.request().postDataJSON() as { seq: number; text: string });
    return route.fulfill({ status: 204 });
  });
  await page.route(`**/api/docs/${docId}/presence`, (route) => route.fulfill({ status: 204 }));
  const versions = opts.versions ?? [];
  await page.route(`**/api/docs/${docId}/versions`, (route) =>
    route.fulfill({ json: { versions: versions.map(({ text: _text, ...v }) => v) } }),
  );
  await page.route(`**/api/docs/${docId}/versions/*`, (route) => {
    const id = new URL(route.request().url()).pathname.split('/').pop();
    const v = versions.find((x) => x.id === id);
    return v
      ? route.fulfill({ json: { ...v, state: '' } })
      : route.fulfill({ status: 404, json: { status: 404 } });
  });
  return doc;
}
