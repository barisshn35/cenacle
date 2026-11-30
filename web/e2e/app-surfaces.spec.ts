// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test, type Page } from '@playwright/test';
import {
  directWith,
  expectNoAxeViolations,
  expectTargetSizes,
  GENERAL,
  mockApi,
  mockMessage,
  showActions,
} from './helpers';

// App surfaces (ADR 0065): message actions, link cards, pages and the directory.
const TRACKER = {
  id: '01a15e50-b0b0-7000-8000-0000000000a1',
  display_name: 'Tracker',
  email: 'tracker@bots.invalid',
};
const APP = {
  bot_id: '01a15e50-b0b0-7000-8000-0000000000b1',
  user_id: TRACKER.id,
  name: 'Tracker',
  description: 'Tickets for the team.',
  commands: [{ trigger: 'ticket', description: 'Make a ticket', hint: '', builtin: false }],
  message_actions: [
    { action_id: 'ticket', label: 'Make a ticket', description: 'Copy the message to a ticket' },
  ],
  link_domains: ['tracker.example.com'],
  views: true,
};
const DM = directWith(TRACKER);
const TAB = {
  id: '01a15e50-7ab0-7000-8000-000000000001',
  channel_id: GENERAL.id,
  kind: 'app',
  title: 'Tickets',
  bot_id: APP.bot_id,
  position: 0,
  can_delete: true,
};

async function withApps(page: Page) {
  await page.route(/\/api\/workspaces\/[0-9a-f-]{36}\/apps$/, (route) =>
    route.fulfill({ json: { apps: [APP] } }),
  );
}

test('a message action sends the chosen message to the app', async ({ page }) => {
  await mockApi(page, { messages: [mockMessage(1, 'The export fails on Mondays')] });
  await withApps(page);
  const sent: unknown[] = [];
  await page.route(/\/messages\/[0-9a-f-]{36}\/app-actions$/, (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ json: { text: 'Ticket PROJ-7 made.' } });
  });
  await page.goto(`/c/${GENERAL.id}`);
  const message = page.getByTestId('message').filter({ hasText: 'The export fails on Mondays' });
  await showActions(message);
  await message.getByRole('button', { name: 'Message actions' }).click({ force: true });
  await page.getByRole('menuitem', { name: 'Apps' }).click();
  await page.getByRole('menuitem', { name: /Make a ticket/ }).click();
  await expect(page.getByText('Ticket PROJ-7 made.')).toBeVisible();
  expect(sent).toEqual([{ bot_id: APP.bot_id, action_id: 'ticket' }]);
});

test('an app’s cards show for links to its domains', async ({ page }) => {
  await mockApi(page, {
    messages: [
      {
        ...mockMessage(1, 'see https://tracker.example.com/browse/PROJ-7'),
        unfurl: {
          url: 'https://tracker.example.com/browse/PROJ-7',
          app_user_id: TRACKER.id,
          app_name: 'Tracker',
          attachments: [{ title: 'PROJ-7 · Open', text: 'The export fails on Mondays' }],
        },
      } as ReturnType<typeof mockMessage>,
    ],
  });
  await page.goto(`/c/${GENERAL.id}`);
  const card = page.getByTestId('unfurl');
  await expect(card).toContainText('Card from Tracker');
  await expect(card.getByTestId('attachment')).toContainText('PROJ-7 · Open');
  await expect(page.getByTestId('link-preview')).toHaveCount(0);
});

test('an app’s page as a channel tab: drawn by the app, its buttons replace it', async ({
  page,
}, testInfo) => {
  await mockApi(page, {});
  await withApps(page);
  await page.route(/\/api\/channels\/[0-9a-f-]{36}\/tabs$/, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ json: { tabs: [TAB] } })
      : route.fallback(),
  );
  const opened: unknown[] = [];
  await page.route(/\/api\/channels\/[0-9a-f-]{36}\/app-view$/, (route) => {
    opened.push(route.request().postDataJSON());
    return route.fulfill({
      json: {
        id: '01a15e50-7e70-7000-8000-000000000001',
        bot_id: APP.bot_id,
        app_name: 'Tracker',
        text: '**3** open tickets',
        attachments: [
          {
            title: 'PROJ-7',
            actions: [{ id: 'close', type: 'button', text: 'Close PROJ-7', value: 'PROJ-7' }],
          },
        ],
      },
    });
  });
  await page.route(/\/api\/app-views\/[0-9a-f-]{36}\/actions$/, (route) =>
    route.fulfill({
      json: {
        text: 'Closed.',
        view: {
          id: '01a15e50-7e70-7000-8000-000000000001',
          bot_id: APP.bot_id,
          app_name: 'Tracker',
          text: '**2** open tickets',
          attachments: [],
        },
      },
    }),
  );
  await page.goto(`/c/${GENERAL.id}?tab=${TAB.id}`);
  const app = page.getByTestId('app-page');
  await expect(app).toContainText('3 open tickets');
  expect(opened).toEqual([{ tab_id: TAB.id }]);
  await expectTargetSizes(page, testInfo);
  await expectNoAxeViolations(page);
  await app.getByRole('button', { name: 'Close PROJ-7' }).click();
  await expect(app).toContainText('2 open tickets');
  await expect(page.getByText('Closed.')).toBeVisible();
});

test('the app directory opens the conversation with an app and its home', async ({ page }) => {
  test.skip(test.info().project.name === 'coarse', 'sidebar actions are in the drawer on phones');
  await mockApi(page, { channels: [DM] });
  await withApps(page);
  await page.route(/\/api\/apps\/[0-9a-f-]{36}\/conversation$/, (route) =>
    route.fulfill({ json: { channel_id: DM.id } }),
  );
  await page.route(/\/api\/channels\/[0-9a-f-]{36}\/app-view$/, (route) =>
    route.fulfill({
      json: {
        id: '01a15e50-7e70-7000-8000-000000000002',
        bot_id: APP.bot_id,
        app_name: 'Tracker',
        text: 'Welcome. Your tickets are here.',
        attachments: [],
      },
    }),
  );
  await page.goto(`/c/${GENERAL.id}`);
  await page.getByRole('button', { name: 'Browse apps' }).click();
  const dir = page.getByRole('dialog', { name: 'Apps' });
  await expect(dir).toContainText('Tickets for the team.');
  await expect(dir).toContainText('/ticket');
  await expect(dir).toContainText('tracker.example.com');
  await expectNoAxeViolations(page, '[role="dialog"]');
  await dir.getByRole('button', { name: 'Open Tracker' }).click();
  await expect(page).toHaveURL(new RegExp(`/c/${DM.id}`));
  await page.getByRole('link', { name: 'Home' }).click();
  await expect(page.getByTestId('app-page')).toContainText('Welcome. Your tickets are here.');
});
