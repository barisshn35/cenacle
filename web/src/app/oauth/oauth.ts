// SPDX-License-Identifier: AGPL-3.0-only
// OAuth apps (ADR 0061): answering an app's request, and the apps a person allowed.
import { queryOptions } from '@tanstack/react-query';
import { apiFetch, type components } from '@cenacle/core/api';

export type OAuthConsent = components['schemas']['OAuthConsent'];
export type AuthorizedApp = components['schemas']['AuthorizedApp'];
export type OAuthApp = components['schemas']['OAuthApp'];
export type OAuthAppInput = components['schemas']['OAuthAppInput'];

const json = (body: unknown, method = 'POST'): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

export const oauthRequestQuery = (id: string) =>
  queryOptions({
    queryKey: ['oauth-request', id],
    queryFn: () => apiFetch<OAuthConsent>(`/api/oauth/requests/${id}`),
    retry: false,
    staleTime: Infinity,
  });

export const answerOAuthRequest = (id: string, approve: boolean) =>
  apiFetch<{ redirect_to: string }>(`/api/oauth/requests/${id}`, json({ approve }));

export const authorizedAppsQuery = queryOptions({
  queryKey: ['authorized-apps'],
  queryFn: () => apiFetch<{ apps: AuthorizedApp[] }>('/api/me/apps').then((r) => r.apps),
});

export const disconnectApp = (id: string) =>
  apiFetch<void>(`/api/me/apps/${id}`, { method: 'DELETE' });

export const oauthAppsQuery = queryOptions({
  queryKey: ['admin', 'oauth-apps'],
  queryFn: () => apiFetch<{ apps: OAuthApp[] }>('/api/admin/oauth-apps').then((r) => r.apps),
});

export const createOAuthApp = (input: OAuthAppInput) =>
  apiFetch<OAuthApp & { client_secret?: string }>('/api/admin/oauth-apps', json(input));

export const updateOAuthApp = (id: string, input: OAuthAppInput) =>
  apiFetch<OAuthApp>(`/api/admin/oauth-apps/${id}`, json(input, 'PUT'));

export const deleteOAuthApp = (id: string) =>
  apiFetch<void>(`/api/admin/oauth-apps/${id}`, { method: 'DELETE' });

export const rotateOAuthAppSecret = (id: string) =>
  apiFetch<{ client_secret: string }>(`/api/admin/oauth-apps/${id}/secret`, { method: 'POST' });

export interface ConsentSearch {
  /** The request Cenacle kept for the app. */
  request?: string;
  /** Why the app's request could not be shown (unknown_app, bad_redirect, unavailable). */
  error?: string;
}

export function validateConsentSearch(search: Record<string, unknown>): ConsentSearch {
  const text = (v: unknown) => (typeof v === 'string' && v.length <= 64 ? v : undefined);
  return { request: text(search.request), error: text(search.error) };
}
