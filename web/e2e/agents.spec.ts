// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from '@playwright/test';
import { expectNoAxeViolations, GENERAL, mockApi, mockMessage } from './helpers';

// AI agents in channels (ADR 0066).
const AGENT = {
  bot_id: '01a15e50-a6e7-7000-8000-000000000001',
  user_id: '01a15e50-a6e7-7000-8000-000000000002',
  name: 'Release desk',
  description: 'Answers about releases',
  instructions: 'Answer from the release threads.',
  model: 'tiny',
  tools: ['read_thread', 'search_messages'],
  disabled: false,
  created_at: '2026-11-30T09:00:00Z',
};

test('an admin makes an AI agent and sees its turns without their text', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'the workspace menu is in the drawer on phones');
  await mockApi(page, { admin: true, ai: true });
  await page.route(/\/api\/workspaces\/[0-9a-f-]{36}\/bots$/, (route) =>
    route.fulfill({ json: { bots: [] } }),
  );
  const agents: (typeof AGENT)[] = [];
  let created: unknown;
  await page.route(/\/api\/workspaces\/[0-9a-f-]{36}\/agents$/, (route) => {
    if (route.request().method() === 'POST') {
      created = route.request().postDataJSON();
      agents.push(AGENT);
      return route.fulfill({ status: 201, json: AGENT });
    }
    return route.fulfill({ json: { agents, models: ['tiny', 'tools-model'] } });
  });
  await page.route(/\/api\/agents\/[0-9a-f-]{36}\/runs$/, (route) =>
    route.fulfill({
      json: {
        runs: [
          {
            id: '01a15e50-a6e7-7000-8000-000000000010',
            user_name: 'Ayşe Yılmaz',
            channel_name: 'General',
            status: 'answered',
            tools_used: ['search_messages'],
            input_chars: 1200,
            output_chars: 140,
            reason: '',
            created_at: '2026-11-30T09:30:00Z',
            finished_at: '2026-11-30T09:30:04Z',
          },
        ],
      },
    }),
  );
  await page.goto('/');
  await page.getByRole('button', { name: /Workspace menu/ }).click();
  await page.getByRole('menuitem', { name: 'Integrations' }).click();
  const dialog = page.getByRole('dialog', { name: 'Integrations' });
  await expect(dialog.getByText('No agents yet.')).toBeVisible();
  await dialog.getByRole('button', { name: 'New agent' }).click();
  await dialog.getByLabel('Name').fill('Release desk');
  await dialog.getByLabel('Instructions').fill('Answer from the release threads.');
  await dialog.getByLabel('Model').selectOption('tools-model');
  await dialog.getByLabel('Search messages').uncheck();
  await expectNoAxeViolations(page, '[role="dialog"]');
  await dialog.getByRole('button', { name: 'Create agent' }).click();
  await expect(dialog.getByRole('button', { name: /Release desk/ })).toBeVisible();
  expect(created).toEqual({
    name: 'Release desk',
    description: '',
    instructions: 'Answer from the release threads.',
    model: 'tools-model',
    tools: ['read_thread'],
  });
  await dialog.getByRole('button', { name: /Release desk/ }).click();
  await expect(dialog.getByTestId('agent-runs')).toContainText('Answered · Ayşe Yılmaz in General');
  await expect(dialog.getByTestId('agent-runs')).toContainText('search_messages');
});

test('an agent’s answer is marked as written by AI; a failure tells the asker', async ({
  page,
}) => {
  const api = await mockApi(page, {
    ai: true,
    messages: [
      {
        ...mockMessage(1, 'The release is on Friday.'),
        author: { id: AGENT.user_id, display_name: 'Release desk', is_bot: true },
        attachments: [{ ai_answer: { model: 'tiny' } }],
      } as ReturnType<typeof mockMessage>,
    ],
  });
  await page.goto(`/c/${GENERAL.id}`);
  const answer = page.getByTestId('message').filter({ hasText: 'The release is on Friday.' });
  await expect(answer.getByTestId('ai-answer')).toHaveText('Written by AI (tiny)');
  await expect(answer.getByTestId('attachment')).toHaveCount(0);
  api.emit('agent.failed', {
    to: [],
    channel_id: GENERAL.id,
    message_id: mockMessage(1, '').id,
    agent: 'Release desk',
    reason: 'The AI model did not answer.',
  });
  await expect(page.getByText("Release desk couldn't answer")).toBeVisible();
  await expect(page.getByText('The AI model did not answer.')).toBeVisible();
});
