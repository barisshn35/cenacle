// SPDX-License-Identifier: AGPL-3.0-only
import { useId, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeftIcon,
  BlocksIcon,
  BotIcon,
  CopyIcon,
  KeyRoundIcon,
  MousePointerClickIcon,
  PlusIcon,
  RadioTowerIcon,
  SquareSlashIcon,
  Trash2Icon,
  WebhookIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { ApiError, apiFetch } from '@cenacle/core/api';
import { Button } from '@cenacle/ui/components/button';
import { ConfirmDialog } from '@cenacle/ui/components/confirm-dialog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@cenacle/ui/components/dialog';
import { InlineError } from '@cenacle/ui/components/error-state';
import { Input } from '@cenacle/ui/components/input';
import { Label } from '@cenacle/ui/components/label';
import { Skeleton } from '@cenacle/ui/components/skeleton';
import { BotBadge } from './bot-badge';
import {
  botCommandsQuery,
  botsQuery,
  botTokensQuery,
  createBot,
  createBotCommand,
  createBotToken,
  createSubscription,
  createWebhook,
  deleteBotCommand,
  deleteSubscription,
  deleteWebhook,
  deliveriesQuery,
  resendDelivery,
  revokeBotToken,
  rotateBotToken,
  SUBSCRIBABLE_EVENTS,
  subscriptionsQuery,
  updateBot,
  webhooksQuery,
  type Bot,
  type BotScope,
  type SlashCommand,
  type SubscribableEvent,
  type Subscription,
  type Webhook,
} from './bots';
import { directoryQuery, isConversation } from './data';
import { botFeaturesQuery, setBotFeatures, type BotFeatures } from '../apps/apps';
import { AgentsSection } from '../apps/agents-ui';
import { useSession } from '../auth/session';
import type { Workspace } from './workspaces';
import { dateLocale } from '../../i18n/time-format';

const selectClass =
  'min-h-target h-8 w-full rounded-lg border border-input bg-background px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50';

function problemOf(err: unknown) {
  return err instanceof ApiError ? err.problem : { status: 500 };
}

/** A secret shown once, with a copy button. */
function Secret({ label, value }: { label: string; value: string }) {
  const { t } = useTranslation();
  return (
    <div
      role="status"
      className="flex flex-col gap-2 rounded-lg border border-warning/40 bg-warning/5 p-3 text-sm"
    >
      <p className="font-medium">{label}</p>
      <div className="flex items-center gap-2">
        <code
          data-testid="secret"
          className="min-w-0 flex-1 font-mono text-xs break-all select-all"
        >
          {value}
        </code>
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            void navigator.clipboard
              .writeText(value)
              .then(() => toast(t('bots.copied')))
              .catch(() => toast.error(t('bots.copyFailed')))
          }
        >
          <CopyIcon aria-hidden strokeWidth={1.75} />
          {t('bots.copy')}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{t('bots.shownOnce')}</p>
    </div>
  );
}

function CreateBotForm({ workspace, onDone }: { workspace: Workspace; onDone: (b: Bot) => void }) {
  const { t } = useTranslation();
  const id = useId();
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const create = useMutation({
    mutationFn: () => createBot(workspace.id, name.trim(), description.trim()),
    onSuccess: async (bot) => {
      await queryClient.invalidateQueries({ queryKey: ['bots', workspace.id] });
      onDone(bot);
    },
  });
  return (
    <form
      className="grid gap-2 rounded-lg border p-3"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (name.trim()) create.mutate();
      }}
    >
      <Label htmlFor={`${id}-name`}>{t('bots.name')}</Label>
      <Input
        id={`${id}-name`}
        value={name}
        maxLength={80}
        onChange={(e) => setName(e.target.value)}
      />
      <Label htmlFor={`${id}-description`}>{t('bots.description')}</Label>
      <Input
        id={`${id}-description`}
        value={description}
        maxLength={250}
        onChange={(e) => setDescription(e.target.value)}
      />
      {create.isError && <InlineError problem={problemOf(create.error)} />}
      <Button
        type="submit"
        className="justify-self-start"
        disabled={!name.trim() || create.isPending}
      >
        {t('bots.create')}
      </Button>
    </form>
  );
}

