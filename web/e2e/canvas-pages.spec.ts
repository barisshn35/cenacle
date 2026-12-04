// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test, type Page } from '@playwright/test';
import { DEFAULT_WS, expectNoAxeViolations, expectTargetSizes, GENERAL, mockApi } from './helpers';
import { mockDoc } from './shared-doc';

// Canvas templates and pages (ADR 0069).
const TAB = {
  id: '01a16000-0000-7000-8000-0000000006c1',
  channel_id: GENERAL.id,
  kind: 'canvas',
  title: 'Handbook',
  canvas_id: '01a16000-0000-7000-8000-0000000006c2',
  position: 0,
  can_delete: true,
};
const id = (n: number) => `01a16000-0000-7000-8000-0000000006${String(n).padStart(2, '0')}`;
const canvas = (cid: string, title: string, body: string, page?: { parent: string }) => ({
  id: cid,
  channel_id: GENERAL.id,
  doc_id: cid.replace('-0000000006', '-0000000007'),
  title,
  body,
  version: 1,
  updated_at: '2026-12-05T10:00:00Z',
  can_edit: true,
  ...(page ? { parent_id: page.parent, root_id: TAB.canvas_id, can_delete: true } : {}),
});

async function mockHandbook(page: Page, emit: (type: string, data: unknown) => void) {
  await page.route(`**/api/channels/${GENERAL.id}/tabs`, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ json: { tabs: [TAB] } })
      : route.fallback(),
  );
  const pages = [
    {
      id: id(10),
      parent_id: TAB.canvas_id,
      title: 'Setup',
      position: 1,
      updated_at: '2026-12-05T10:00:00Z',
    },
    {
      id: id(11),
      parent_id: id(10),
      title: 'Linux',
      position: 1,
      updated_at: '2026-12-05T10:00:00Z',
    },
  ];
  const canvases = new Map([
    [TAB.canvas_id, canvas(TAB.canvas_id, 'Handbook', '# Handbook\n\nStart here.')],
    [id(10), canvas(id(10), 'Setup', 'Install it.', { parent: TAB.canvas_id })],
    [id(11), canvas(id(11), 'Linux', 'Use the package.', { parent: id(10) })],
  ]);
  for (const c of canvases.values()) await mockDoc(page, c.doc_id, emit);
  await page.route(/\/api\/canvases\/[0-9a-f-]{36}$/, (route) => {
    const cid = route.request().url().split('/').at(-1)!;
    return route.fulfill({ json: canvases.get(cid) });
  });
  const created: Record<string, unknown>[] = [];
  await page.route(/\/api\/canvases\/[0-9a-f-]{36}\/pages$/, (route) => {
    if (route.request().method() === 'GET') {
      return route.fulfill({ json: { root_id: TAB.canvas_id, pages } });
    }
    const parent = route.request().url().split('/').at(-2)!;
    const input = route.request().postDataJSON() as { title: string; body?: string };
    created.push({ parent, ...input });
    const nid = id(20 + created.length);
    pages.push({
      id: nid,
      parent_id: parent,
      title: input.title,
      position: 2,
      updated_at: '2026-12-05T11:00:00Z',
    });
    const c = canvas(nid, input.title, input.body ?? '', { parent });
    canvases.set(nid, c);
    void mockDoc(page, c.doc_id, emit);
    return route.fulfill({ status: 201, json: c });
  });
  return { created };
}

