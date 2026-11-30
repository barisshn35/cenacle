// SPDX-License-Identifier: AGPL-3.0-only
import { useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeftIcon, PlusIcon, SparklesIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { ApiError } from '@cenacle/core/api';
import { Button } from '@cenacle/ui/components/button';
import { InlineError } from '@cenacle/ui/components/error-state';
import { Input } from '@cenacle/ui/components/input';
import { Label } from '@cenacle/ui/components/label';
import { Skeleton } from '@cenacle/ui/components/skeleton';
import { dateLocale } from '../../i18n/time-format';
import type { Workspace } from '../chat/workspaces';
import { updateBot } from '../chat/bots';
import {
  AGENT_TOOLS,
  agentRunsQuery,
  agentsQuery,
  createAgent,
  updateAgent,
  type Agent,
  type AgentInput,
} from './agents';

/** Marks a message as an AI agent's answer. */
export function AIAnswerLabel({ model }: { model: string }) {
  const { t } = useTranslation();
  return (
    <p
      data-testid="ai-answer"
      className="flex items-center gap-1 text-xs font-medium text-muted-foreground"
    >
      <SparklesIcon aria-hidden className="size-3.5" strokeWidth={1.75} />
      {t('agents.written', { model })}
    </p>
  );
}

/**
 * The workspace's AI agents (ADR 0066): bot accounts that answer with the
 * server's model when someone mentions them. Owners and admins only, when
 * the server has a model.
 */
export function AgentsSection({ workspace }: { workspace: Workspace }) {
  const { t } = useTranslation();
  const id = useId();
  const agents = useQuery(agentsQuery(workspace.id));
  const [editing, setEditing] = useState<Agent | 'new' | null>(null);
  if (agents.isError) return null; // no model on this server
  if (agents.isPending) return <Skeleton className="h-10" />;
  const { agents: list, models } = agents.data;

  if (editing) {
    return (
      <AgentForm
        workspace={workspace}
        agent={editing === 'new' ? undefined : editing}
        models={models}
        onDone={() => setEditing(null)}
      />
    );
  }
  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-2">
      <h3 id={`${id}-title`} className="flex items-center gap-2 text-sm font-semibold">
        <SparklesIcon aria-hidden strokeWidth={1.75} className="size-4" />
        {t('agents.title')}
      </h3>
      <p className="text-xs text-muted-foreground">{t('agents.hint')}</p>
      <ul className="flex flex-col divide-y rounded-lg border">
        {list.length === 0 && (
          <li className="px-3 py-2 text-sm text-muted-foreground">{t('agents.none')}</li>
        )}
        {list.map((a) => (
          <li key={a.bot_id}>
            <button
              type="button"
              onClick={() => setEditing(a)}
              className="flex min-h-target w-full items-center gap-2 px-3 py-2 text-start text-sm outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{a.name}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {a.description || a.model}
                </span>
              </span>
              {a.disabled && (
                <span className="text-xs text-muted-foreground">{t('bots.disabledLabel')}</span>
              )}
            </button>
          </li>
        ))}
      </ul>
      {list.length < 10 && (
        <Button variant="outline" className="self-start" onClick={() => setEditing('new')}>
          <PlusIcon aria-hidden strokeWidth={1.75} />
          {t('agents.new')}
        </Button>
      )}
    </section>
  );
}

