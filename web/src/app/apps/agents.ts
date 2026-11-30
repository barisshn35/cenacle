// SPDX-License-Identifier: AGPL-3.0-only
import { queryOptions } from '@tanstack/react-query';
import i18next from 'i18next';
import { toast } from 'sonner';
import { apiFetch, type components } from '@cenacle/core/api';

export type Agent = components['schemas']['Agent'];
export type AgentInput = components['schemas']['AgentInput'];
export type AgentRun = components['schemas']['AgentRun'];
export type AgentTool = components['schemas']['AgentTool'];

export const AGENT_TOOLS: AgentTool[] = [
  'read_channel',
  'read_thread',
  'search_messages',
  'list_meetings',
];

const json = (body: unknown, method = 'POST') => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

/** A workspace's AI agents and the models they may use (owners and admins). */
export const agentsQuery = (workspaceId: string) =>
  queryOptions({
    queryKey: ['agents', workspaceId],
    queryFn: () =>
      apiFetch<{ agents: Agent[]; models: string[] }>(`/api/workspaces/${workspaceId}/agents`),
  });

export const agentRunsQuery = (botId: string) =>
  queryOptions({
    queryKey: ['agent-runs', botId],
    queryFn: () => apiFetch<{ runs: AgentRun[] }>(`/api/agents/${botId}/runs`).then((r) => r.runs),
  });

export const createAgent = (workspaceId: string, input: AgentInput) =>
  apiFetch<Agent>(`/api/workspaces/${workspaceId}/agents`, json(input));

export const updateAgent = (botId: string, input: AgentInput) =>
  apiFetch<Agent>(`/api/agents/${botId}`, json(input, 'PUT'));

/** agent.failed: an agent could not answer the person; they are told why. */
export function agentFailed(ev: { agent: string; reason: string }) {
  toast.error(i18next.t('agents.failed', { agent: ev.agent || i18next.t('agents.anAgent') }), {
    description: ev.reason,
  });
}