function Tokens({ bot }: { bot: Bot }) {
  const { t } = useTranslation();
  const id = useId();
  const queryClient = useQueryClient();
  const tokens = useQuery(botTokensQuery(bot.id));
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<BotScope[]>(['messages:write']);
  const [days, setDays] = useState('365');
  const [secret, setSecret] = useState<string>();
  const [revoking, setRevoking] = useState<{ id: string; name: string }>();
  const [rotating, setRotating] = useState<{ id: string; name: string }>();
  const [overlap, setOverlap] = useState('24');
  const reload = () => queryClient.invalidateQueries({ queryKey: ['bot-tokens', bot.id] });
  const create = useMutation({
    mutationFn: () =>
      createBotToken(bot.id, {
        name: name.trim(),
        scopes,
        ...(days ? { expires_in_days: Number(days) } : {}),
      }),
    onSuccess: async ({ secret }) => {
      setSecret(secret);
      setName('');
      await reload();
    },
  });
  const toggle = (scope: BotScope, on: boolean) =>
    setScopes((s) => (on ? [...s, scope] : s.filter((x) => x !== scope)));

  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-2">
      <h3 id={`${id}-title`} className="flex items-center gap-2 text-sm font-semibold">
        <KeyRoundIcon aria-hidden strokeWidth={1.75} className="size-4" />
        {t('bots.tokens')}
      </h3>
      <p className="text-xs text-muted-foreground">{t('bots.tokensHint')}</p>
      {tokens.isPending ? (
        <Skeleton className="h-9" />
      ) : (
        <ul className="flex flex-col divide-y rounded-lg border">
          {(tokens.data ?? []).length === 0 && (
            <li className="px-3 py-2 text-sm text-muted-foreground">{t('bots.noTokens')}</li>
          )}
          {(tokens.data ?? []).map((tk) => (
            <li
              key={tk.id}
              data-testid="token"
              className="flex items-center gap-2 px-3 py-2 text-sm"
            >
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{tk.name}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {tk.scopes.join(', ')}
                  {tk.expires_at &&
                    ` · ${t('bots.expires', { date: new Date(tk.expires_at).toLocaleDateString() })}`}
                </p>
              </div>
              <Button
                size="sm"
                variant="outline"
                aria-label={t('bots.rotateNamed', { token: tk.name })}
                onClick={() => setRotating({ id: tk.id, name: tk.name })}
              >
                {t('bots.rotate')}
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="text-destructive"
                aria-label={t('bots.revokeNamed', { token: tk.name })}
                onClick={() => setRevoking({ id: tk.id, name: tk.name })}
              >
                {t('glossary.revokeToken')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {secret && <Secret label={t('bots.tokenCreated')} value={secret} />}
      <form
        className="grid gap-2 rounded-lg border p-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim() && scopes.length) create.mutate();
        }}
      >
        <Label htmlFor={`${id}-name`}>{t('bots.tokenName')}</Label>
        <Input
          id={`${id}-name`}
          value={name}
          maxLength={80}
          onChange={(e) => setName(e.target.value)}
        />
        <fieldset className="flex flex-wrap gap-x-4">
          <legend className="mb-1 text-sm font-medium">{t('bots.scopes')}</legend>
          {(['messages:write', 'messages:read'] as const).map((scope) => (
            <label key={scope} data-target className="flex min-h-target items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={scopes.includes(scope)}
                onChange={(e) => toggle(scope, e.target.checked)}
                className="size-4 accent-primary"
                // The whole label is the target (at least 24 px).
                data-target-exempt
              />
              {t(`bots.scope.${scope === 'messages:write' ? 'write' : 'read'}`)}
            </label>
          ))}
        </fieldset>
        <Label htmlFor={`${id}-days`}>{t('bots.expiry')}</Label>
        <select
          id={`${id}-days`}
          className={selectClass}
          value={days}
          onChange={(e) => setDays(e.target.value)}
        >
          <option value="30">{t('bots.days', { count: 30 })}</option>
          <option value="90">{t('bots.days', { count: 90 })}</option>
          <option value="365">{t('bots.days', { count: 365 })}</option>
          <option value="">{t('bots.never')}</option>
        </select>
        {create.isError && <InlineError problem={problemOf(create.error)} />}
        <Button
          type="submit"
          className="justify-self-start"
          disabled={!name.trim() || scopes.length === 0 || create.isPending}
        >
          <PlusIcon aria-hidden strokeWidth={1.75} />
          {t('bots.createToken')}
        </Button>
      </form>
      <ConfirmDialog
        open={!!revoking}
        onOpenChange={(open) => !open && setRevoking(undefined)}
        severity="s3"
        irreversible
        title={t('bots.revokeTitle', { token: revoking?.name ?? '' })}
        description={<p>{t('bots.revokeDescription', { bot: bot.name })}</p>}
        confirmLabel={t('glossary.revokeToken')}
        onConfirm={async () => {
          await revokeBotToken(bot.id, revoking!.id);
          await reload();
          toast(t('bots.revoked', { token: revoking!.name }));
        }}
      />
      <ConfirmDialog
        open={!!rotating}
        onOpenChange={(open) => !open && setRotating(undefined)}
        severity="s2"
        title={t('bots.rotateTitle', { token: rotating?.name ?? '' })}
        description={
          <div className="grid gap-2">
            <p>{t('bots.rotateDescription')}</p>
            <Label htmlFor={`${id}-overlap`}>{t('bots.overlap')}</Label>
            <select
              id={`${id}-overlap`}
              className={selectClass}
              value={overlap}
              onChange={(e) => setOverlap(e.target.value)}
            >
              <option value="0">{t('bots.overlapNone')}</option>
              <option value="1">{t('bots.hours', { count: 1 })}</option>
              <option value="24">{t('bots.hours', { count: 24 })}</option>
              <option value="168">{t('bots.hours', { count: 168 })}</option>
            </select>
          </div>
        }
        confirmLabel={t('bots.rotate')}
        onConfirm={async () => {
          const { secret } = await rotateBotToken(bot.id, rotating!.id, Number(overlap));
          setSecret(secret);
          await reload();
        }}
      />
    </section>
  );
}

function Webhooks({ bot, workspace }: { bot: Bot; workspace: Workspace }) {
  const { t } = useTranslation();
  const id = useId();
  const queryClient = useQueryClient();
  const hooks = useQuery(webhooksQuery(bot.id));
  const channels = useQuery(directoryQuery(workspace.id));
  const options = (channels.data ?? []).filter((c) => !isConversation(c) && !c.archived);
  const [name, setName] = useState('');
  const [channelId, setChannelId] = useState('');
  const [kind, setKind] = useState<Webhook['kind']>('generic');
  const [url, setUrl] = useState<string>();
  const [removing, setRemoving] = useState<Webhook>();
  const reload = () => queryClient.invalidateQueries({ queryKey: ['webhooks', bot.id] });
  const channel = channelId || options[0]?.id || '';
  const create = useMutation({
    mutationFn: () => createWebhook(bot.id, { name: name.trim(), channel_id: channel, kind }),
    onSuccess: async ({ url }) => {
      setUrl(url);
      setName('');
      await reload();
    },
  });

  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-2">
      <h3 id={`${id}-title`} className="flex items-center gap-2 text-sm font-semibold">
        <WebhookIcon aria-hidden strokeWidth={1.75} className="size-4" />
        {t('bots.webhooks')}
      </h3>
      <p className="text-xs text-muted-foreground">{t('bots.webhooksHint')}</p>
      <ul className="flex flex-col divide-y rounded-lg border">
        {(hooks.data ?? []).length === 0 && (
          <li className="px-3 py-2 text-sm text-muted-foreground">{t('bots.noWebhooks')}</li>
        )}
        {(hooks.data ?? []).map((h) => (
          <li
            key={h.id}
            data-testid="webhook"
            className="flex items-center gap-2 px-3 py-2 text-sm"
          >
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{h.name}</p>
              <p className="truncate text-xs text-muted-foreground">
                {t(`bots.kind.${h.kind}`)} → {h.channel_name}
              </p>
            </div>
            <Button
              size="sm"
              variant="outline"
              className="text-destructive"
              aria-label={t('bots.deleteWebhookNamed', { webhook: h.name })}
              onClick={() => setRemoving(h)}
            >
              {t('glossary.delete')}
            </Button>
          </li>
        ))}
      </ul>
      {url && (
        <Secret
          label={
            kind === 'generic' ? t('bots.webhookCreated') : t(`bots.webhookCreatedFor.${kind}`)
          }
          value={url}
        />
      )}
      <form
        className="grid gap-2 rounded-lg border p-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim() && channel) create.mutate();
        }}
      >
        <Label htmlFor={`${id}-name`}>{t('bots.webhookName')}</Label>
        <Input
          id={`${id}-name`}
          value={name}
          maxLength={80}
          onChange={(e) => setName(e.target.value)}
        />
        <Label htmlFor={`${id}-channel`}>{t('bots.channel')}</Label>
        <select
          id={`${id}-channel`}
          className={selectClass}
          value={channel}
          onChange={(e) => setChannelId(e.target.value)}
        >
          {options.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <Label htmlFor={`${id}-kind`}>{t('bots.kindLabel')}</Label>
        <select
          id={`${id}-kind`}
          className={selectClass}
          value={kind}
          onChange={(e) => setKind(e.target.value as Webhook['kind'])}
        >
          {(['generic', 'jira', 'gitlab', 'github', 'alertmanager', 'email'] as const).map((k) => (
            <option key={k} value={k}>
              {t(`bots.kind.${k}`)}
            </option>
          ))}
        </select>
        {create.isError && <InlineError problem={problemOf(create.error)} />}
        <Button
          type="submit"
          className="justify-self-start"
          disabled={!name.trim() || !channel || create.isPending}
        >
          <PlusIcon aria-hidden strokeWidth={1.75} />
          {t('bots.createWebhook')}
        </Button>
      </form>
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(open) => !open && setRemoving(undefined)}
        severity="s3"
        irreversible
        title={t('bots.deleteWebhookTitle', { webhook: removing?.name ?? '' })}
        description={<p>{t('bots.deleteWebhookDescription')}</p>}
        confirmLabel={t('bots.deleteWebhook')}
        onConfirm={async () => {
          await deleteWebhook(bot.id, removing!.id);
          await reload();
        }}
      />
    </section>
  );
}

