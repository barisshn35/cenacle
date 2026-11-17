// SPDX-License-Identifier: AGPL-3.0-only
// Personal access tokens (ADR 0061): a person's own API tokens.
import { queryOptions } from '@tanstack/react-query';
import { apiFetch, type components } from '@cenacle/core/api';

export type PersonalToken = components['schemas']['PersonalToken'];
export type TokenScope = components['schemas']['TokenScope'];
export type TokenDays = 7 | 30 | 90 | 365;

export const personalTokensQuery = queryOptions({
  queryKey: ['personal-tokens'],
  queryFn: () => apiFetch<{ allowed: boolean; tokens: PersonalToken[] }>('/api/me/tokens'),
});

export const createPersonalToken = (name: string, scopes: TokenScope[], days: TokenDays) =>
  apiFetch<PersonalToken & { token: string }>('/api/me/tokens', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, scopes, days }),
  });

export const revokePersonalToken = (id: string) =>
  apiFetch<void>(`/api/me/tokens/${id}`, { method: 'DELETE' });
