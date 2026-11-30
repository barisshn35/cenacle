// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test, type Page } from '@playwright/test';
import {
  DEFAULT_WS,
  expectNoAxeViolations,
  expectTargetSizes,
  GENERAL,
  mockApi,
  mockMessage,
  SESSION,
} from './helpers';

// AI in canvases, files and workflows (ADR 0067).
const TAB = {
  id: '01a16000-0000-7000-8000-0000000004c1',
  channel_id: GENERAL.id,
  kind: 'canvas',
  title: 'Launch plan',
  canvas_id: '01a16000-0000-7000-8000-0000000004c2',
  position: 0,
  can_delete: true,
};

async function mockCanvas(page: Page, body: string) {
  await page.route(`**/api/channels/${GENERAL.id}/tabs`, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ json: { tabs: [TAB] } })
      : route.fallback(),
  );
  const canvas = {
    id: TAB.canvas_id,
    channel_id: GENERAL.id,
    title: TAB.title,
    body,
    version: 3,
    updated_at: '2026-11-30T10:00:00Z',
    can_edit: true,
  };
  let saved: unknown;
  await page.route(`**/api/canvases/${TAB.canvas_id}`, (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: canvas });
    saved = route.request().postDataJSON();
    return route.fulfill({ json: { ...canvas, ...(saved as object), version: 4 } });
  });
  await page.route(`**/api/canvases/${TAB.canvas_id}/editing`, (route) =>
    route.fulfill(
      route.request().method() === 'POST'
        ? {
            json: {
              ...canvas,
              editing_by: { id: SESSION.user.id, display_name: SESSION.user.display_name },
            },
          }
        : { status: 204 },
    ),
  );
  const asked: Record<string, unknown>[] = [];
  await page.route(`**/api/canvases/${TAB.canvas_id}/ai`, (route) => {
    const req = route.request().postDataJSON() as Record<string, unknown>;
    asked.push(req);
    const text =
      req.action === 'summarize'
        ? '- Launch on **Monday**'
        : req.action === 'ask'
          ? 'On Monday.'
          : '## Risks\n\n- The store review is slow';
    return route.fulfill({ json: { text, sources: [] } });
  });
  return { asked, saved: () => saved };
}

