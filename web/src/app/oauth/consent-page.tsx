// SPDX-License-Identifier: AGPL-3.0-only
import { useMutation, useQuery } from '@tanstack/react-query';
import { useSearch } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { ApiError } from '@cenacle/core/api';
import { Button } from '@cenacle/ui/components/button';
import { ErrorState, InlineError } from '@cenacle/ui/components/error-state';
import { Logo } from '@cenacle/ui/brand';
import { useSession } from '../auth/session';
import { answerOAuthRequest, oauthRequestQuery } from './oauth';

const KNOWN_ERRORS = ['unknown_app', 'bad_redirect', 'unavailable'];

/**
 * /oauth/consent (ADR 0061): a person allows an app to act for them, or
 * refuses. The app, what it asks for and where the browser goes back to are
 * shown before anything is given.
 */
export function ConsentPage() {
  const { t } = useTranslation();
  const session = useSession();
  const search = useSearch({ from: '/app/oauth/consent' });
  const request = useQuery({
    ...oauthRequestQuery(search.request ?? ''),
    enabled: Boolean(search.request) && !search.error,
  });
  const answer = useMutation({
    mutationFn: (approve: boolean) => answerOAuthRequest(search.request ?? '', approve),
    // The app's own address: a full navigation, never back into this app.
    onSuccess: (r) => window.location.assign(r.redirect_to),
  });

  let body: React.ReactNode;
  if (search.error || !search.request) {
    const code = KNOWN_ERRORS.includes(search.error ?? '') ? search.error : 'unknown_app';
    body = (
      <ErrorState
        title={t(`oauth.errors.${code}.title`)}
        reason={t(`oauth.errors.${code}.reason`)}
        action={t('oauth.errors.action')}
        code={`oauth_${code}`}
      />
    );
  } else if (request.isPending) {
    body = null;
  } else if (request.isError) {
    body = (
      <ErrorState
        title={t('oauth.expired.title')}
        reason={t('oauth.expired.reason')}
        action={t('oauth.errors.action')}
        problem={request.error instanceof ApiError ? request.error.problem : { status: 404 }}
      />
    );
  } else {
    const { app, scopes, redirect_origin: back } = request.data;
    body = (
      <>
        <div className="flex flex-col gap-2">
          <h1 className="font-display text-3xl font-medium text-balance">
            {t('oauth.title', { app: app.name })}
          </h1>
          <p className="text-muted-foreground">
            {t('oauth.as', { name: session.user.display_name })}
          </p>
          {app.description && <p className="text-sm">{app.description}</p>}
          {app.homepage_url && (
            <a
              href={app.homepage_url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-target items-center self-start text-sm underline underline-offset-4"
            >
              {app.homepage_url}
              <span className="sr-only">{t('settings.newTab')}</span>
            </a>
          )}
        </div>
        <section aria-labelledby="oauth-may" className="flex flex-col gap-2">
          <h2 id="oauth-may" className="text-sm font-semibold">
            {t('oauth.may')}
          </h2>
          <ul className="flex list-disc flex-col gap-1 ps-5 text-sm">
            <li>{t('tokens.scopes.read')}</li>
            {scopes.includes('write') && <li>{t('tokens.scopes.write')}</li>}
          </ul>
          <p className="text-xs text-muted-foreground">{t('tokens.never')}</p>
          <p className="text-xs text-muted-foreground">{t('oauth.back', { origin: back })}</p>
          <p className="text-xs text-muted-foreground">{t('oauth.revoke')}</p>
        </section>
        {answer.isError && (
          <InlineError
            problem={answer.error instanceof ApiError ? answer.error.problem : { status: 500 }}
          />
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            onClick={() => answer.mutate(true)}
            disabled={answer.isPending || answer.isSuccess}
            aria-busy={answer.isPending || undefined}
          >
            {t('oauth.allow')}
          </Button>
          <Button
            variant="outline"
            onClick={() => answer.mutate(false)}
            disabled={answer.isPending || answer.isSuccess}
          >
            {t('oauth.refuse')}
          </Button>
        </div>
      </>
    );
  }

  return (
    <main className="flex min-h-svh items-center justify-center px-4 py-10">
      <div className="flex w-full max-w-md flex-col gap-6">
        <Logo variant="lockup" size={28} />
        {body}
      </div>
    </main>
  );
}
