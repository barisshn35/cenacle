// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test, type Page } from '@playwright/test';
import {
  DEFAULT_WS,
  expectNoAxeViolations,
  expectTargetSizes,
  GENERAL,
  mockApi,
  PEOPLE,
  SESSION,
} from './helpers';

// List views, row comments and form rows (ADR 0070).
const TAB = {
  id: '01a16000-0000-7000-8000-0000000008c1',
  channel_id: GENERAL.id,
  kind: 'list',
  title: 'Requests',
  list_id: '01a16000-0000-7000-8000-0000000008c2',
  position: 0,
  can_delete: true,
};
const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const today = new Date();
const inMonth = (day: number) => iso(new Date(today.getFullYear(), today.getMonth(), day));
const item = (n: number, title: string, values: Record<string, string>, comments = 0) => ({
  id: `01a16000-0000-7000-8000-00000000081${n}`,
  list_id: TAB.list_id,
  title,
  values,
  created_at: '2026-12-01T10:00:00Z',
  updated_at: '2026-12-01T10:00:00Z',
  ...(comments ? { comment_count: comments } : {}),
});

async function mockList(page: Page, views: unknown[] = []) {
  await page.route(`**/api/channels/${GENERAL.id}/tabs`, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ json: { tabs: [TAB] } })
      : route.fallback(),
  );
  const list = {
    id: TAB.list_id,
    channel_id: GENERAL.id,
    title: 'Requests',
    columns: [
      { id: 'status', name: 'Status', kind: 'status' },
      { id: 'owner', name: 'Owner', kind: 'person' },
      { id: 'due', name: 'Due', kind: 'date' },
    ],
    can_edit: true,
    views,
    items: [
      item(1, 'Laptop', { status: 'todo', owner: SESSION.user.id, due: inMonth(12) }, 2),
      item(2, 'Monitor', { status: 'done', owner: SESSION.user.id, due: inMonth(14) }),
      item(3, 'Chair', { status: 'todo', owner: PEOPLE[1]!.id }),
      item(4, 'Desk', { status: 'doing', owner: SESSION.user.id }),
    ],
  };
  await page.route(`**/api/lists/${TAB.list_id}`, (route) => route.fulfill({ json: list }));
  return list;
}

