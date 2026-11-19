// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test, type Page } from '@playwright/test';
import {
  DEFAULT_WS,
  GENERAL,
  expectNoAxeViolations,
  expectTargetSizes,
  mockApi,
  mockMessage,
} from './helpers';

const composer = (page: Page) => page.getByLabel('Message General');
const root = mockMessage(1, 'Plans for Friday?');
const serverDraft = (body: string, rootId: string | null = null, minutesAgo = 5) => ({
  channel_id: GENERAL.id,
  root_id: rootId,
  workspace_id: DEFAULT_WS,
  body,
  updated_at: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
});

/** The server holds these drafts (another device left them). */
async function serverHas(page: Page, drafts: ReturnType<typeof serverDraft>[]) {
  const held = [...drafts];
  await page.route(/\/api\/me\/drafts(\/|$)/, (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname === '/api/me/drafts') {
      return route.fulfill({ json: { enabled: true, drafts: held } });
    }
    const rootId = url.searchParams.get('root_id');
    const at = held.findIndex((d) => d.root_id === rootId);
    if (at >= 0) held.splice(at, 1);
    if (req.method() === 'DELETE') return route.fulfill({ status: 204 });
    const d = serverDraft((req.postDataJSON() as { body: string }).body, rootId, 0);
    held.unshift(d);
    return route.fulfill({ json: d });
  });
}

test('a draft from another device opens in the message box, and goes when sent', async ({
  page,
}) => {
  await mockApi(page, { messages: [root] });
  await serverHas(page, [serverDraft('written on my phone')]);
  await page.goto('/');
  await expect(composer(page)).toHaveValue('written on my phone');

  // Typing reaches the server a moment after it stops; sending takes it away.
  const put = page.waitForRequest(
    (r) => r.url().includes(`/api/me/drafts/${GENERAL.id}`) && r.method() === 'PUT',
  );
  await composer(page).fill('written on my phone, and here');
  expect((await put).postDataJSON()).toEqual({ body: 'written on my phone, and here' });
  const gone = page.waitForRequest(
    (r) => r.url().includes(`/api/me/drafts/${GENERAL.id}`) && r.method() === 'DELETE',
  );
  await composer(page).press('Enter');
  await gone;
});

test('the Drafts view lists drafts and what is scheduled, opens and deletes them', async ({
  page,
  isMobile,
}, testInfo) => {
  await mockApi(page, { messages: [root] });
  await serverHas(page, [
    serverDraft('a reply about Friday', root.id, 2),
    serverDraft('the channel draft', null, 60),
  ]);
  await page.route('**/api/scheduled', (route) =>
    route.fulfill({
      json: {
        scheduled: [
          {
            id: '01a15e50-5c5c-7000-8000-000000000001',
            kind: 'message',
            channel_id: GENERAL.id,
            channel_name: 'General',
            workspace_id: DEFAULT_WS,
            body: 'Standup in 10 minutes',
            send_at: new Date(Date.now() + 3_600_000).toISOString(),
          },
        ],
      },
    }),
  );
  await page.goto('/drafts');
  await expect(page.getByRole('heading', { name: 'Drafts', level: 1 })).toBeVisible();
  const rows = page.getByTestId('draft');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('In a thread');
  await expect(rows.first()).toContainText('a reply about Friday');
  await expect(page.getByText('Drafts follow you to your other devices')).toBeVisible();
  if (!isMobile) {
    // The sidebar shows Drafts while there are some, with how many.
    await expect(page.getByRole('link', { name: /^Drafts/ })).toContainText('2');
  }
  await expectTargetSizes(page, testInfo);
  await expectNoAxeViolations(page);

  // Deleting can be undone.
  await page.getByRole('button', { name: 'Delete the draft in General' }).last().click();
  await expect(rows).toHaveCount(1);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(rows).toHaveCount(2);

  // What is scheduled is the second tab.
  await page.getByRole('tab', { name: /Scheduled/ }).click();
  await expect(page.getByTestId('scheduled')).toContainText('Standup in 10 minutes');
  await page.getByRole('tab', { name: /Drafts/ }).click();

  // Opening the channel's draft puts it in the message box.
  await page.getByRole('button', { name: 'Open the draft in General' }).last().click();
  await expect(page).toHaveURL(`/c/${GENERAL.id}`);
  await expect(composer(page)).toHaveValue('the channel draft');
});

test('where drafts stay on devices, the view says so', async ({ page }) => {
  await mockApi(page);
  await page.route(/\/api\/me\/drafts(\/|$)/, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ json: { enabled: false, drafts: [] } })
      : route.fulfill({
          status: 403,
          json: { status: 403, code: 'drafts_off', title: 'Forbidden' },
        }),
  );
  await page.goto('/');
  await composer(page).fill('only here');
  await page.waitForTimeout(600); // drafts are saved shortly after typing stops
  await page.goto('/drafts');
  await expect(page.getByTestId('draft')).toContainText('only here');
  await expect(page.getByText('Drafts stay on this device.')).toBeVisible();
});