function Commands({ bot }: { bot: Bot }) {
  const { t } = useTranslation();
  const id = useId();
  const queryClient = useQueryClient();
  const commands = useQuery(botCommandsQuery(bot.id));
  const [trigger, setTrigger] = useState('');
  const [url, setUrl] = useState('');
  const [description, setDescription] = useState('');
  const [hint, setHint] = useState('');
  const [secret, setSecret] = useState<string>();
  const [removing, setRemoving] = useState<SlashCommand>();
  const reload = async () => {
    await queryClient.invalidateQueries({ queryKey: ['bot-commands', bot.id] });
    await queryClient.invalidateQueries({ queryKey: ['commands'] });
  };
  const create = useMutation({
    mutationFn: () =>
      createBotCommand(bot.id, {
        trigger: trigger.trim().replace(/^\//, '').toLowerCase(),
        url: url.trim(),
        description: description.trim(),
        hint: hint.trim(),
      }),
    onSuccess: async ({ secret }) => {
      setSecret(secret);
      setTrigger('');
      setUrl('');
      setDescription('');
      setHint('');
      await reload();
    },
  });
  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-2">
      <h3 id={`${id}-title`} className="flex items-center gap-2 text-sm font-semibold">
        <SquareSlashIcon aria-hidden strokeWidth={1.75} className="size-4" />
        {t('bots.commands')}
      </h3>
      <p className="text-xs text-muted-foreground">{t('bots.commandsHint')}</p>
      <ul className="flex flex-col divide-y rounded-lg border">
        {(commands.data ?? []).length === 0 && (
          <li className="px-3 py-2 text-sm text-muted-foreground">{t('bots.noCommands')}</li>
        )}
        {(commands.data ?? []).map((c) => (
          <li
            key={c.id}
            data-testid="command"
            className="flex items-center gap-2 px-3 py-2 text-sm"
          >
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">/{c.trigger}</p>
              <p className="truncate text-xs text-muted-foreground">
                {c.url || t('bots.socket.over')}
              </p>
            </div>
            <Button
              size="sm"
              variant="outline"
              className="text-destructive"
              aria-label={t('bots.deleteCommandNamed', { command: `/${c.trigger}` })}
              onClick={() => setRemoving(c)}
            >
              {t('glossary.delete')}
            </Button>
          </li>
        ))}
      </ul>
      {secret && <Secret label={t('bots.signingSecret')} value={secret} />}
      <form
        className="grid gap-2 rounded-lg border p-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (trigger.trim() && (url.trim() || bot.socket_mode)) create.mutate();
        }}
      >
        <Label htmlFor={`${id}-trigger`}>{t('bots.trigger')}</Label>
        <Input
          id={`${id}-trigger`}
          value={trigger}
          maxLength={33}
          placeholder="/deploy"
          autoCapitalize="none"
          onChange={(e) => setTrigger(e.target.value)}
        />
        <Label htmlFor={`${id}-url`}>
          {bot.socket_mode ? t('bots.socket.optionalUrl') : t('bots.requestUrl')}
        </Label>
        <Input
          id={`${id}-url`}
          type="url"
          value={url}
          maxLength={2000}
          placeholder="https://"
          onChange={(e) => setUrl(e.target.value)}
        />
        <Label htmlFor={`${id}-description`}>{t('bots.commandDescription')}</Label>
        <Input
          id={`${id}-description`}
          value={description}
          maxLength={200}
          onChange={(e) => setDescription(e.target.value)}
        />
        <Label htmlFor={`${id}-hint`}>{t('bots.commandHint')}</Label>
        <Input
          id={`${id}-hint`}
          value={hint}
          maxLength={100}
          onChange={(e) => setHint(e.target.value)}
        />
        {create.isError && <InlineError problem={problemOf(create.error)} />}
        <Button
          type="submit"
          className="justify-self-start"
          disabled={!trigger.trim() || (!url.trim() && !bot.socket_mode) || create.isPending}
        >
          <PlusIcon aria-hidden strokeWidth={1.75} />
          {t('bots.createCommand')}
        </Button>
      </form>
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(open) => !open && setRemoving(undefined)}
        severity="s2"
        irreversible
        title={t('bots.deleteCommandTitle', { command: `/${removing?.trigger ?? ''}` })}
        description={<p>{t('bots.deleteCommandDescription')}</p>}
        confirmLabel={t('bots.deleteCommand')}
        onConfirm={async () => {
          await deleteBotCommand(bot.id, removing!.id);
          await reload();
        }}
      />
    </section>
  );
}

