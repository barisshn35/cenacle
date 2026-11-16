// SPDX-License-Identifier: Apache-2.0
// Shared documents edited together (ADR 0058): a Yjs document kept in step
// with the chat server, which numbers the updates and never reads them.
import * as Y from 'yjs';
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from 'y-protocols/awareness';

/** A document as the server gives it: a snapshot and the updates after it. */
export interface DocPayload {
  state: Uint8Array | null;
  stateSeq: number;
  updates: DocUpdate[];
  lastSeq: number;
  more: boolean;
  canEdit: boolean;
}

export interface DocUpdate {
  seq: number;
  data: Uint8Array;
}

/** The updates asked for are folded into the snapshot: load the document again. */
export class UpdatesFolded extends Error {
  constructor() {
    super('updates folded into the snapshot');
    this.name = 'UpdatesFolded';
  }
}

/** The update log is full: post a snapshot first. */
export class SnapshotNeeded extends Error {
  constructor() {
    super('snapshot needed');
    this.name = 'SnapshotNeeded';
  }
}

/** The person may not change the document (any more). */
export class NotAllowed extends Error {
  constructor() {
    super('not allowed');
    this.name = 'NotAllowed';
  }
}

/** How a SharedDoc reaches the server (apiDocTransport, or a fake in tests). */
export interface DocTransport {
  load(id: string): Promise<DocPayload>;
  /** Throws UpdatesFolded when `after` is older than the snapshot. */
  updatesAfter(
    id: string,
    after: number,
  ): Promise<{ updates: DocUpdate[]; lastSeq: number; more: boolean }>;
  /** Returns the update's number; throws SnapshotNeeded or NotAllowed. */
  postUpdate(id: string, data: Uint8Array): Promise<number>;
  postSnapshot(id: string, seq: number, state: Uint8Array, text: string): Promise<void>;
  postPresence(id: string, data: Uint8Array): Promise<void>;
}

/** doc.updated and doc.presence, as the realtime stream delivers them. */
export interface DocEvent {
  type: string;
  data: { doc_id?: string; seq?: number; data?: string | Uint8Array; user_id?: string };
}

export type SharedDocStatus = 'loading' | 'synced' | 'saving' | 'offline' | 'readonly' | 'error';

export interface SharedDocOptions {
  /** The plain text of the document, kept with snapshots (search, export, AI). */
  text: (doc: Y.Doc) => string;
  /** Changes are gathered this long before they are sent (ms). */
  batchMs?: number;
  /** A snapshot is posted once this many updates follow the last one... */
  snapshotAfter?: number;
  /** ...or after this long with any (ms). */
  snapshotEveryMs?: number;
  /** Cursors are sent at most this often (ms). */
  presenceMs?: number;
  /** Retries after an error wait between these bounds (ms). */
  minRetryMs?: number;
  maxRetryMs?: number;
  onStatus?: (status: SharedDocStatus) => void;
  /** Timers (tests). */
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
  now?: () => number;
}

/** Origin of changes that came from the server (not sent back). */
const REMOTE = Symbol('remote');

