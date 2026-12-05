// SPDX-License-Identifier: AGPL-3.0-only
import { queryOptions, useQuery } from '@tanstack/react-query';
import { apiFetch, type components } from '@cenacle/core/api';
import { workspacesQuery } from '../chat/workspaces';

export type App = components['schemas']['App'];
export type AppView = components['schemas']['AppView'];
export type BotFeatures = components['schemas']['BotFeatures'];
export type Unfurl = components['schemas']['Unfurl'];

const post = <T>(url: string, body?: unknown) =>
  apiFetch<T>(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });

/** The workspace's apps and what they offer (members; guests see none). */
export const appsQuery = (workspaceId: string | undefined) =>
  queryOptions({
    queryKey: ['apps', workspaceId],
    queryFn: () =>
      apiFetch<{ apps: App[] }>(`/api/workspaces/${workspaceId}/apps`).then((r) => r.apps),
    enabled: !!workspaceId,
    staleTime: 5 * 60_000,
    retry: false,
  });

/** The workspace's apps for members; guests are not asked for them (the server refuses). */
export function useApps(workspaceId: string | undefined, enabled = true): App[] {
  const role = useQuery(workspacesQuery).data?.find((w) => w.id === workspaceId)?.role;
  const query = appsQuery(workspaceId);
  return (
    useQuery({
      ...query,
      enabled: query.enabled !== false && enabled && !!role && role !== 'guest',
    }).data ?? []
  );
}

export const runAppMessageAction = (
  m: { id: string; channel_id: string },
  botId: string,
  actionId: string,
) =>
  post<components['schemas']['InteractionResult']>(
    `/api/channels/${m.channel_id}/messages/${m.id}/app-actions`,
    { bot_id: botId, action_id: actionId },
  );

export const openAppConversation = (botId: string) =>
  post<{ channel_id: string }>(`/api/apps/${botId}/conversation`);

/** An app's page: its home (no tab) or a channel tab. */
export const openAppView = (channelId: string, tabId?: string) =>
  post<AppView>(`/api/channels/${channelId}/app-view`, tabId ? { tab_id: tabId } : {});

export const botFeaturesQuery = (botId: string) =>
  queryOptions({
    queryKey: ['bot-features', botId],
    queryFn: () => apiFetch<BotFeatures>(`/api/bots/${botId}/features`),
  });

export const setBotFeatures = (botId: string, f: BotFeatures) =>
  apiFetch<BotFeatures>(`/api/bots/${botId}/features`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(f),
  });
