// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { fromBase64, toBase64 } from '../src/collab/api-transport';
import {
  DocNotEmpty,
  NotAllowed,
  SharedDoc,
  SnapshotNeeded,
  UpdatesFolded,
  type DocEvent,
  type DocTransport,
} from '../src/collab/shared-doc';

/** The server's behaviour (ADR 0058) in memory, with knobs for failures. */
class FakeServer {
  updates: { seq: number; data: Uint8Array }[] = [];
  state: Uint8Array | null = null;
  stateSeq = 0;
  lastSeq = 0;
  logLimit = Infinity;
  readOnly = new Set<SharedDoc>();
  clients = new Set<SharedDoc>();
  /** Events not delivered (lost while offline). */
  dropEvents = false;
  /** The next calls fail as if offline. */
  offline = 0;
  presence: Uint8Array[] = [];

  transport(owner: () => SharedDoc): DocTransport {
    const check = () => {
      if (this.offline > 0) {
        this.offline--;
        throw new Error('network');
      }
    };
    return {
      load: async () => {
        check();
        return {
          state: this.state,
          stateSeq: this.stateSeq,
          updates: this.updates.filter((u) => u.seq > this.stateSeq).slice(0, 2),
          lastSeq: this.lastSeq,
          more: this.updates.filter((u) => u.seq > this.stateSeq).length > 2,
          canEdit: !this.readOnly.has(owner()),
        };
      },
      updatesAfter: async (_id, after) => {
        check();
        if (after < this.stateSeq) throw new UpdatesFolded();
        const rest = this.updates.filter((u) => u.seq > after);
        return { updates: rest.slice(0, 2), lastSeq: this.lastSeq, more: rest.length > 2 };
      },
      postUpdate: async (_id, data, first) => {
        check();
        if (this.readOnly.has(owner())) throw new NotAllowed();
        if (first && this.lastSeq > 0) throw new DocNotEmpty();
        if (this.updates.length >= this.logLimit) throw new SnapshotNeeded();
        const seq = ++this.lastSeq;
        this.updates.push({ seq, data });
        this.broadcast({ type: 'doc.updated', data: { doc_id: 'd1', seq, data: toBase64(data) } });
        return seq;
      },
      postSnapshot: async (_id, seq, state) => {
        check();
        if (seq > this.lastSeq || seq <= this.stateSeq) throw new Error('stale');
        this.state = state;
        this.stateSeq = seq;
        this.updates = this.updates.filter((u) => u.seq > seq);
      },
      postPresence: async (_id, data) => {
        this.presence.push(data);
        this.broadcast({ type: 'doc.presence', data: { doc_id: 'd1', data } });
      },
    };
  }

  private broadcast(ev: DocEvent) {
    if (this.dropEvents) return;
    // Delivered after the request returns, like the event stream.
    queueMicrotask(() => this.clients.forEach((c) => c.receive(ev)));
  }
}

const settle = async (ms = 0) => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, ms));
};

function client(
  server: FakeServer,
  opts: Partial<ConstructorParameters<typeof SharedDoc>[2]> = {},
) {
  const me: SharedDoc = new SharedDoc(
    'd1',
    server.transport(() => me),
    {
      text: (d) => d.getText('t').toString(),
      batchMs: 1,
      minRetryMs: 1,
      maxRetryMs: 5,
      presenceMs: 1,
      ...opts,
    },
  );
  server.clients.add(me);
  return me;
}