test('a saved view filters the list and shows it on a calendar', async ({ page }, testInfo) => {
  await mockApi(page, { messages: [] });
  const list = await mockList(page);
  let sent: Record<string, unknown> | undefined;
  await page.route(`**/api/lists/${TAB.list_id}/views`, (route) => {
    sent = route.request().postDataJSON() as Record<string, unknown>;
    const view = {
      id: '01a16000-0000-7000-8000-0000000008f1',
      list_id: TAB.list_id,
      can_edit: true,
      ...sent,
    };
    list.views = [view];
    return route.fulfill({ status: 201, json: view });
  });
  await page.goto(`/c/${GENERAL.id}?tab=${TAB.id}`);
  const section = page.getByTestId('list');
  await expect(section.getByTestId('list-row')).toHaveCount(4);
  await section.getByRole('button', { name: 'New view' }).click();
  const editor = page.getByRole('dialog', { name: 'New view' });
  await editor.getByLabel('Name').fill('My open requests');
  await editor.getByRole('radio', { name: 'Calendar' }).check();
  await expect(editor.getByLabel('Place by')).toHaveValue('due');
  await editor.getByRole('button', { name: 'Add a filter' }).click();
  await editor.getByLabel('Column of filter 1').selectOption({ label: 'Owner' });
  await editor.getByLabel('Condition of filter 1').selectOption({ label: 'is me' });
  await editor.getByRole('button', { name: 'Add a filter' }).click();
  await editor.getByLabel('Column of filter 2').selectOption({ label: 'Status' });
  await editor.getByLabel('Condition of filter 2').selectOption({ label: 'is not' });
  await editor.getByLabel('Value of filter 2').selectOption({ label: 'Done' });
  await page.mouse.move(0, 0);
  await expectNoAxeViolations(page, '[role="dialog"]');
  await editor.getByRole('button', { name: 'Save view' }).click();
  await expect
    .poll(() => sent)
    .toEqual({
      name: 'My open requests',
      layout: 'calendar',
      config: {
        filters: [
          { column: 'owner', op: 'me', value: '' },
          { column: 'status', op: 'is_not', value: 'done' },
        ],
        date: 'due',
      },
    });
  // The calendar: Laptop on its day, Desk without a date, Chair and Monitor filtered out.
  await expect(
    section.getByRole('button', { name: 'My open requests', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(section.getByRole('status').filter({ hasText: 'of 4' })).toHaveText('2 of 4 rows');
  const calendar = section.getByTestId('calendar');
  await expect(calendar.getByRole('button', { name: /Laptop/ }).first()).toBeVisible();
  await expect(calendar.getByRole('region', { name: 'No Due' })).toContainText('Desk');
  await expect(calendar).not.toContainText('Monitor');
  await expect(calendar).not.toContainText('Chair');
  await page.mouse.move(0, 0);
  await expectTargetSizes(page, testInfo, '[data-testid="calendar"]');
  await expectNoAxeViolations(page, '[data-testid="list"]');
});

test('a gallery card opens its row, whose comments are read and written', async ({ page }) => {
  await mockApi(page, { messages: [] });
  await mockList(page, [
    {
      id: '01a16000-0000-7000-8000-0000000008f2',
      list_id: TAB.list_id,
      name: 'Cards',
      layout: 'gallery',
      config: { fields: ['status', 'owner'] },
      can_edit: false,
    },
  ]);
  const comments: Record<string, unknown>[] = [
    {
      id: '01a16000-0000-7000-8000-0000000008d1',
      item_id: item(1, '', {}).id,
      author: { id: PEOPLE[1]!.id, display_name: PEOPLE[1]!.display_name },
      body: 'Which model?',
      created_at: '2026-12-02T10:00:00Z',
      can_edit: false,
      can_delete: false,
    },
  ];
  let posted: unknown;
  await page.route(`**/api/list-items/*/comments`, (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { comments } });
    posted = route.request().postDataJSON();
    const c = {
      id: '01a16000-0000-7000-8000-0000000008d2',
      item_id: item(1, '', {}).id,
      author: { id: SESSION.user.id, display_name: SESSION.user.display_name },
      body: (posted as { body: string }).body,
      created_at: '2026-12-05T10:00:00Z',
      can_edit: true,
      can_delete: true,
    };
    comments.push(c);
    return route.fulfill({ status: 201, json: c });
  });
  await page.goto(`/c/${GENERAL.id}?tab=${TAB.id}`);
  const section = page.getByTestId('list');
  await section.getByRole('button', { name: 'Cards' }).click();
  const gallery = section.getByTestId('gallery');
  await expect(gallery.getByRole('button')).toHaveCount(4);
  await expect(gallery.getByRole('button', { name: /Laptop/ })).toContainText('To do');
  await expect(gallery.getByRole('button', { name: /Laptop/ })).toContainText('2 comments');
  await gallery.getByRole('button', { name: /Laptop/ }).click();
  const detail = page.getByRole('dialog', { name: 'Laptop' });
  await expect(detail.getByTestId('row-comment')).toContainText('Which model?');
  await detail.getByLabel('Add a comment').fill('The 14-inch one.');
  await detail.getByRole('button', { name: 'Comment', exact: true }).click();
  await expect.poll(() => posted).toEqual({ body: 'The 14-inch one.' });
  await expect(detail.getByTestId('row-comment')).toHaveCount(2);
  await page.mouse.move(0, 0);
  await expectNoAxeViolations(page, '[role="dialog"]');
});

test('admins make a form that adds its answers to a list', async ({ page }) => {
  await mockApi(page, { messages: [], admin: true });
  await page.route(`**/api/workspaces/${DEFAULT_WS}/workflows`, (route) =>
    route.fulfill({ json: { workflows: [] } }),
  );
  let created: Record<string, unknown> | undefined;
  await page.route(`**/api/workspaces/${DEFAULT_WS}/forms`, (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { forms: [] } });
    created = route.request().postDataJSON() as Record<string, unknown>;
    return route.fulfill({
      status: 201,
      json: {
        id: '01a16000-0000-7000-8000-0000000008a1',
        updated_at: '2026-12-05T10:00:00Z',
        ...created,
      },
    });
  });
  await page.route(`**/api/workspaces/${DEFAULT_WS}/lists`, (route) =>
    route.fulfill({
      json: {
        lists: [
          {
            id: TAB.list_id,
            title: 'Requests',
            channel_id: GENERAL.id,
            channel_name: 'General',
            columns: [
              { id: 'status', name: 'Status', kind: 'status' },
              { id: 'due', name: 'Due', kind: 'date' },
            ],
          },
        ],
      },
    }),
  );
  await page.goto('/workflows');
  await page.getByRole('button', { name: 'New form' }).click();
  const editor = page.getByTestId('form-editor');
  await editor.getByLabel('Name', { exact: true }).fill('Equipment');
  await editor.getByLabel('Field 1').fill('What you need');
  await editor.getByRole('button', { name: 'Add field' }).click();
  await editor.getByLabel('Field 2').fill('By when');
  await editor.getByTestId('field-editor').nth(1).getByLabel('Kind').selectOption('date');
  const target = editor.getByTestId('form-list-target');
  await target.getByLabel(/also add its answers as a row/).check();
  await target.getByLabel('List', { exact: true }).selectOption({ label: 'General › Requests' });
  await target.getByLabel('Row title from').selectOption({ label: 'What you need' });
  await target.getByLabel('Due from').selectOption({ label: 'By when' });
  await page.mouse.move(0, 0);
  await expectNoAxeViolations(page, '[role="dialog"]');
  await editor.getByRole('button', { name: 'Save' }).click();
  await expect
    .poll(() => created?.list_target)
    .toEqual({
      list_id: TAB.list_id,
      title: 'what_you_need',
      columns: { due: 'by_when' },
    });
});
