// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test, type Page } from '@playwright/test';
import {
  DEFAULT_WS,
  expectNoAxeViolations,
  expectTargetSizes,
  GENERAL,
  mockApi,
  mockMessage,
  PEOPLE,
  SESSION,
} from './helpers';
import { mockDoc } from './shared-doc';

const CANVAS_TAB = {
  id: '01a16000-0000-7000-8000-0000000000c1',
  channel_id: GENERAL.id,
  kind: 'canvas',
  title: 'Launch plan',
  canvas_id: '01a16000-0000-7000-8000-0000000000c2',
  position: 0,
  can_delete: true,
};
const LIST_TAB = {
  id: '01a16000-0000-7000-8000-0000000000d1',
  channel_id: GENERAL.id,
  kind: 'list',
  title: 'Tasks',
  list_id: '01a16000-0000-7000-8000-0000000000d2',
  position: 1,
  can_delete: true,
};

async function mockTabs(page: Page, tabs: unknown[]) {
  await page.route(`**/api/channels/${GENERAL.id}/tabs`, (route) =>
    route.request().method() === 'GET' ? route.fulfill({ json: { tabs } }) : route.fallback(),
  );
}

const CANVAS = {
  id: CANVAS_TAB.canvas_id,
  channel_id: GENERAL.id,
  doc_id: '01a16000-0000-7000-8000-0000000000c3',
  title: 'Launch plan',
  body: '',
  version: 1,
  updated_at: '2026-10-22T10:00:00Z',
  can_edit: true,
};

async function mockCanvas(page: Page, canvas: typeof CANVAS) {
  await page.route(`**/api/canvases/${canvas.id}`, (route) => route.fulfill({ json: canvas }));
  const comments: Record<string, unknown>[] = [];
  await page.route(`**/api/canvases/${canvas.id}/comments`, (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { comments } });
    const input = route.request().postDataJSON() as Record<string, unknown>;
    const comment = {
      id: `01a16000-0000-7000-8000-00000000c0${comments.length}a`,
      canvas_id: canvas.id,
      author: { id: SESSION.user.id, display_name: SESSION.user.display_name },
      quote: '',
      created_at: '2026-12-04T10:00:00Z',
      can_edit: true,
      can_delete: true,
      ...input,
    };
    comments.push(comment);
    return route.fulfill({ status: 201, json: comment });
  });
  await page.route('**/api/canvas-comments/*', (route) => {
    const id = new URL(route.request().url()).pathname.split('/').pop();
    const comment = comments.find((c) => c.id === id)!;
    const { resolved } = route.request().postDataJSON() as { resolved?: boolean };
    if (resolved !== undefined) {
      comment.resolved_at = resolved ? '2026-12-04T10:05:00Z' : undefined;
      comment.resolved_by = resolved
        ? { id: SESSION.user.id, display_name: SESSION.user.display_name }
        : undefined;
    }
    return route.fulfill({ json: comment });
  });
  return comments;
}