/** The delivery log of a subscription, newest first, with resending. */
function Deliveries({ bot, subscription }: { bot: Bot; subscription: Subscription }) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const log = useQuery(deliveriesQuery(bot.id, subscription.id));
  const resend = useMutation({
    mutationFn: (deliveryId: string) => resendDelivery(bot.id, deliveryId),
    onSuccess: async () => {
      toast(t('bots.resent'));
      await queryClient.invalidateQueries({ queryKey: ['deliveries', bot.id, subscription.id] });
    },
    onError: (err) =>
      toast.error(
        t(
          err instanceof ApiError && err.problem.code === 'delivery_not_sendable'
            ? 'bots.resendNotSendable'
            : 'bots.resendFailed',
        ),
      ),
  });
  const time = new Intl.DateTimeFormat(dateLocale(i18n.language), {
    dateStyle: 'short',
    timeStyle: 'medium',
  });
  const items = log.data?.deliveries ?? [];
  if (log.isPending) return <Skeleton className="h-9" />;
  return (
    <ul
      className="flex max-h-72 flex-col divide-y overflow-y-auto rounded-lg border"
      aria-label={t('bots.deliveries')}
    >
      {items.length === 0 && (
        <li className="px-3 py-2 text-sm text-muted-foreground">{t('bots.noDeliveries')}</li>
      )}
      {items.map((d) => (
        <li key={d.id} data-testid="delivery" className="flex items-center gap-2 px-3 py-2 text-sm">
          <div className="min-w-0 flex-1">
            <p className="truncate">
              <span className="font-mono text-xs">{d.event_type}</span>{' '}
              <span
                className={
                  d.status === 'failed'
                    ? 'text-destructive'
                    : d.status === 'succeeded'
                      ? 'text-success'
                      : 'text-muted-foreground'
                }
              >
                {t(`bots.deliveryStatus.${d.status}`)}
              </span>
            </p>
            <p className="truncate text-xs text-muted-foreground">
              {time.format(new Date(d.created_at))}
              {d.last_status != null && ` · HTTP ${d.last_status}`}
              {d.attempts > 1 && ` · ${t('bots.attempts', { count: d.attempts })}`}
              {d.status !== 'succeeded' && d.last_error && ` · ${d.last_error}`}
            </p>
          </div>
          {d.status !== 'pending' && (
            <Button
              size="sm"
              variant="outline"
              disabled={resend.isPending}
              onClick={() => resend.mutate(d.id)}
            >
              {t('bots.resend')}
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

function Events({ bot }: { bot: Bot }) {
  const { t } = useTranslation();
  const id = useId();
  const queryClient = useQueryClient();
  const subs = useQuery(subscriptionsQuery(bot.id));
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState<SubscribableEvent[]>(['message.created']);
  const [secret, setSecret] = useState<string>();
  const [open, setOpen] = useState<string>();
  const [removing, setRemoving] = useState<Subscription>();
  const reload = () => queryClient.invalidateQueries({ queryKey: ['subscriptions', bot.id] });
  const create = useMutation({
    mutationFn: () => createSubscription(bot.id, { url: url.trim(), events }),
    onSuccess: async ({ secret }) => {
      setSecret(secret);
      setUrl('');
      await reload();
    },
  });
  const toggle = (event: SubscribableEvent, on: boolean) =>
    setEvents((s) => (on ? [...s, event] : s.filter((x) => x !== event)));
  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-2">
      <h3 id={`${id}-title`} className="flex items-center gap-2 text-sm font-semibold">
        <RadioTowerIcon aria-hidden strokeWidth={1.75} className="size-4" />
        {t('bots.events')}
      </h3>
      <p className="text-xs text-muted-foreground">{t('bots.eventsHint')}</p>
      <ul className="flex flex-col divide-y rounded-lg border">
        {(subs.data ?? []).length === 0 && (
          <li className="px-3 py-2 text-sm text-muted-foreground">{t('bots.noSubscriptions')}</li>
        )}
        {(subs.data ?? []).map((sub) => (
          <li
            key={sub.id}
            data-testid="subscription"
            className="flex flex-col gap-2 px-3 py-2 text-sm"
          >
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{sub.url || t('bots.socket.over')}</p>
                <p className="truncate text-xs text-muted-foreground">{sub.events.join(', ')}</p>
              </div>
              <Button
                size="sm"
                variant="outline"
                aria-expanded={open === sub.id}
                onClick={() => setOpen(open === sub.id ? undefined : sub.id)}
              >
                {t('bots.deliveries')}
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="text-destructive"
                aria-label={t('bots.deleteSubscriptionNamed', { url: sub.url })}
                onClick={() => setRemoving(sub)}
              >
                {t('glossary.delete')}
              </Button>
            </div>
            {open === sub.id && <Deliveries bot={bot} subscription={sub} />}
          </li>
        ))}
      </ul>
      {secret && <Secret label={t('bots.signingSecret')} value={secret} />}
      <form
        className="grid gap-2 rounded-lg border p-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (url.trim() && events.length) create.mutate();
        }}
      >
        <Label htmlFor={`${id}-url`}>
          {bot.socket_mode ? t('bots.socket.optionalUrl') : t('bots.deliveryUrl')}
        </Label>
        <Input
          id={`${id}-url`}
          type="url"
          value={url}
          maxLength={2000}
          placeholder="https://"
          onChange={(e) => setUrl(e.target.value)}
        />
        <fieldset className="flex flex-wrap gap-x-4">
          <legend className="mb-1 text-sm font-medium">{t('bots.eventTypes')}</legend>
          {SUBSCRIBABLE_EVENTS.map((ev) => (
            <label key={ev} data-target className="flex min-h-target items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={events.includes(ev)}
                onChange={(e) => toggle(ev, e.target.checked)}
                className="size-4 accent-primary"
                data-target-exempt
              />
              {t(`bots.event.${ev.replace('.', '_')}`)}
            </label>
          ))}
        </fieldset>
        {create.isError && <InlineError problem={problemOf(create.error)} />}
        <Button
          type="submit"
          className="justify-self-start"
          disabled={(!url.trim() && !bot.socket_mode) || events.length === 0 || create.isPending}
        >
          <PlusIcon aria-hidden strokeWidth={1.75} />
          {t('bots.subscribe')}
        </Button>
      </form>
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(undefined)}
        severity="s2"
        irreversible
        title={t('bots.deleteSubscriptionTitle')}
        description={<p>{t('bots.deleteSubscriptionDescription', { url: removing?.url ?? '' })}</p>}
        confirmLabel={t('bots.deleteSubscription')}
        onConfirm={async () => {
          await deleteSubscription(bot.id, removing!.id);
          await reload();
        }}
      />
    </section>
  );
}

/** Where the bot receives button presses, menu choices and dialog submissions. */
function Interactions({ bot, workspace }: { bot: Bot; workspace: Workspace }) {
  const { t } = useTranslation();
  const id = useId();
  const queryClient = useQueryClient();
  const [url, setUrl] = useState(bot.interactions_url ?? '');
  const [secret, setSecret] = useState<string>();
  const [removing, setRemoving] = useState(false);
  const reload = () => queryClient.invalidateQueries({ queryKey: ['bots', workspace.id] });
  const save = useMutation({
    mutationFn: () =>
      apiFetch<{ secret: string }>(`/api/bots/${bot.id}/interactions`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: url.trim() }),
      }),
    onSuccess: async ({ secret }) => {
      setSecret(secret);
      await reload();
    },
  });
  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-2">
      <h3 id={`${id}-title`} className="flex items-center gap-2 text-sm font-semibold">
        <MousePointerClickIcon aria-hidden strokeWidth={1.75} className="size-4" />
        {t('bots.interactions')}
      </h3>
      <p className="text-xs text-muted-foreground">{t('bots.interactionsHint')}</p>
      {bot.socket_mode && <p className="text-sm">{t('bots.socket.interactions')}</p>}
      {secret && <Secret label={t('bots.signingSecret')} value={secret} />}
      <form
        className="grid gap-2 rounded-lg border p-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (url.trim()) save.mutate();
        }}
      >
        <Label htmlFor={`${id}-url`}>{t('bots.interactionsUrl')}</Label>
        <Input
          id={`${id}-url`}
          type="url"
          value={url}
          maxLength={2000}
          placeholder="https://"
          onChange={(e) => setUrl(e.target.value)}
        />
        {save.isError && <InlineError problem={problemOf(save.error)} />}
        <div className="flex gap-2">
          <Button type="submit" disabled={!url.trim() || save.isPending}>
            {bot.interactions_url ? t('bots.interactionsUpdate') : t('bots.interactionsSet')}
          </Button>
          {bot.interactions_url && (
            <Button
              type="button"
              variant="outline"
              className="text-destructive"
              onClick={() => setRemoving(true)}
            >
              {t('bots.interactionsRemove')}
            </Button>
          )}
        </div>
      </form>
      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        severity="s2"
        title={t('bots.interactionsRemoveTitle')}
        description={<p>{t('bots.interactionsRemoveDescription')}</p>}
        confirmLabel={t('bots.interactionsRemove')}
        onConfirm={async () => {
          await apiFetch<void>(`/api/bots/${bot.id}/interactions`, { method: 'DELETE' });
          setUrl('');
          await reload();
        }}
      />
    </section>
  );
}

