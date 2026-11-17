// SPDX-License-Identifier: AGPL-3.0-only
import { useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ApiError } from '@cenacle/core/api';
import { Button } from '@cenacle/ui/components/button';
import { ConfirmDialog } from '@cenacle/ui/components/confirm-dialog';
import { InlineError } from '@cenacle/ui/components/error-state';
import { Input } from '@cenacle/ui/components/input';
import { Label } from '@cenacle/ui/components/label';
import { Skeleton } from '@cenacle/ui/components/skeleton';
import { dateLocale } from '../../i18n/time-format';
import { copy, selectClass } from '../assistants/token-form';
import {
  createPersonalToken,
  personalTokensQuery,
  revokePersonalToken,
  type PersonalToken,
  type TokenDays,
} from './tokens';

const DAYS: TokenDays[] = [7, 30, 90, 365];

/** Settings → API tokens (ADR 0061): the person's own tokens for scripts and tools. */
export function TokensPanel() {
  const { t, i18n } = useTranslation();
  const id = useId();
  const queryClient = useQueryClient();
  const data = useQuery(personalTokensQuery);
  const [name, setName] = useState('');
  const [write, setWrite] = useState(false);
  const [days, setDays] = useState<TokenDays>(30);
  const [made, setMade] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<PersonalToken | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: personalTokensQuery.queryKey });
  const make = useMutation({
    mutationFn: () => createPersonalToken(name.trim(), write ? ['read', 'write'] : ['read'], days),
    onSuccess: (r) => {
      setMade(r.token);
      setName('');
      setWrite(false);
      void refresh();
    },
  });
  if (!data.data) return <Skeleton className="mt-4 h-40" />;
  const { tokens } = data.data;
  const when = new Intl.DateTimeFormat(dateLocale(i18n.language), { dateStyle: 'medium' });
  const example = made
    ? `curl -H "Authorization: Bearer ${made}" ${window.location.origin}/api/channels`
    : '';

  return (
    <div className="flex flex-col gap-6 pt-4">
      <section className="flex flex-col gap-2" aria-labelledby={`${id}-what`}>
        <h3 id={`${id}-what`} className="text-sm font-semibold">
          {t('tokens.what')}
        </h3>
        <p className="text-sm text-muted-foreground">{t('tokens.whatHint')}</p>
        <p className="text-sm text-muted-foreground">{t('tokens.never')}</p>
      </section>

      {made ? (
        <section
          className="flex flex-col gap-2 rounded-[10px] border border-accent-brand/50 p-3"
          aria-labelledby={`${id}-made`}
        >
          <h3 id={`${id}-made`} className="text-sm font-semibold">
            {t('tokens.made')}
          </h3>
          <p className="text-sm text-muted-foreground">{t('tokens.once')}</p>
          <Label htmlFor={`${id}-token`}>{t('tokens.token')}</Label>
          <div className="flex gap-2">
            <Input id={`${id}-token`} readOnly value={made} onFocus={(e) => e.target.select()} />
            <Button onClick={() => copy(made, t('tokens.copied'), `${id}-token`)}>
              {t('tokens.copy')}
            </Button>
          </div>
          <p className="text-sm text-muted-foreground">{t('tokens.example')}</p>
          <pre className="overflow-x-auto rounded-lg bg-muted p-2 font-mono text-xs">{example}</pre>
          <Button variant="outline" className="self-start" onClick={() => setMade(null)}>
            {t('tokens.done')}
          </Button>
        </section>
      ) : (
        <form
          className="flex flex-col gap-3"
          aria-labelledby={`${id}-new`}
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) make.mutate();
          }}
        >
          <h3 id={`${id}-new`} className="text-sm font-semibold">
            {t('tokens.new')}
          </h3>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-name`}>{t('tokens.name')}</Label>
            <Input
              id={`${id}-name`}
              value={name}
              maxLength={80}
              placeholder={t('tokens.namePlaceholder')}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <fieldset className="grid gap-1">
            <legend className="mb-1 text-sm font-medium">{t('tokens.may')}</legend>
            <label data-target className="flex min-h-target items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked
                disabled
                className="size-4 accent-primary"
                data-target-exempt
              />
              {t('tokens.scopes.read')}
            </label>
            <label data-target className="flex min-h-target items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={write}
                onChange={(e) => setWrite(e.target.checked)}
                className="size-4 accent-primary"
                data-target-exempt
              />
              {t('tokens.scopes.write')}
            </label>
          </fieldset>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-days`}>{t('tokens.lasts')}</Label>
            <select
              id={`${id}-days`}
              className={selectClass}
              value={days}
              onChange={(e) => setDays(Number(e.target.value) as TokenDays)}
            >
              {DAYS.map((d) => (
                <option key={d} value={d}>
                  {t('tokens.days', { count: d })}
                </option>
              ))}
            </select>
          </div>
          {make.isError && (
            <InlineError
              problem={make.error instanceof ApiError ? make.error.problem : { status: 500 }}
            />
          )}
          <Button
            type="submit"
            className="self-start"
            disabled={!name.trim() || make.isPending}
            aria-busy={make.isPending || undefined}
          >
            {t('tokens.make')}
          </Button>
        </form>
      )}

      <section className="flex flex-col gap-2" aria-labelledby={`${id}-list`}>
        <h3 id={`${id}-list`} className="text-sm font-semibold">
          {t('tokens.yours')}
        </h3>
        {tokens.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('tokens.none')}</p>
        ) : (
          <ul className="divide-y rounded-[10px] border">
            {tokens.map((tok) => (
              <li key={tok.id} className="flex flex-wrap items-center gap-3 px-3 py-2 text-sm">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{tok.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {tok.scopes.includes('write') ? t('tokens.readWrite') : t('tokens.readOnly')}
                    {' · '}
                    {t('tokens.until', { date: when.format(new Date(tok.expires_at)) })}
                    {' · '}
                    {tok.last_used_at
                      ? t('tokens.used', { date: when.format(new Date(tok.last_used_at)) })
                      : t('tokens.notUsed')}
                  </p>
                </div>
                <Button size="sm" variant="outline" onClick={() => setRevoking(tok)}>
                  {t('tokens.revoke')}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => !open && setRevoking(null)}
        severity="s2"
        title={t('tokens.revokeTitle', { name: revoking?.name ?? '' })}
        description={t('tokens.revokeHint')}
        confirmLabel={t('tokens.revoke')}
        onConfirm={async () => {
          if (revoking) await revokePersonalToken(revoking.id);
          setRevoking(null);
          await refresh();
        }}
      />
    </div>
  );
}
