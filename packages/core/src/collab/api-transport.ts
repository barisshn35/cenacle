// SPDX-License-Identifier: Apache-2.0
// The chat server's shared document API (ADR 0058) as a DocTransport.
import { ApiError, apiFetch } from '../api';
import {
  DocNotEmpty,
  NotAllowed,
  SnapshotNeeded,
  UpdatesFolded,
  type DocPayload,
  type DocTransport,
  type DocUpdate,
} from './shared-doc';

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  // In pieces: String.fromCharCode takes a limited number of arguments.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

function fromBase64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const updatesOf = (u: { seq: number; data: string }[]): DocUpdate[] =>
  u.map((x) => ({ seq: x.seq, data: fromBase64(x.data) }));

const post = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

/** Maps the server's refusals to the errors SharedDoc acts on. */
function known(err: unknown): unknown {
  if (err instanceof ApiError) {
    if (err.problem.code === 'snapshot_needed') return new SnapshotNeeded();
    if (err.problem.code === 'doc_updates_folded') return new UpdatesFolded();
    if (err.problem.code === 'doc_not_empty') return new DocNotEmpty();
    if (err.status === 403) return new NotAllowed();
  }
  return err;
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  try {
    return await apiFetch<T>(path, init);
  } catch (err) {
    throw known(err);
  }
}

export const apiDocTransport: DocTransport = {
  async load(id) {
    const d = await call<{
      state: string | null;
      state_seq: number;
      updates: { seq: number; data: string }[];
      last_seq: number;
      more: boolean;
      can_edit: boolean;
    }>(`/api/docs/${id}`);
    const payload: DocPayload = {
      state: d.state ? fromBase64(d.state) : null,
      stateSeq: d.state_seq,
      updates: updatesOf(d.updates),
      lastSeq: d.last_seq,
      more: d.more,
      canEdit: d.can_edit,
    };
    return payload;
  },
  async updatesAfter(id, after) {
    const r = await call<{
      updates: { seq: number; data: string }[];
      last_seq: number;
      more: boolean;
    }>(`/api/docs/${id}/updates?after=${after}`);
    return { updates: updatesOf(r.updates), lastSeq: r.last_seq, more: r.more };
  },
  async postUpdate(id, data, first) {
    const r = await call<{ seq: number }>(
      `/api/docs/${id}/updates`,
      post(first ? { data: toBase64(data), first } : { data: toBase64(data) }),
    );
    return r.seq;
  },
  async postSnapshot(id, seq, state, text) {
    await call<void>(`/api/docs/${id}/snapshot`, post({ seq, state: toBase64(state), text }));
  },
  async postPresence(id, data) {
    await call<void>(`/api/docs/${id}/presence`, post({ data: toBase64(data) }));
  },
};

export { fromBase64, toBase64 };