/**
 * Socket mode (ADR 0061): the bot connects to Cenacle and takes its events,
 * commands and interactions there, so it needs no address Cenacle can reach.
 */
function SocketMode({ bot, workspace }: { bot: Bot; workspace: Workspace }) {
  const { t } = useTranslation();
  const id = useId();
  const queryClient = useQueryClient();
  const set = useMutation({
    mutationFn: (on: boolean) => updateBot(bot.id, { socket_mode: on }),
    // The open bot comes from this list: it shows the change once read again.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['bots', workspace.id] }),
    onError: () => toast.error(t('bots.changeFailed')),
  });
  const address = `${window.location.origin.replace(/^http/, 'ws')}/api/socket`;
  return (
    <div className="flex min-h-target items-start gap-2.5 rounded-lg border p-3 text-sm">
      <input
        id={`${id}-socket`}
        type="checkbox"
        className="mt-1 size-4"
        // Its label, beside it, is the larger target.
        data-target-exempt
        aria-describedby={`${id}-socket-hint`}
        checked={bot.socket_mode}
        disabled={set.isPending}
        onChange={(e) => set.mutate(e.target.checked)}
      />
      <div className="min-w-0">
        <label htmlFor={`${id}-socket`} className="font-medium">
          {t('bots.socket.title')}
        </label>
        <p id={`${id}-socket-hint`} className="text-xs text-muted-foreground">
          {t('bots.socket.hint')}
        </p>
        {bot.socket_mode && <p className="mt-1 font-mono text-xs break-all">{address}</p>}
      </div>
    </div>
  );
}