test('a canvas is summarized and asked about; AI writes text its editor inserts', async ({
  page,
}, testInfo) => {
  await mockApi(page, { messages: [], ai: true, aiConsent: 'accepted' });
  const canvas = await mockCanvas(page, '# Plan\n\nWe launch on Monday.');
  await page.goto(`/c/${GENERAL.id}?tab=${TAB.id}`);
  const article = page.getByTestId('canvas');
  await article.getByRole('button', { name: 'Ask AI about Launch plan' }).click();
  const dialog = page.getByRole('dialog', { name: 'AI: Launch plan' });
  await dialog.getByRole('button', { name: 'Summarize' }).click();
  await expect(dialog.getByTestId('ai-answer')).toContainText('Launch on Monday');
  await dialog.getByLabel('Ask a question about it').fill('When do we launch?');
  await dialog.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(dialog.getByTestId('ai-answer')).toContainText('On Monday.');
  await expectTargetSizes(page, testInfo, '[role="dialog"]');
  await page.mouse.move(0, 0);
  await expectNoAxeViolations(page, '[role="dialog"]');
  expect(canvas.asked.slice(0, 2)).toEqual([
    { action: 'summarize', language: 'en' },
    { action: 'ask', question: 'When do we launch?', language: 'en' },
  ]);
  await page.keyboard.press('Escape');

  await article.getByRole('button', { name: 'Edit' }).click();
  const text = article.getByLabel('Canvas text');
  await text.fill('# Plan\n\nWe launch on Monday.');
  await article.getByRole('button', { name: 'Write with AI' }).click();
  const write = page.getByRole('dialog', { name: 'Write with AI' });
  await write.getByLabel('What should the AI write?').fill('A risks section');
  await write.getByRole('button', { name: 'Write', exact: true }).click();
  await expect(write.getByTestId('ai-answer')).toContainText('The store review is slow');
  await page.mouse.move(0, 0);
  await expectNoAxeViolations(page, '[role="dialog"]');
  expect(canvas.asked[2]).toEqual({
    action: 'write',
    question: 'A risks section',
    text: '# Plan\n\nWe launch on Monday.',
    language: 'en',
  });
  await write.getByRole('button', { name: 'Insert at the cursor' }).click();
  await expect(text).toHaveValue(
    '# Plan\n\nWe launch on Monday.\n\n## Risks\n\n- The store review is slow',
  );
  await article.getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => canvas.saved()).toMatchObject({ body: /## Risks/ });
});

test('without AI, a canvas has no AI buttons', async ({ page }) => {
  await mockApi(page, { messages: [] });
  await mockCanvas(page, 'Some text');
  await page.goto(`/c/${GENERAL.id}?tab=${TAB.id}`);
  const article = page.getByTestId('canvas');
  await expect(article.getByText('Some text')).toBeVisible();
  await expect(article.getByRole('button', { name: /AI/ })).toHaveCount(0);
  await article.getByRole('button', { name: 'Edit' }).click();
  await expect(article.getByRole('button', { name: 'Save' })).toBeVisible();
  await expect(article.getByRole('button', { name: /AI/ })).toHaveCount(0);
});

const file = (n: number, name: string, content_type: string) => ({
  id: `01a15e50-f11e-7000-8000-00000000040${n}`,
  name,
  content_type,
  size: 48_000,
  width: null,
  height: null,
  has_thumbnail: false,
});

test('a document in a message is summarized; files without text have no AI button', async ({
  page,
}) => {
  const doc = file(
    1,
    'minutes.docx',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  );
  const zip = file(2, 'photos.zip', 'application/zip');
  await mockApi(page, {
    ai: true,
    aiConsent: 'accepted',
    messages: [{ ...mockMessage(1, 'The minutes'), files: [doc, zip] }],
  });
  let asked: unknown;
  await page.route(`**/api/files/${doc.id}/ai`, (route) => {
    asked = route.request().postDataJSON();
    return route.fulfill({ json: { text: '- Budget agreed', sources: [], partial: true } });
  });
  await page.goto(`/c/${GENERAL.id}`);
  const files = page.getByTestId('file');
  await expect(files).toHaveCount(2);
  await expect(files.nth(1).getByRole('button', { name: /Ask AI/ })).toHaveCount(0);
  await files.nth(0).getByRole('button', { name: 'Ask AI about minutes.docx' }).click();
  const dialog = page.getByRole('dialog', { name: 'AI: minutes.docx' });
  await dialog.getByRole('button', { name: 'Summarize' }).click();
  await expect(dialog.getByTestId('ai-answer')).toContainText('Budget agreed');
  await expect(dialog.getByRole('note')).toHaveText('This is long: the AI read only part of it.');
  expect(asked).toEqual({ action: 'summarize', language: 'en' });
});

test('the AI notice comes before a file is sent to the model', async ({ page }) => {
  const doc = file(3, 'notes.txt', 'text/plain');
  await mockApi(page, {
    ai: true,
    messages: [{ ...mockMessage(1, 'Notes'), files: [doc] }],
  });
  let asked = 0;
  await page.route(`**/api/files/${doc.id}/ai`, (route) => {
    asked++;
    return route.fulfill({ json: { text: '- Notes', sources: [] } });
  });
  await page.goto(`/c/${GENERAL.id}`);
  await page.getByRole('button', { name: 'Ask AI about notes.txt' }).click();
  await page
    .getByRole('dialog', { name: 'AI: notes.txt' })
    .getByRole('button', { name: 'Summarize' })
    .click();
  const notice = page.getByRole('dialog', { name: 'Before you use AI' });
  await expect(notice).toContainText('canvases and files you can read');
  expect(asked).toBe(0);
  await notice.getByRole('button', { name: 'Accept and continue' }).click();
  await expect(page.getByTestId('ai-answer')).toContainText('Notes');
  expect(asked).toBe(1);
});

test('admins add an AI step whose answer later steps use', async ({ page }) => {
  await mockApi(page, { messages: [], admin: true, ai: true, aiConsent: 'accepted' });
  let created: unknown;
  await page.route(`**/api/workspaces/${DEFAULT_WS}/workflows`, (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { workflows: [] } });
    created = route.request().postDataJSON();
    return route.fulfill({
      status: 201,
      json: {
        id: '01a15e50-f0f0-7000-8000-0000000004ee',
        updated_at: '2026-11-30T10:00:00Z',
        ...(created as object),
      },
    });
  });
  await page.goto('/workflows');
  await page.getByRole('button', { name: 'New workflow' }).click();
  const editor = page.getByRole('dialog', { name: 'New workflow' });
  await editor.getByLabel('Name', { exact: true }).fill('Daily brief');
  await editor.getByLabel('Message').fill('Brief: {{ai.step_2}}');
  await editor.getByLabel('Step to add').selectOption({ label: 'Ask AI' });
  await editor.getByRole('button', { name: 'Add step' }).click();
  await editor
    .getByLabel('What the AI should do')
    .fill('Write a short greeting for {{trigger.user_name}}');
  await expect(editor).toContainText('Later steps use the answer as {{ai.step_2}}');
  await page.mouse.move(0, 0);
  await expectNoAxeViolations(page, '[role="dialog"]');
  await editor.getByRole('button', { name: 'Save' }).click();
  await expect
    .poll(() => created)
    .toMatchObject({
      steps: [
        { kind: 'message', text: 'Brief: {{ai.step_2}}' },
        { id: 'step_2', kind: 'ai', text: 'Write a short greeting for {{trigger.user_name}}' },
      ],
    });
});