test('a canvas is created from the tab bar and written together', async ({ page }, testInfo) => {
  const api = await mockApi(page, { messages: [mockMessage(1, 'Hello')] });
  const tabs: unknown[] = [];
  await mockTabs(page, tabs);
  let created: unknown;
  await page.route(`**/api/channels/${GENERAL.id}/tabs`, (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    created = route.request().postDataJSON();
    tabs.push(CANVAS_TAB);
    return route.fulfill({ status: 201, json: CANVAS_TAB });
  });
  await mockCanvas(page, CANVAS);
  const doc = await mockDoc(page, CANVAS.doc_id, (type, data) => api.emitEphemeral(type, data));

  await page.goto(`/c/${GENERAL.id}`);
  await expect(page.getByText('Hello')).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Channel tabs' });
  await expect(nav.getByRole('link', { name: 'Messages' })).toHaveAttribute('aria-current', 'page');
  await nav.getByRole('button', { name: 'Add a tab' }).click();
  await page.getByRole('menuitem', { name: 'Canvas' }).click();
  const dialog = page.getByRole('dialog', { name: 'New canvas' });
  await dialog.getByLabel('Title').fill('Launch plan');
  await dialog.getByRole('button', { name: 'Add tab' }).click();
  expect(created).toEqual({ kind: 'canvas', title: 'Launch plan' });

  await expect(page).toHaveURL(new RegExp(`tab=${CANVAS_TAB.id}`));
  await expect(nav.getByRole('link', { name: 'Launch plan' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  const article = page.getByTestId('canvas');
  await expect(article).toContainText('This canvas is empty');
  await article.getByRole('button', { name: 'Edit' }).click();
  const text = article.getByLabel('Canvas text');
  await expect(text).toBeFocused();
  await text.fill('# Goals\n\nShip v1');
  // The toolbar writes the Markdown: "v1" in bold.
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Shift+ArrowLeft');
  await article.getByRole('button', { name: 'Bold' }).click();
  await expect.poll(() => doc.text()).toBe('# Goals\n\nShip **v1**');
  await expect(article.getByRole('status').first()).toHaveText('Saved');

  // Someone else writes, and their cursor shows with their name.
  doc.remote((body) => body.insert(body.length, '\n\n- Remote line'));
  await expect(text).toContainText('- Remote line');
  doc.cursor('Ayşe Yılmaz', PEOPLE[1]!.id, 3);
  await expect(article.getByRole('status').first()).toContainText('Ayşe Yılmaz is editing');
  await expect(article.getByTestId('canvas-editor')).toContainText('Ayşe Yılmaz');
  await page.mouse.move(0, 0);
  await expectTargetSizes(page, testInfo, '[data-testid="canvas"]');
  await expectNoAxeViolations(page, '[data-testid="canvas"]');

  // Done: the text shows as a document, and a snapshot keeps it.
  await article.getByRole('button', { name: 'Done' }).click();
  await expect(article.getByRole('heading', { name: 'Goals' })).toBeVisible();
  await expect(article.getByText('Ship v1')).toBeVisible();
  await expect(article.getByText('Remote line')).toBeVisible();
  await expect
    .poll(() => doc.snapshots.at(-1)?.text)
    .toBe('# Goals\n\nShip **v1**\n\n- Remote line');
});

test('a canvas written before is filled into its document once', async ({ page }) => {
  const api = await mockApi(page, { messages: [] });
  await mockTabs(page, [CANVAS_TAB]);
  await mockCanvas(page, { ...CANVAS, body: '# Draft\n\nWritten alone.' });
  const doc = await mockDoc(page, CANVAS.doc_id, (type, data) => api.emitEphemeral(type, data));
  await page.goto(`/c/${GENERAL.id}?tab=${CANVAS_TAB.id}`);
  const article = page.getByTestId('canvas');
  await expect(article.getByRole('heading', { name: 'Draft' })).toBeVisible();
  await expect.poll(() => doc.text()).toBe('# Draft\n\nWritten alone.');
  expect(doc.firsts).toBe(1);
  await article.getByRole('button', { name: 'Edit' }).click();
  await expect(article.getByLabel('Canvas text')).toContainText('Written alone.');
});

test('readers see the canvas live and cannot edit it', async ({ page }) => {
  const api = await mockApi(page, { messages: [] });
  await mockTabs(page, [CANVAS_TAB]);
  await mockCanvas(page, { ...CANVAS, body: 'Kept text', can_edit: false });
  const doc = await mockDoc(page, CANVAS.doc_id, (type, data) => api.emitEphemeral(type, data), {
    canEdit: false,
  });
  await page.goto(`/c/${GENERAL.id}?tab=${CANVAS_TAB.id}`);
  const article = page.getByTestId('canvas');
  // A blank document is not filled by a reader: the kept text shows.
  await expect(article.getByText('Kept text')).toBeVisible();
  expect(doc.firsts).toBe(0);
  await expect(article.getByRole('button', { name: 'Edit' })).toHaveCount(0);
});

test('comments are left on a passage, answered and resolved', async ({ page }, testInfo) => {
  const api = await mockApi(page, { messages: [] });
  await mockTabs(page, [CANVAS_TAB]);
  await mockCanvas(page, { ...CANVAS, body: 'We launch on Monday.' });
  const doc = await mockDoc(page, CANVAS.doc_id, (type, data) => api.emitEphemeral(type, data));
  await page.goto(`/c/${GENERAL.id}?tab=${CANVAS_TAB.id}`);
  const article = page.getByTestId('canvas');
  const sentence = article.getByText('We launch on Monday.');
  await expect(sentence).toBeVisible();
  await expect.poll(() => doc.text()).toBe('We launch on Monday.');
  await expect(article.getByRole('button', { name: 'Edit' })).toBeEnabled();
  // Select "Monday" on the page, then comment on it.
  await sentence.evaluate((el) => {
    const node = el.firstChild!;
    const range = document.createRange();
    range.setStart(node, 13);
    range.setEnd(node, 19);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
  });
  expect(await page.evaluate(() => window.getSelection()!.toString())).toBe('Monday');
  await article.getByRole('button', { name: 'Comments' }).click();
  const panel = page.getByTestId('canvas-comments');
  await expect(panel.getByRole('blockquote')).toHaveText('On: Monday');
  await panel.getByLabel('Comment on this passage').fill('Which Monday?');
  await panel.getByRole('button', { name: 'Comment', exact: true }).click();
  const thread = panel.getByRole('listitem', { name: `Comment by ${SESSION.user.display_name}` });
  await expect(thread).toContainText('Which Monday?');
  await expect(thread.getByRole('blockquote')).toHaveText('Monday');
  await expect(article.getByRole('button', { name: '1 comment' })).toBeVisible();
  await page.mouse.move(0, 0);
  await expectTargetSizes(page, testInfo, '[data-testid="canvas-comments"]');
  await expectNoAxeViolations(page, '[data-testid="canvas-comments"]');
  await thread.getByRole('button', { name: 'Resolve' }).click();
  await expect(panel.getByRole('button', { name: '1 resolved' })).toBeVisible();
  await expect(panel).toContainText('Every comment is resolved.');
});

test('an earlier version is shown and restored as an edit', async ({ page }) => {
  const api = await mockApi(page, { messages: [] });
  await mockTabs(page, [CANVAS_TAB]);
  await mockCanvas(page, { ...CANVAS, body: 'Now' });
  const doc = await mockDoc(page, CANVAS.doc_id, (type, data) => api.emitEphemeral(type, data), {
    versions: [
      {
        id: '01a16000-0000-7000-8000-0000000000e1',
        seq: 3,
        created_at: '2026-12-03T09:00:00Z',
        author_name: 'Ayşe Yılmaz',
        text: '# Before\n\nThe first plan.',
      },
    ],
  });
  await page.goto(`/c/${GENERAL.id}?tab=${CANVAS_TAB.id}`);
  const article = page.getByTestId('canvas');
  await expect.poll(() => doc.text()).toBe('Now');
  await article.getByRole('button', { name: 'More for Launch plan' }).click();
  await page.getByRole('menuitem', { name: 'History' }).click();
  const dialog = page.getByRole('dialog', { name: 'History of Launch plan' });
  await dialog.getByRole('button', { name: /Ayşe Yılmaz/ }).click();
  await expect(dialog.getByRole('heading', { name: 'Before' })).toBeVisible();
  await page.mouse.move(0, 0);
  await expectNoAxeViolations(page, '[role="dialog"]');
  await dialog.getByRole('button', { name: 'Restore this version' }).click();
  await expect.poll(() => doc.text()).toBe('# Before\n\nThe first plan.');
  await expect(article.getByRole('heading', { name: 'Before' })).toBeVisible();
});

const LIST = {
  id: LIST_TAB.list_id,
  channel_id: GENERAL.id,
  title: 'Tasks',
  columns: [
    { id: 'status', name: 'Status', kind: 'status' },
    { id: 'owner', name: 'Assignee', kind: 'person' },
    { id: 'due', name: 'Due date', kind: 'date' },
  ],
  board_column: 'status',
  can_edit: true,
  items: [
    {
      id: '01a16000-0000-7000-8000-0000000000e1',
      list_id: LIST_TAB.list_id,
      title: 'Book the room',
      values: { status: 'todo', owner: PEOPLE[1]!.id, due: '2026-10-30' },
      created_at: '2026-10-22T10:00:00Z',
      updated_at: '2026-10-22T10:00:00Z',
      created_by: PEOPLE[2]!.id as string | undefined,
      updated_by: undefined as string | undefined,
    },
  ],
};

test('a task list opens as a board; cards move without dragging', async ({ page }, testInfo) => {
  await mockApi(page, { messages: [] });
  await mockTabs(page, [CANVAS_TAB, LIST_TAB]);
  const list = structuredClone(LIST);
  await page.route(`**/api/lists/${LIST.id}`, (route) => route.fulfill({ json: list }));
  let change: unknown;
  await page.route(`**/api/list-items/*`, (route) => {
    change = route.request().postDataJSON();
    const item = list.items[0]!;
    item.values = { ...item.values, ...(change as { values: Record<string, string> }).values };
    item.updated_by = SESSION.user.id;
    item.updated_at = '2026-10-23T10:00:00Z';
    return route.fulfill({ json: item });
  });
  await page.goto(`/c/${GENERAL.id}?tab=${LIST_TAB.id}`);
  const lanes = page.getByTestId('lane');
  await expect(lanes).toHaveCount(3);
  const todo = page.getByRole('region', { name: 'To do' });
  await expect(todo.getByTestId('card')).toContainText('Book the room');
  await expect(todo.getByTestId('card')).toContainText(PEOPLE[1]!.display_name);
  // Who added the card, on the card itself.
  await expect(todo.getByTestId('card')).toContainText(
    `Added by ${PEOPLE[2]!.display_name}, Oct 22, 2026`,
  );
  await expectTargetSizes(page, testInfo, '[data-testid="list"]');
  await expectNoAxeViolations(page, '[data-testid="list"]');

  await todo.getByRole('button', { name: 'Options for Book the room' }).click();
  await page.getByRole('menuitem', { name: 'Move to In progress' }).click();
  await expect.poll(() => change).toEqual({ values: { status: 'doing' }, to_end: true });
  await expect(page.getByRole('region', { name: 'In progress' }).getByTestId('card')).toContainText(
    'Book the room',
  );

  // The table shows the same rows with their values to change.
  await page.getByRole('button', { name: 'Table' }).click();
  const row = page.getByTestId('list-row');
  await expect(row.getByLabel('Status, Book the room')).toHaveValue('doing');
  await row.getByLabel('Status, Book the room').selectOption('done');
  await expect.poll(() => change).toEqual({ values: { status: 'done' } });
  // The table says who added the row and who changed it last.
  await expect(row.getByTestId('origin-added')).toHaveText(
    `Added by ${PEOPLE[2]!.display_name}, Oct 22, 2026`,
  );
  await expect(row.getByTestId('origin-changed')).toContainText('Changed by');
  await expectNoAxeViolations(page, '[data-testid="list"]');
});

test('rows assigned to me show under Tasks and lead to their list', async ({ page }) => {
  await mockApi(page, { messages: [] });
  await mockTabs(page, [LIST_TAB]);
  await page.route(`**/api/lists/${LIST.id}`, (route) => route.fulfill({ json: LIST }));
  await page.route(`**/api/workspaces/${DEFAULT_WS}/assigned-items`, (route) =>
    route.fulfill({
      json: {
        items: [
          {
            item: LIST.items[0],
            list_title: 'Tasks',
            tab_id: LIST_TAB.id,
            channel_id: GENERAL.id,
            channel_name: 'General',
            due: '2020-01-02',
          },
        ],
      },
    }),
  );
  await page.goto('/tasks');
  await expect(page.getByRole('heading', { name: 'Tasks', level: 1 })).toBeVisible();
  const item = page.getByTestId('assigned-item');
  await expect(item).toContainText('Book the room');
  await expect(page.getByRole('main')).toContainText('Overdue since');
  await expectNoAxeViolations(page, 'main');
  await item.click();
  await expect(page).toHaveURL(new RegExp(`/c/${GENERAL.id}\\?tab=${LIST_TAB.id}`));
  await expect(page.getByTestId('list')).toBeVisible();
});