type ActionRow = { action_id: string; label: string; description: string };

/**
 * What an app adds around messages (ADR 0065): actions in every message's
 * menu, cards for links to its domains, and a page of its own.
 */
function AppFeatures({ bot }: { bot: Bot }) {
  const features = useQuery(botFeaturesQuery(bot.id));
  if (features.isPending) return <Skeleton className="h-40 w-full" />;
  if (features.isError) return <InlineError problem={problemOf(features.error)} />;
  return <AppFeaturesForm key={bot.id} bot={bot} initial={features.data} />;
}

function AppFeaturesForm({ bot, initial }: { bot: Bot; initial: BotFeatures }) {
  const { t } = useTranslation();
  const id = useId();
  const queryClient = useQueryClient();
  const [actions, setActions] = useState<ActionRow[]>(initial.message_actions);
  const [domains, setDomains] = useState(initial.link_domains.join('\n'));
  const [views, setViews] = useState(initial.views);
  const interactive = !!bot.interactions_url || bot.socket_mode;
  const save = useMutation({
    mutationFn: () =>
      setBotFeatures(bot.id, {
        message_actions: actions.map((a) => ({
          action_id: a.action_id.trim(),
          label: a.label.trim(),
          description: a.description.trim(),
        })),
        link_domains: domains
          .split(/[\s,]+/)
          .map((d) => d.trim())
          .filter(Boolean),
        views,
      }),
    onSuccess: (f) => {
      queryClient.setQueryData(botFeaturesQuery(bot.id).queryKey, f);
      void queryClient.invalidateQueries({ queryKey: ['apps'] });
      toast.success(t('bots.features.saved'));
    },
  });
  const set = (i: number, change: Partial<ActionRow>) =>
    setActions((rows) => rows.map((r, j) => (j === i ? { ...r, ...change } : r)));

  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-3">
      <h3 id={`${id}-title`} className="flex items-center gap-2 text-sm font-semibold">
        <BlocksIcon aria-hidden strokeWidth={1.75} className="size-4" />
        {t('bots.features.title')}
      </h3>
      <p className="text-xs text-muted-foreground">{t('bots.features.hint')}</p>
      {!interactive && <p className="text-sm">{t('bots.features.needsInteractions')}</p>}
      <form
        className="grid gap-4 rounded-lg border p-3"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <fieldset className="grid gap-2">
          <legend className="text-sm font-medium">{t('bots.features.actions')}</legend>
          <p className="text-xs text-muted-foreground">{t('bots.features.actionsHint')}</p>
          {actions.map((a, i) => (
            <div key={i} className="grid gap-2 rounded-md bg-muted/50 p-2 sm:grid-cols-[1fr_1fr]">
              <div className="grid gap-1">
                <Label htmlFor={`${id}-a${i}-label`}>{t('bots.features.actionLabel')}</Label>
                <Input
                  id={`${id}-a${i}-label`}
                  value={a.label}
                  maxLength={40}
                  required
                  onChange={(e) => set(i, { label: e.target.value })}
                />
              </div>
              <div className="grid gap-1">
                <Label htmlFor={`${id}-a${i}-id`}>{t('bots.features.actionId')}</Label>
                <Input
                  id={`${id}-a${i}-id`}
                  value={a.action_id}
                  maxLength={64}
                  required
                  pattern="[a-z0-9_\-]{1,64}"
                  className="font-mono"
                  onChange={(e) => set(i, { action_id: e.target.value })}
                />
              </div>
              <div className="grid gap-1 sm:col-span-2">
                <Label htmlFor={`${id}-a${i}-desc`}>{t('bots.features.actionDescription')}</Label>
                <div className="flex gap-2">
                  <Input
                    id={`${id}-a${i}-desc`}
                    value={a.description}
                    maxLength={200}
                    onChange={(e) => set(i, { description: e.target.value })}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    aria-label={t('bots.features.removeAction', { label: a.label || i + 1 })}
                    onClick={() => setActions((rows) => rows.filter((_, j) => j !== i))}
                  >
                    <Trash2Icon strokeWidth={1.75} />
                  </Button>
                </div>
              </div>
            </div>
          ))}
          {actions.length < 5 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="justify-self-start"
              onClick={() =>
                setActions((rows) => [...rows, { action_id: '', label: '', description: '' }])
              }
            >
              <PlusIcon strokeWidth={1.75} />
              {t('bots.features.addAction')}
            </Button>
          )}
        </fieldset>
        <div className="grid gap-1">
          <Label htmlFor={`${id}-domains`}>{t('bots.features.domains')}</Label>
          <textarea
            id={`${id}-domains`}
            rows={3}
            value={domains}
            aria-describedby={`${id}-domains-hint`}
            placeholder="jira.example.com"
            onChange={(e) => setDomains(e.target.value)}
            className="w-full resize-y rounded-lg border border-input bg-background px-2.5 py-1.5 font-mono text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
          />
          <p id={`${id}-domains-hint`} className="text-xs text-muted-foreground">
            {t('bots.features.domainsHint')}
          </p>
        </div>
        <div className="flex min-h-target items-start gap-2.5 text-sm">
          <input
            id={`${id}-views`}
            type="checkbox"
            className="mt-1 size-4"
            data-target-exempt
            aria-describedby={`${id}-views-hint`}
            checked={views}
            onChange={(e) => setViews(e.target.checked)}
          />
          <div className="min-w-0">
            <label htmlFor={`${id}-views`} className="font-medium">
              {t('bots.features.views')}
            </label>
            <p id={`${id}-views-hint`} className="text-xs text-muted-foreground">
              {t('bots.features.viewsHint')}
            </p>
          </div>
        </div>
        {save.isError && <InlineError problem={problemOf(save.error)} />}
        <Button type="submit" className="justify-self-start" disabled={save.isPending}>
          {t('bots.features.save')}
        </Button>
      </form>
    </section>
  );
}