function AgentForm({
  workspace,
  agent,
  models,
  onDone,
}: {
  workspace: Workspace;
  agent?: Agent;
  models: string[];
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const queryClient = useQueryClient();
  const [input, setInput] = useState<AgentInput>({
    name: agent?.name ?? '',
    description: agent?.description ?? '',
    instructions: agent?.instructions ?? '',
    model: agent?.model ?? models[0] ?? '',
    tools: agent?.tools ?? ['read_thread', 'search_messages'],
  });
  const save = useMutation({
    mutationFn: () => (agent ? updateAgent(agent.bot_id, input) : createAgent(workspace.id, input)),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['agents', workspace.id] });
      toast.success(t('agents.saved'));
      onDone();
    },
  });
  const set = (change: Partial<AgentInput>) => setInput((s) => ({ ...s, ...change }));
  const toggle = useMutation({
    mutationFn: () => updateBot(agent!.bot_id, { disabled: !agent!.disabled }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['agents', workspace.id] });
      onDone();
    },
    onError: () => toast.error(t('bots.changeFailed')),
  });

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="icon-sm" aria-label={t('bots.back')} onClick={onDone}>
          <ArrowLeftIcon strokeWidth={1.75} />
        </Button>
        <h3 className="flex-1 truncate font-semibold">{agent ? agent.name : t('agents.new')}</h3>
        {agent && (
          <Button
            size="sm"
            variant="outline"
            disabled={toggle.isPending}
            onClick={() => toggle.mutate()}
          >
            {agent.disabled ? t('glossary.enable') : t('glossary.disable')}
          </Button>
        )}
      </div>
      <form
        className="grid gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-name`}>{t('agents.name')}</Label>
          <Input
            id={`${id}-name`}
            value={input.name}
            required
            maxLength={64}
            onChange={(e) => set({ name: e.target.value })}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-description`}>{t('agents.description')}</Label>
          <Input
            id={`${id}-description`}
            value={input.description ?? ''}
            maxLength={250}
            onChange={(e) => set({ description: e.target.value })}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-instructions`}>{t('agents.instructions')}</Label>
          <textarea
            id={`${id}-instructions`}
            rows={6}
            maxLength={4000}
            value={input.instructions}
            aria-describedby={`${id}-instructions-hint`}
            onChange={(e) => set({ instructions: e.target.value })}
            className="w-full resize-y rounded-lg border border-input bg-background px-2.5 py-1.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
          />
          <p id={`${id}-instructions-hint`} className="text-xs text-muted-foreground">
            {t('agents.instructionsHint')}
          </p>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-model`}>{t('agents.model')}</Label>
          <select
            id={`${id}-model`}
            value={input.model}
            onChange={(e) => set({ model: e.target.value })}
            className="h-9 min-h-target rounded-lg border border-input bg-background px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            {models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </div>
        <fieldset className="grid gap-1.5">
          <legend className="text-sm font-medium">{t('agents.tools')}</legend>
          <p className="text-xs text-muted-foreground">{t('agents.toolsHint')}</p>
          {AGENT_TOOLS.map((tool) => (
            <div key={tool} className="flex min-h-target items-start gap-2.5 text-sm">
              <input
                id={`${id}-${tool}`}
                type="checkbox"
                className="mt-1 size-4"
                data-target-exempt
                checked={input.tools.includes(tool)}
                onChange={(e) =>
                  set({
                    tools: e.target.checked
                      ? [...input.tools, tool]
                      : input.tools.filter((x) => x !== tool),
                  })
                }
              />
              <label htmlFor={`${id}-${tool}`}>{t(`agents.tool.${tool}`)}</label>
            </div>
          ))}
        </fieldset>
        {save.isError && (
          <InlineError
            problem={save.error instanceof ApiError ? save.error.problem : { status: 500 }}
          />
        )}
        <Button
          type="submit"
          className="justify-self-start"
          disabled={save.isPending || !input.name.trim()}
          aria-busy={save.isPending || undefined}
        >
          {agent ? t('agents.save') : t('agents.create')}
        </Button>
      </form>
      {agent && (
        <>
          <p className="text-sm text-muted-foreground">{t('agents.addToChannels')}</p>
          <AgentRuns botId={agent.bot_id} />
        </>
      )}
    </div>
  );
}

function AgentRuns({ botId }: { botId: string }) {
  const { t } = useTranslation();
  const id = useId();
  const runs = useQuery(agentRunsQuery(botId));
  const time = new Intl.DateTimeFormat(dateLocale(), { dateStyle: 'short', timeStyle: 'short' });
  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-2">
      <h4 id={`${id}-title`} className="text-sm font-semibold">
        {t('agents.runs')}
      </h4>
      <p className="text-xs text-muted-foreground">{t('agents.runsHint')}</p>
      {runs.isPending ? (
        <Skeleton className="h-10" />
      ) : (runs.data ?? []).length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('agents.noRuns')}</p>
      ) : (
        <ul className="flex flex-col divide-y rounded-lg border text-sm" data-testid="agent-runs">
          {runs.data!.map((r) => (
            <li key={r.id} className="flex flex-col gap-0.5 px-3 py-2">
              <span>
                {t(`agents.status.${r.status}`)} ·{' '}
                {r.channel_name
                  ? t('agents.runIn', { name: r.user_name, channel: r.channel_name })
                  : t('agents.runPrivate', { name: r.user_name })}
              </span>
              <span className="text-xs text-muted-foreground">
                {time.format(new Date(r.created_at))}
                {r.tools_used.length > 0 && ` · ${r.tools_used.join(', ')}`}
                {r.reason && ` · ${r.reason}`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
