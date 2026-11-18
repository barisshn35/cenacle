// SPDX-License-Identifier: AGPL-3.0-only
// Getting started (G49): the steps of a person's first days, and an administrator's.
import { queryOptions } from '@tanstack/react-query';
import { apiFetch, type components } from '@cenacle/core/api';

export type GettingStarted = components['schemas']['GettingStarted'];
export type GettingStartedStep = components['schemas']['GettingStartedStep'];

export const gettingStartedQuery = queryOptions({
  queryKey: ['getting-started'],
  queryFn: () => apiFetch<GettingStarted>('/api/me/getting-started'),
  staleTime: 60_000,
});

export const setGettingStarted = (input: components['schemas']['GettingStartedInput']) =>
  apiFetch<GettingStarted>('/api/me/getting-started', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