const SECTIONS = ['tokens', 'webhooks', 'commands', 'events', 'interactions', 'features'] as const;
type Section = (typeof SECTIONS)[number];

function BotDetails({
  bot,
  workspace,
  onBack,
}: {
  bot: Bot;
  workspace: Workspace;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [confirmDisable, setConfirmDisable] = useState(false);
  const [section, setSection] = useState<Section>('tokens');
  const setDisabled = async (disabled: boolean) => {
    await updateBot(bot.id, { disabled });
    await queryClient.invalidateQueries({ queryKey: ['bots', workspace.id] });
  };
  const enable = useMutation({
    mutationFn: () => setDisabled(false),
    onError: () => toast.error(t('bots.changeFailed')),
  });
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="icon-sm" aria-label={t('bots.back')} onClick={onBack}>
          <ArrowLeftIcon strokeWidth={1.75} />
        </Button>
        <h3 className="flex-1 truncate font-semibold">{bot.name}</h3>
        {bot.disabled ? (
          <Button
            size="sm"
            variant="outline"
            disabled={enable.isPending}
            onClick={() => enable.mutate()}
          >
            {t('glossary.enable')}
          </Button>
        ) : (
          <Button size="sm" variant="outline" onClick={() => setConfirmDisable(true)}>
            {t('glossary.disable')}
          </Button>
        )}
      </div>
      {bot.disabled && <p className="text-sm text-muted-foreground">{t('bots.disabledNotice')}</p>}
      <p className="text-sm text-muted-foreground">{t('bots.addToChannels')}</p>
      <SocketMode bot={bot} workspace={workspace} />
      <div
        role="group"
        aria-label={t('bots.sections')}
        className="flex flex-wrap gap-1 rounded-lg bg-muted p-1"
      >
        {SECTIONS.map((sec) => (
          <Button
            key={sec}
            size="sm"
            variant={section === sec ? 'outline' : 'ghost'}
            aria-pressed={section === sec}
            className="flex-1"
            onClick={() => setSection(sec)}
          >
            {t(sec === 'features' ? 'bots.features.title' : `bots.${sec}`)}
          </Button>
        ))}
      </div>
      {section === 'tokens' && <Tokens bot={bot} />}
      {section === 'webhooks' && <Webhooks bot={bot} workspace={workspace} />}
      {section === 'commands' && <Commands bot={bot} />}
      {section === 'events' && <Events bot={bot} />}
      {section === 'interactions' && <Interactions bot={bot} workspace={workspace} />}
      {section === 'features' && <AppFeatures bot={bot} />}
      <ConfirmDialog
        open={confirmDisable}
        onOpenChange={setConfirmDisable}
        severity="s2"
        title={t('bots.disableTitle', { bot: bot.name })}
        description={<p>{t('bots.disableDescription')}</p>}
        confirmLabel={t('bots.disable')}
        onConfirm={async () => {
          await setDisabled(true);
          toast(t('bots.disabled', { bot: bot.name }));
        }}
      />
    </div>
  );
}

