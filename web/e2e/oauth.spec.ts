// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect } from '@playwright/test';
import { mockApi, expectNoAxeViolations, expectTargetSizes } from './helpers';

const REQUEST = '6f1c0b4e-58a4-4d6f-9d8e-7a1f2c3b4d5e';

test('a person allows an app what it asks for and the browser goes back to it', async ({
  page,
}, testInfo) => {
  await mockApi(page);
  let answer: unknown = null;
  await page.route(`**/api/oauth/requests/${REQUEST}`, (route) => {
    if (route.request().method() === 'POST') {
      answer = route.request().postDataJSON();
      return route.fulfill({
        json: { redirect_to: 'http://localhost:15173/app-callback?code=c&state=s' },
      });
    }
    return route.fulfill({
      json: {
        id: REQUEST,
        app: {
          id: '01a16900-0000-7000-8000-000000000001',
          name: 'Release board',
          description: 'Posts release notes to your channels.',
          homepage_url: 'https://board.example',
        },
        scopes: ['read', 'write'],
        redirect_origin: 'https://board.example',
        expires_at: '2026-11-17T10:00:00Z',
      },
    });
  });
  await page.route('**/app-callback*', (route) => route.fulfill({ body: 'back at the app' }));
  await page.goto(`/oauth/consent?request=${REQUEST}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'Allow Release board to act for you?',
  );
  await expect(page.getByRole('main')).toContainText(
    'Act as you: send, edit, react and change things',
  );
  await expect(page.getByRole('main')).toContainText('goes back to https://board.example');
  await expectNoAxeViolations(page);
  await expectTargetSizes(page, testInfo, 'main');
  await page.getByRole('button', { name: 'Allow' }).click();
  await expect(page).toHaveURL(/app-callback\?code=c&state=s/);
  expect(answer).toEqual({ approve: true });
});

test('an app that is not registered gets nothing and is not sent anywhere', async ({ page }) => {
  await mockApi(page);
  await page.goto('/oauth/consent?error=bad_redirect');
  await expect(page.getByRole('main')).toContainText("The app's request is not valid");
  await expect(page.getByRole('button', { name: 'Allow' })).toHaveCount(0);
});
