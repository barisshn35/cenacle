// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect } from '@playwright/test';
import { mockApi, expectNoAxeViolations, expectTargetSizes } from './helpers';

const step = (key: string, done = false, marked = false) => ({ key, done, marked });

test('the getting-started list leads to each step, and steps are marked or hidden', async ({
  page,
  isMobile,
}, testInfo) => {
  test.skip(isMobile, 'the sidebar is a drawer on phones');
  await mockApi(page);
  let state = {
    hidden: false,
    steps: [
      step('picture'),
      step('channel', true),
      step('message'),
      step('notifications'),
      step('desktop'),
    ],
    admin_steps: [
      step('mail'),
      step('people', true),
      step('privacy'),
      step('calls', true),
      step('backups'),
    ],
  };
  const puts: unknown[] = [];
  await page.route('**/api/me/getting-started', (route) => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() as {
        mark?: string;
        unmark?: string;
        hidden?: boolean;
      };
      puts.push(body);
      const set = (list: typeof state.steps) =>
        list.map((s) =>
          s.key === body.mark
            ? { ...s, done: true, marked: true }
            : s.key === body.unmark
              ? { ...s, done: false, marked: false }
              : s,
        );
      state = {
        hidden: body.hidden ?? state.hidden,
        steps: set(state.steps),
        admin_steps: set(state.admin_steps),
      };
    }
    return route.fulfill({ json: state });
  });
  await page.goto('/');
  const entry = page.getByTestId('getting-started');
  await expect(entry).toContainText('Getting started');
  await expect(entry).toContainText('3 of 10');
  await entry.click();
  const dialog = page.getByTestId('getting-started-dialog');
  await expect(dialog.getByRole('heading', { name: 'Your server' })).toBeVisible();
  await expectNoAxeViolations(page);
  await expectTargetSizes(page, testInfo, '[data-testid="getting-started-dialog"]');

  // Backups happen outside Cenacle: the administrator marks them.
  await dialog.getByRole('button', { name: 'Mark done: Plan backups' }).click();
  await expect.poll(() => puts).toEqual([{ mark: 'backups' }]);
  await expect(dialog.getByRole('button', { name: 'Not done: Plan backups' })).toBeVisible();

  // A step leads where it is done.
  await dialog.getByRole('button', { name: 'Notifications', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
  await page.keyboard.press('Escape');

  // Hiding can be undone.
  await dialog.getByRole('button', { name: 'Hide this list' }).click();
  await expect(entry).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(entry).toBeVisible();
  expect(puts.slice(1)).toEqual([{ hidden: true }, { hidden: false }]);
});