/** Bots of a workspace with their tokens and webhooks (owners and admins). */
export function IntegrationsDialog({
  workspace,
  open,
  onOpenChange,
}: {
  workspace: Workspace;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const bots = useQuery(botsQuery(workspace.id));
  // AI agents need a model on the server.
  const ai = !!useSession().permissions.ai;
  const [selected, setSelected] = useState<string>();
  const [creating, setCreating] = useState(false);
  const bot = bots.data?.find((b) => b.id === selected);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t('bots.title')}</DialogTitle>
          <DialogDescription>
            {t('bots.titleDescription', { workspace: workspace.name })}
          </DialogDescription>
        </DialogHeader>
        {bot ? (
          <BotDetails bot={bot} workspace={workspace} onBack={() => setSelected(undefined)} />
        ) : (
          <div className="flex flex-col gap-3">
            {bots.isPending ? (
              <Skeleton className="h-10" />
            ) : (
              <ul className="flex flex-col divide-y rounded-lg border">
                {(bots.data ?? []).length === 0 && (
                  <li className="px-3 py-2 text-sm text-muted-foreground">{t('bots.none')}</li>
                )}
                {(bots.data ?? []).map((b) => (
                  <li key={b.id}>
                    <button
                      type="button"
                      onClick={() => setSelected(b.id)}
                      className="flex min-h-target w-full items-center gap-2 px-3 py-2 text-start text-sm outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
                    >
                      <BotIcon
                        aria-hidden
                        strokeWidth={1.75}
                        className="size-4 text-muted-foreground"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{b.name}</span>
                        {b.description && (
                          <span className="block truncate text-xs text-muted-foreground">
                            {b.description}
                          </span>
                        )}
                      </span>
                      <BotBadge />
                      {b.disabled && (
                        <span className="text-xs text-muted-foreground">
                          {t('bots.disabledLabel')}
                        </span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {creating ? (
              <CreateBotForm
                workspace={workspace}
                onDone={(b) => {
                  setCreating(false);
                  setSelected(b.id);
                }}
              />
            ) : (
              <Button variant="outline" className="self-start" onClick={() => setCreating(true)}>
                <PlusIcon aria-hidden strokeWidth={1.75} />
                {t('bots.new')}
              </Button>
            )}
            {ai && <AgentsSection workspace={workspace} />}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
