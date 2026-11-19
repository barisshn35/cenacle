// SPDX-License-Identifier: AGPL-3.0-only
// Drafts kept on the server (G30, ADR 0063): unsent text follows the person
// between devices. The device keeps its own copy too, so typing never waits
// on the network and nothing is lost offline; encrypted channels' drafts stay
// on the device only.
import { queryOptions, useQuery, type QueryClient } from '@tanstack/react-query';
import { apiFetch, type components } from '@cenacle/core/api';
import { DraftStore, type Draft } from '@cenacle/core/drafts';
import { useActiveWorkspace } from '../chat/active-workspace';
import { channelsQuery } from '../chat/data';

export type ServerDraft = components['schemas']['Draft'];

/** Drafts belong to one implicit workspace on the device. */
export const DEVICE_WORKSPACE = 'default';

/** The device's drafts, shared by the composers and the Drafts view. */
export const localDrafts = new DraftStore();

/** The device key of a channel's or a thread's draft. */
export const localKey = (channelId: string, rootId: string | null) => ({
  workspaceId: DEVICE_WORKSPACE,
  channelId: rootId ? `${channelId}:${rootId}` : channelId,
});

const parseKey = (k: string) => {
  const [channelId = '', rootId] = k.split(':');
  return { channelId, rootId: rootId ?? null };
};

export interface Drafts {
  /** The server keeps drafts (the installation allows it and it answered). */
  synced: boolean;
  server: ServerDraft[];
  local: Draft[];
}

/** A draft as the Drafts view shows it. */
export interface DraftItem {
  channelId: string;
  rootId: string | null;
  body: string;
  updatedAt: number;
}

export const draftsQuery = queryOptions({
  queryKey: ['drafts'],
  queryFn: async (): Promise<Drafts> => {
    const [server, local] = await Promise.all([
      // Offline, the device's drafts still show.
      apiFetch<{ enabled: boolean; drafts: ServerDraft[] }>('/api/me/drafts').catch(() => null),
      localDrafts.list(DEVICE_WORKSPACE).catch(() => [] as Draft[]),
    ]);
    if (!server?.enabled) return { synced: false, server: [], local };
    // A draft the server held and no longer does was sent or thrown away on
    // another device: this device forgets it too.
    const held = new Set(
      server.drafts.map((d) => localKey(d.channel_id, d.root_id ?? null).channelId),
    );
    const gone = local.filter((d) => d.synced && !held.has(d.channelId));
    await Promise.allSettled(gone.map((d) => localDrafts.delete(d)));
    return { synced: true, server: server.drafts, local: local.filter((d) => !gone.includes(d)) };
  },
  staleTime: 30_000,
});

/** The server's draft of a channel or thread, if it holds one. */
export const serverDraft = (data: Drafts | undefined, channelId: string, rootId: string | null) =>
  data?.server.find((d) => d.channel_id === channelId && (d.root_id ?? null) === rootId);

/**
 * Every draft once: the device's copy wins while it holds changes the server
 * has not seen yet (typed offline) and is newer.
 */
export function draftItems(data: Drafts): DraftItem[] {
  const items = new Map<string, DraftItem>();
  for (const d of data.server) {
    const rootId = d.root_id ?? null;
    items.set(localKey(d.channel_id, rootId).channelId, {
      channelId: d.channel_id,
      rootId,
      body: d.body,
      updatedAt: Date.parse(d.updated_at),
    });
  }
  for (const d of data.local) {
    const known = items.get(d.channelId);
    if (known && (d.synced || known.updatedAt >= d.updatedAt)) continue;
    items.set(d.channelId, { ...parseKey(d.channelId), body: d.body, updatedAt: d.updatedAt });
  }
  return [...items.values()].sort((a, b) => b.updatedAt - a.updatedAt);
}

const draftPath = (channelId: string, rootId: string | null) =>
  `/api/me/drafts/${channelId}${rootId ? `?root_id=${rootId}` : ''}`;

/** Keeps a draft on the server and notes it on the device and in the cache. */
export async function syncDraft(
  queryClient: QueryClient,
  channelId: string,
  rootId: string | null,
  body: string,
) {
  const saved = await apiFetch<ServerDraft>(draftPath(channelId, rootId), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ body }),
  });
  await localDrafts.markSynced(localKey(channelId, rootId), body).catch(() => undefined);
  queryClient.setQueryData<Drafts>(draftsQuery.queryKey, (data) =>
    data
      ? {
          ...data,
          server: [
            saved,
            ...data.server.filter(
              (d) => !(d.channel_id === channelId && (d.root_id ?? null) === rootId),
            ),
          ],
        }
      : data,
  );
  return saved;
}

/** Forgets a draft on the server (it was sent, or thrown away). */
export async function unsyncDraft(
  queryClient: QueryClient,
  channelId: string,
  rootId: string | null,
) {
  queryClient.setQueryData<Drafts>(draftsQuery.queryKey, (data) =>
    data
      ? {
          ...data,
          server: data.server.filter(
            (d) => !(d.channel_id === channelId && (d.root_id ?? null) === rootId),
          ),
        }
      : data,
  );
  await apiFetch<void>(draftPath(channelId, rootId), { method: 'DELETE' });
}

/** Throws a draft away everywhere (the Drafts view). */
export async function discardDraft(
  queryClient: QueryClient,
  synced: boolean,
  item: Pick<DraftItem, 'channelId' | 'rootId'>,
) {
  const key = localKey(item.channelId, item.rootId);
  queryClient.setQueryData<Drafts>(draftsQuery.queryKey, (data) =>
    data ? { ...data, local: data.local.filter((d) => d.channelId !== key.channelId) } : data,
  );
  await localDrafts.delete(key);
  if (synced) await unsyncDraft(queryClient, item.channelId, item.rootId);
}

/** Puts a thrown-away draft back (undo). */
export async function restoreDraft(queryClient: QueryClient, synced: boolean, item: DraftItem) {
  await localDrafts.save(localKey(item.channelId, item.rootId), item.body);
  if (synced)
    await syncDraft(queryClient, item.channelId, item.rootId, item.body).catch(() => undefined);
  await queryClient.invalidateQueries({ queryKey: draftsQuery.queryKey });
}

/** The drafts of the active workspace's channels, newest first. */
export function useWorkspaceDrafts(data: Drafts | undefined) {
  const ws = useActiveWorkspace().id;
  const channels = useQuery(channelsQuery).data;
  if (!data || !channels) return [];
  const here = new Map(channels.filter((c) => c.workspace_id === ws).map((c) => [c.id, c]));
  return draftItems(data).flatMap((d) => {
    const channel = here.get(d.channelId);
    return channel ? [{ ...d, channel }] : [];
  });
}