function toBytes(data: string | Uint8Array): Uint8Array {
  if (typeof data !== 'string') return data;
  const bin = atob(data);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * One shared document. Local changes are gathered and posted in order; the
 * others' come as events (applied when they follow without a gap) or are
 * fetched. Yjs merges updates in any order and twice, so a resend after an
 * error is harmless.
 */
export class SharedDoc {
  readonly doc = new Y.Doc();
  readonly awareness = new Awareness(this.doc);
  /** The number of the last update applied, all before it applied too. */
  private seq = 0;
  private stateSeq = 0;
  private canEdit = false;
  private pending: Uint8Array[] = [];
  private sending = false;
  private fetching = false;
  private fetchAgain = false;
  private flushTimer: unknown;
  private retryTimer: unknown;
  private retryMs: number;
  private presenceTimer: unknown;
  private presenceDue = false;
  private lastSnapshotAt: number;
  private destroyed = false;
  private status: SharedDocStatus = 'loading';
  private readonly o: Required<Omit<SharedDocOptions, 'onStatus'>> &
    Pick<SharedDocOptions, 'onStatus'>;

  constructor(
    readonly id: string,
    private readonly transport: DocTransport,
    options: SharedDocOptions,
  ) {
    this.o = {
      batchMs: 150,
      snapshotAfter: 200,
      snapshotEveryMs: 5 * 60_000,
      presenceMs: 200,
      minRetryMs: 500,
      maxRetryMs: 30_000,
      setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
      clearTimeout: (h) => globalThis.clearTimeout(h as number),
      now: () => Date.now(),
      ...options,
    };
    this.retryMs = this.o.minRetryMs;
    this.lastSnapshotAt = this.o.now();
    this.doc.on('update', this.onLocalUpdate);
    this.awareness.on('update', this.onAwareness);
  }

  /** Loads the document; changes made before are kept and sent. */
  async start(): Promise<void> {
    await this.reload();
  }

  get currentStatus(): SharedDocStatus {
    return this.status;
  }

  /** Feed doc.updated and doc.presence events of this document. */
  receive(ev: DocEvent): void {
    if (this.destroyed || ev.data.doc_id !== this.id) return;
    if (ev.type === 'doc.presence' && ev.data.data) {
      applyAwarenessUpdate(this.awareness, toBytes(ev.data.data), REMOTE);
      return;
    }
    if (ev.type !== 'doc.updated' || typeof ev.data.seq !== 'number') return;
    const seq = ev.data.seq;
    if (seq <= this.seq) return; // ours, or applied already
    if (seq === this.seq + 1 && ev.data.data && !this.fetching) {
      Y.applyUpdate(this.doc, toBytes(ev.data.data), REMOTE);
      this.seq = seq;
      return;
    }
    void this.catchUp();
  }

  /** Events may have been missed (reconnection): fetch what follows. */
  resync(): void {
    if (!this.destroyed) void this.catchUp();
  }

  /** Stops; one's cursor disappears for the others. */
  destroy(): void {
    if (this.destroyed) return;
    removeAwarenessStates(this.awareness, [this.doc.clientID], 'local');
    this.sendPresence();
    this.destroyed = true;
    this.o.clearTimeout(this.flushTimer);
    this.o.clearTimeout(this.retryTimer);
    this.o.clearTimeout(this.presenceTimer);
    this.doc.off('update', this.onLocalUpdate);
    this.awareness.off('update', this.onAwareness);
    this.awareness.destroy();
    this.doc.destroy();
  }

  /** Whether changes are still waiting to be sent. */
  get unsent(): boolean {
    return this.pending.length > 0 || this.sending;
  }

  private setStatus(s: SharedDocStatus) {
    if (this.status === s) return;
    this.status = s;
    this.o.onStatus?.(s);
  }

  private readonly onLocalUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin === REMOTE || this.destroyed) return;
    this.pending.push(update);
    if (this.flushTimer === undefined && this.retryTimer === undefined) {
      this.flushTimer = this.o.setTimeout(() => {
        this.flushTimer = undefined;
        void this.flush();
      }, this.o.batchMs);
    }
  };

  private async reload(): Promise<void> {
    this.fetching = true;
    try {
      let p = await this.transport.load(this.id);
      if (this.destroyed) return;
      this.canEdit = p.canEdit;
      this.stateSeq = p.stateSeq;
      if (p.state) Y.applyUpdate(this.doc, p.state, REMOTE);
      this.seq = p.stateSeq;
      this.applyRun(p.updates);
      while (p.more) {
        const next = await this.transport.updatesAfter(this.id, this.seq);
        if (this.destroyed) return;
        this.applyRun(next.updates);
        p = { ...p, more: next.more };
      }
      this.retryMs = this.o.minRetryMs;
      this.setStatus(this.canEdit ? (this.unsent ? 'saving' : 'synced') : 'readonly');
    } catch (err) {
      this.failed(err, () => void this.reload());
      return;
    } finally {
      this.fetching = false;
    }
    if (this.fetchAgain) {
      this.fetchAgain = false;
      void this.catchUp();
    }
    if (this.pending.length > 0) void this.flush();
  }

  /** Applies updates in order while they follow without a gap. */
  private applyRun(updates: DocUpdate[]) {
    for (const u of updates) {
      if (u.seq <= this.seq) continue;
      if (u.seq !== this.seq + 1) break;
      Y.applyUpdate(this.doc, u.data, REMOTE);
      this.seq = u.seq;
    }
  }

  private async catchUp(): Promise<void> {
    if (this.fetching) {
      this.fetchAgain = true;
      return;
    }
    this.fetching = true;
    try {
      for (;;) {
        const r = await this.transport.updatesAfter(this.id, this.seq);
        if (this.destroyed) return;
        const before = this.seq;
        this.applyRun(r.updates);
        if (!r.more || this.seq === before) break;
      }
      this.retryMs = this.o.minRetryMs;
    } catch (err) {
      this.fetching = false;
      if (err instanceof UpdatesFolded) return this.reload();
      this.failed(err, () => void this.catchUp());
      return;
    }
    this.fetching = false;
    if (this.fetchAgain) {
      this.fetchAgain = false;
      void this.catchUp();
    }
  }

  private async flush(): Promise<void> {
    if (this.sending || this.destroyed || this.pending.length === 0) return;
    if (!this.canEdit) {
      // Read only: changes stay local (the editor should not allow them).
      this.pending = [];
      return;
    }
    this.sending = true;
    this.setStatus('saving');
    const update = Y.mergeUpdates(this.pending);
    this.pending = [];
    try {
      const seq = await this.transport.postUpdate(this.id, update);
      if (this.destroyed) return;
      this.retryMs = this.o.minRetryMs;
      if (seq === this.seq + 1) this.seq = seq;
      else if (seq > this.seq) void this.catchUp(); // others wrote in between
      this.sending = false;
      if (this.pending.length > 0) void this.flush();
      else {
        this.setStatus('synced');
        void this.maybeSnapshot();
      }
    } catch (err) {
      this.sending = false;
      this.pending.unshift(update);
      if (err instanceof SnapshotNeeded) {
        await this.snapshot();
        return this.flush();
      }
      if (err instanceof NotAllowed) {
        this.canEdit = false;
        this.pending = [];
        this.setStatus('readonly');
        return;
      }
      this.failed(err, () => void this.flush());
    }
  }

  private async maybeSnapshot(): Promise<void> {
    const due =
      this.seq - this.stateSeq >= this.o.snapshotAfter ||
      (this.seq > this.stateSeq && this.o.now() - this.lastSnapshotAt >= this.o.snapshotEveryMs);
    if (due) await this.snapshot();
  }

  /**
   * Folds the log up to the last update applied. The state may hold local
   * changes not sent yet; they follow as updates, which merge harmlessly.
   */
  private async snapshot(): Promise<void> {
    if (!this.canEdit || this.seq <= this.stateSeq || this.destroyed) return;
    const seq = this.seq;
    try {
      await this.transport.postSnapshot(
        this.id,
        seq,
        Y.encodeStateAsUpdate(this.doc),
        this.o.text(this.doc),
      );
      this.stateSeq = seq;
      this.lastSnapshotAt = this.o.now();
    } catch {
      // Another client folded it first, or it failed: the next one will.
      this.lastSnapshotAt = this.o.now();
    }
  }

  private failed(err: unknown, again: () => void) {
    if (this.destroyed) return;
    if (err instanceof NotAllowed) {
      this.setStatus('error');
      return;
    }
    this.setStatus('offline');
    this.o.clearTimeout(this.retryTimer);
    const wait = Math.min(this.retryMs, this.o.maxRetryMs);
    this.retryMs = Math.min(this.retryMs * 2, this.o.maxRetryMs);
    this.retryTimer = this.o.setTimeout(() => {
      this.retryTimer = undefined;
      again();
    }, wait);
  }

  private readonly onAwareness = (
    changes: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ) => {
    if (origin === REMOTE || this.destroyed) return;
    const mine = [...changes.added, ...changes.updated, ...changes.removed].includes(
      this.doc.clientID,
    );
    if (!mine) return;
    if (this.presenceTimer !== undefined) {
      this.presenceDue = true;
      return;
    }
    this.sendPresence();
    this.presenceTimer = this.o.setTimeout(() => {
      this.presenceTimer = undefined;
      if (this.presenceDue) {
        this.presenceDue = false;
        this.sendPresence();
      }
    }, this.o.presenceMs);
  };

  private sendPresence() {
    if (this.destroyed) return;
    const update = encodeAwarenessUpdate(this.awareness, [this.doc.clientID]);
    // Cursors are best effort: a lost one is replaced by the next.
    this.transport.postPresence(this.id, update).catch(() => undefined);
  }
}