test('a canvas starts from a template', async ({ page }) => {
  await mockApi(page, { messages: [] });
  let created: Record<string, unknown> | undefined;
  await page.route(`**/api/channels/${GENERAL.id}/tabs`, (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    created = route.request().postDataJSON() as Record<string, unknown>;
    return route.fulfill({ status: 201, json: { ...TAB, title: created.title } });
  });
  await page.route(`**/api/workspaces/${DEFAULT_WS}/canvas-templates`, (route) =>
    route.fulfill({
      json: {
        templates: [
          {
            id: id(30),
            workspace_id: DEFAULT_WS,
            name: 'Incident review',
            description: 'After an outage',
            body: '## Timeline',
            updated_at: '2026-12-01T10:00:00Z',
            can_edit: false,
          },
        ],
      },
    }),
  );
  await page.goto(`/c/${GENERAL.id}`);
  await page
    .getByRole('navigation', { name: 'Channel tabs' })
    .getByRole('button', { name: 'Add a tab' })
    .click();
  await page.getByRole('menuitem', { name: 'Canvas' }).click();
  const dialog = page.getByRole('dialog', { name: 'New canvas' });
  await dialog.getByLabel('Title').fill('Monday sync');
  const group = dialog.getByRole('group', { name: 'Start from' });
  await expect(group.getByRole('radio', { name: /Blank/ })).toBeChecked();
  await expect(group.getByRole('radio', { name: /Incident review/ })).toBeVisible();
  await group.getByRole('radio', { name: /Meeting notes/ }).check();
  await page.mouse.move(0, 0);
  await expectNoAxeViolations(page, '[role="dialog"]');
  await dialog.getByRole('button', { name: 'Add tab' }).click();
  await expect.poll(() => created?.body).toMatch(/^# Meeting notes\n/);
  expect(created).toMatchObject({ kind: 'canvas', title: 'Monday sync' });
});

test('pages sit in a tree beside the canvas, with the path above them', async ({
  page,
}, testInfo) => {
  const api = await mockApi(page, { messages: [] });
  const book = await mockHandbook(page, (type, data) => api.emitEphemeral(type, data));
  await page.goto(`/c/${GENERAL.id}?tab=${TAB.id}`);
  const tree = page.getByRole('navigation', { name: 'Pages of Handbook' });
  await expect(tree.getByRole('link', { name: 'Handbook' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await tree.getByRole('link', { name: 'Linux' }).click();
  await expect(page).toHaveURL(new RegExp(`page=${id(11)}`));
  const article = page.getByTestId('canvas');
  await expect(article.getByRole('heading', { name: 'Linux', level: 2 })).toBeVisible();
  await expect(article.getByText('Use the package.')).toBeVisible();
  const path = page.getByRole('navigation', { name: 'Where this page is' });
  await expect(path.getByRole('link')).toHaveText(['Handbook', 'Setup']);
  await expect(tree.getByRole('link', { name: 'Linux' })).toHaveAttribute('aria-current', 'page');
  await page.mouse.move(0, 0);
  await expectTargetSizes(page, testInfo, '[data-testid="canvas-pages"]');
  await expectNoAxeViolations(page, '[data-testid="canvas-pages"]');

  // A new page under the open one, from a template.
  await article.getByRole('button', { name: 'More for Linux' }).click();
  await page.getByRole('menuitem', { name: 'New page' }).click();
  const dialog = page.getByRole('dialog', { name: 'New page' });
  await dialog.getByLabel('Title').fill('Ubuntu');
  await dialog.getByRole('radio', { name: /Runbook/ }).check();
  await dialog.getByRole('button', { name: 'Create page' }).click();
  await expect.poll(() => book.created[0]).toMatchObject({ parent: id(11), title: 'Ubuntu' });
  expect(book.created[0]!.body).toMatch(/^# Runbook: /);
  await expect(page).toHaveURL(new RegExp(`page=${id(21)}`));
  await expect(tree.getByRole('link', { name: 'Ubuntu' })).toHaveAttribute('aria-current', 'page');
});

test('a page is renamed, moved and deleted from its menu', async ({ page }) => {
  const api = await mockApi(page, { messages: [] });
  await mockHandbook(page, (type, data) => api.emitEphemeral(type, data));
  const changes: { url: string; method: string; body: unknown }[] = [];
  await page.route(/\/api\/canvases\/[0-9a-f-]{36}$/, (route) => {
    const method = route.request().method();
    if (method === 'GET') return route.fallback();
    changes.push({ url: route.request().url(), method, body: route.request().postDataJSON() });
    return route.fulfill(method === 'DELETE' ? { status: 204 } : { json: {} });
  });
  await page.goto(`/c/${GENERAL.id}?tab=${TAB.id}&page=${id(11)}`);
  const tree = page.getByRole('navigation', { name: 'Pages of Handbook' });
  await tree.getByRole('button', { name: 'Actions for Linux' }).click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  const rename = page.getByRole('dialog', { name: 'Rename the page' });
  await rename.getByLabel('Title').fill('Linux and BSD');
  await rename.getByRole('button', { name: 'Save' }).click();
  await expect
    .poll(() => changes[0])
    .toMatchObject({ method: 'PATCH', body: { title: 'Linux and BSD' } });

  await tree.getByRole('button', { name: 'Actions for Linux' }).click();
  await page.getByRole('menuitem', { name: 'Move to…' }).click();
  const move = page.getByRole('dialog', { name: 'Move “Linux”' });
  await move.getByLabel('Under').selectOption({ label: 'Handbook' });
  await move.getByRole('button', { name: 'Move page' }).click();
  await expect
    .poll(() => changes[1])
    .toMatchObject({ method: 'PATCH', body: { parent_id: TAB.canvas_id } });

  await tree.getByRole('button', { name: 'Actions for Linux' }).click();
  await page.getByRole('menuitem', { name: 'Delete page' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete page' }).click();
  await expect.poll(() => changes[2]?.method).toBe('DELETE');
  // The open page went: its parent opens.
  await expect(page).toHaveURL(new RegExp(`page=${id(10)}`));
});

test('Pages lists the canvases and pages of one’s channels', async ({ page }, testInfo) => {
  await mockApi(page, { messages: [] });
  let asked = '';
  await page.route(`**/api/workspaces/${DEFAULT_WS}/pages*`, (route) => {
    asked = new URL(route.request().url()).searchParams.get('q') ?? '';
    const all = [
      {
        id: TAB.canvas_id,
        title: 'Handbook',
        tab_id: TAB.id,
        channel_id: GENERAL.id,
        channel_name: 'General',
        channel_kind: 'standard',
        updated_at: '2026-12-05T09:00:00Z',
      },
      {
        id: id(10),
        parent_id: TAB.canvas_id,
        root_id: TAB.canvas_id,
        title: 'Setup',
        tab_id: TAB.id,
        channel_id: GENERAL.id,
        channel_name: 'General',
        channel_kind: 'standard',
        updated_at: '2026-12-05T10:00:00Z',
      },
    ];
    return route.fulfill({
      json: { pages: all.filter((p) => p.title.toLowerCase().includes(asked.toLowerCase())) },
    });
  });
  await page.goto('/pages');
  await expect(page.getByRole('heading', { name: 'Pages', level: 1 })).toBeVisible();
  const section = page.getByRole('region', { name: 'General' });
  await expect(section.getByRole('link')).toHaveCount(2);
  await page.mouse.move(0, 0);
  await expectTargetSizes(page, testInfo, 'main');
  await expectNoAxeViolations(page, 'main');
  await page.getByLabel('Find a page by its title').fill('set');
  await expect.poll(() => asked).toBe('set');
  await expect(section.getByRole('link')).toHaveCount(1);
  await section.getByRole('link', { name: /Setup/ }).click();
  await expect(page).toHaveURL(new RegExp(`/c/${GENERAL.id}\\?tab=${TAB.id}&page=${id(10)}`));
});

test('a canvas is saved as a template of the workspace', async ({ page }) => {
  const api = await mockApi(page, { messages: [] });
  await mockHandbook(page, (type, data) => api.emitEphemeral(type, data));
  let saved: unknown;
  await page.route(`**/api/workspaces/${DEFAULT_WS}/canvas-templates`, (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { templates: [] } });
    saved = route.request().postDataJSON();
    return route.fulfill({ status: 201, json: { id: id(40), ...(saved as object) } });
  });
  await page.goto(`/c/${GENERAL.id}?tab=${TAB.id}`);
  const article = page.getByTestId('canvas');
  await expect(article.getByText('Start here.')).toBeVisible();
  await article.getByRole('button', { name: 'More for Handbook' }).click();
  await page.getByRole('menuitem', { name: 'Save as template' }).click();
  const dialog = page.getByRole('dialog', { name: 'Save as a template' });
  await expect(dialog.getByLabel('Name')).toHaveValue('Handbook');
  await dialog.getByLabel('Description (optional)').fill('How we work');
  await page.mouse.move(0, 0);
  await expectNoAxeViolations(page, '[role="dialog"]');
  await dialog.getByRole('button', { name: 'Save template' }).click();
  await expect
    .poll(() => saved)
    .toEqual({ name: 'Handbook', description: 'How we work', body: '# Handbook\n\nStart here.' });
});