describe('SharedDoc', () => {
  it('fills a blank document once, even when two open it at once', async () => {
    const server = new FakeServer();
    const a = client(server);
    const b = client(server);
    await Promise.all([a.start(), b.start()]);
    expect(a.blank && b.blank).toBe(true);
    const seed = (d: Y.Doc) => d.getText('t').insert(0, '# Plan');
    const filled = await Promise.all([a.fill(seed), b.fill(seed)]);
    await settle();
    expect(filled.filter(Boolean)).toHaveLength(1);
    expect(a.doc.getText('t').toString()).toBe('# Plan');
    expect(b.doc.getText('t').toString()).toBe('# Plan');
    expect(server.updates).toHaveLength(1);
    // A document already written to is not filled again.
    const c = client(server);
    await c.start();
    expect(c.blank).toBe(false);
    expect(await c.fill(seed)).toBe(false);
    a.destroy();
    b.destroy();
    c.destroy();
  });

  it('keeps two editors in step, typing at once', async () => {
    const server = new FakeServer();
    const a = client(server);
    const b = client(server);
    await Promise.all([a.start(), b.start()]);
    a.doc.getText('t').insert(0, 'Hello');
    b.doc.getText('t').insert(0, 'World ');
    await settle();
    a.doc.getText('t').insert(a.doc.getText('t').length, '!');
    await settle();
    expect(a.doc.getText('t').toString()).toBe(b.doc.getText('t').toString());
    expect(a.doc.getText('t').toString()).toContain('Hello');
    expect(a.doc.getText('t').toString()).toContain('World');
    expect(a.currentStatus).toBe('synced');
    a.destroy();
    b.destroy();
  });

  it('fetches what it missed, and a late joiner gets everything page by page', async () => {
    const server = new FakeServer();
    const a = client(server);
    const b = client(server);
    await Promise.all([a.start(), b.start()]);
    server.dropEvents = true;
    for (const w of ['one ', 'two ', 'three ', 'four ']) {
      a.doc.getText('t').insert(a.doc.getText('t').length, w);
      await settle();
    }
    server.dropEvents = false;
    expect(b.doc.getText('t').toString()).toBe('');
    b.resync();
    await settle();
    expect(b.doc.getText('t').toString()).toBe('one two three four ');
    const late = client(server);
    await late.start();
    expect(late.doc.getText('t').toString()).toBe('one two three four ');
    [a, b, late].forEach((c) => c.destroy());
  });

  it('keeps changes made while offline and sends them when back', async () => {
    const server = new FakeServer();
    const a = client(server);
    const b = client(server);
    await Promise.all([a.start(), b.start()]);
    server.offline = 3;
    a.doc.getText('t').insert(0, 'kept');
    await settle(2);
    expect(server.offline).toBe(0);
    await settle(5);
    expect(b.doc.getText('t').toString()).toBe('kept');
    expect(a.unsent).toBe(false);
    a.destroy();
    b.destroy();
  });

  it('folds the log into a snapshot, and one behind it reloads', async () => {
    const server = new FakeServer();
    const a = client(server, { snapshotAfter: 3 });
    const b = client(server);
    await Promise.all([a.start(), b.start()]);
    server.dropEvents = true; // b falls behind
    for (const w of ['a', 'b', 'c', 'd']) {
      a.doc.getText('t').insert(a.doc.getText('t').length, w);
      await settle();
    }
    expect(server.stateSeq).toBeGreaterThanOrEqual(3);
    expect(server.updates.every((u) => u.seq > server.stateSeq)).toBe(true);
    server.dropEvents = false;
    b.resync(); // its updates were folded: it loads the document again
    await settle();
    expect(b.doc.getText('t').toString()).toBe('abcd');
    a.destroy();
    b.destroy();
  });

  it('posts a snapshot when the log is full, then the change', async () => {
    const server = new FakeServer();
    server.logLimit = 2;
    const a = client(server, { snapshotAfter: 1000 });
    await a.start();
    for (const w of ['x', 'y', 'z']) {
      a.doc.getText('t').insert(a.doc.getText('t').length, w);
      await settle();
    }
    expect(server.stateSeq).toBe(2);
    const fresh = client(server);
    await fresh.start();
    expect(fresh.doc.getText('t').toString()).toBe('xyz');
    a.destroy();
    fresh.destroy();
  });

  it('stops sending when the person may not change it', async () => {
    const server = new FakeServer();
    const reader = client(server);
    server.readOnly.add(reader);
    const writer = client(server);
    await Promise.all([reader.start(), writer.start()]);
    expect(reader.currentStatus).toBe('readonly');
    reader.doc.getText('t').insert(0, 'nope');
    writer.doc.getText('t').insert(0, 'yes');
    await settle();
    expect(server.updates.length).toBe(1);
    expect(reader.doc.getText('t').toString()).toContain('yes');
    reader.destroy();
    writer.destroy();
  });

  it('shares cursors, and takes one away on leaving', async () => {
    const server = new FakeServer();
    const a = client(server);
    const b = client(server);
    await Promise.all([a.start(), b.start()]);
    a.awareness.setLocalStateField('user', { name: 'Ayşe' });
    await settle();
    const seen = () =>
      [...b.awareness.getStates().values()].map(
        (s) => (s as { user?: { name: string } }).user?.name,
      );
    expect(seen()).toContain('Ayşe');
    a.destroy();
    await settle();
    expect(seen()).not.toContain('Ayşe');
    b.destroy();
  });

  it('applies the same update twice without harm', async () => {
    const server = new FakeServer();
    const a = client(server);
    await a.start();
    a.doc.getText('t').insert(0, 'once');
    await settle();
    const u = server.updates[0]!;
    a.receive({ type: 'doc.updated', data: { doc_id: 'd1', seq: u.seq, data: u.data } });
    Y.applyUpdate(a.doc, u.data);
    expect(a.doc.getText('t').toString()).toBe('once');
    a.destroy();
  });
});

describe('base64 for the API', () => {
  it('round-trips large updates', () => {
    const big = new Uint8Array(200_000).map((_, i) => i % 251);
    expect(fromBase64(toBase64(big))).toEqual(big);
  });
});
