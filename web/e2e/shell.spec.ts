// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from '@playwright/test';
import { GENERAL, mockApi, mockMessage, trackExternalRequests } from './helpers';

// The app needs a session and the chat API; the chat server is not running in these tests.
test.beforeEach(async ({ page }) => {
  await mockApi(page);
});

test('no requests leave our origin (no CDN, fonts or telemetry)', async ({ page }) => {
  const external = trackExternalRequests(page);
  await page.goto('/');
  await page.getByRole('heading', { level: 1 }).waitFor();
  await page.goto('/dev/gallery');
  await page.getByRole('heading', { level: 1 }).waitFor();
  await page.waitForLoadState('networkidle');
  expect(external).toEqual([]);
});

test('fonts are served locally', async ({ page }) => {
  const fonts: string[] = [];
  page.on('response', (r) => {
    if (r.request().resourceType() === 'font') fonts.push(r.url());
  });
  await page.goto('/');
  await page.getByRole('heading', { level: 1 }).waitFor();
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.fonts.check('16px "Schibsted Grotesk Variable"'))).toBe(
    true,
  );
  for (const f of fonts) expect(new URL(f).hostname).toBe('127.0.0.1');
});

test.describe('appearance', () => {
  test.skip(({ isMobile }) => isMobile, 'Settings is on the desktop rail');

  /** Opens a tab of Settings (from the rail). */
  const openSettings = async (page: import('@playwright/test').Page, tab: string) => {
    await page
      .getByRole('navigation', { name: 'Workspaces' })
      .getByRole('button', { name: 'Settings' })
      .click();
    await page.getByRole('tab', { name: tab }).click();
  };

  test('theme and density switch and persist', async ({ page }) => {
    await page.goto('/');
    const html = page.locator('html');
    await openSettings(page, 'Appearance');
    await page.getByRole('combobox', { name: 'Light or dark' }).selectOption('dark');
    await expect(html).toHaveAttribute('data-theme', 'dark');
    await page.getByRole('combobox', { name: 'Density' }).selectOption('comfortable');
    await expect(html).toHaveAttribute('data-density', 'comfortable');
    await page.reload();
    await expect(html).toHaveAttribute('data-theme', 'dark');
    await expect(html).toHaveAttribute('data-density', 'comfortable');

    await openSettings(page, 'Appearance');
    await page.getByRole('combobox', { name: 'Light or dark' }).selectOption('system');
    await page.emulateMedia({ colorScheme: 'light' });
    await expect(html).toHaveAttribute('data-theme', 'light');
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(html).toHaveAttribute('data-theme', 'dark');
  });

  test('comfortable density gives messages and channels more room', async ({ page }) => {
    await mockApi(page, { messages: [mockMessage(1, 'Hello'), mockMessage(2, 'Again')] });
    await page.goto(`/c/${GENERAL.id}`);
    const message = page.getByTestId('message').last();
    const channel = page.locator(`a[href="/c/${GENERAL.id}"]`).first();
    await message.waitFor();
    const heights = async () => ({
      message: (await message.boundingBox())!.height,
      channel: (await channel.boundingBox())!.height,
    });
    const compact = await heights();
    await openSettings(page, 'Appearance');
    await page.getByRole('combobox', { name: 'Density' }).selectOption('comfortable');
    await page.keyboard.press('Escape');
    await expect(page.locator('html')).toHaveAttribute('data-density', 'comfortable');
    await expect
      .poll(async () => (await heights()).message)
      .toBeGreaterThanOrEqual(compact.message + 8);
    expect((await heights()).channel).toBeGreaterThanOrEqual(compact.channel + 8);
  });

  test('language switches to Turkish', async ({ page }) => {
    await page.goto('/');
    await openSettings(page, 'Language');
    await page.getByRole('combobox', { name: 'Language' }).selectOption('tr');
    await expect(page.locator('html')).toHaveAttribute('lang', 'tr');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('navigation', { name: 'Çalışma alanları' })).toBeVisible();
  });

  test('details panel opens and closes without dragging', async ({ page }) => {
    await page.goto('/');
    const toggle = page.getByRole('button', { name: 'Channel details', exact: true });
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    const main = page.getByRole('main');
    const before = (await main.boundingBox())!.width;
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByRole('complementary')).toBeHidden();
    await expect.poll(async () => (await main.boundingBox())!.width).toBeGreaterThan(before + 100);
    await toggle.click();
    await expect(page.getByRole('complementary')).toBeVisible();
    await expect.poll(async () => (await main.boundingBox())!.width).toBeLessThan(before + 5);
  });
});

test('a view across channels opened in a tablet-wide window leaves no empty panel', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'phones show one panel at a time');
  // An iPad held upright: the desktop layout, with little room to spare.
  await page.setViewportSize({ width: 810, height: 1080 });
  await page.route(/\/api\/calendar\?/, (route) => route.fulfill({ json: { items: [] } }));
  await page.goto('/calendar');
  await expect(page.getByRole('heading', { name: 'Calendar', level: 1 })).toBeVisible();
  const width = (id: string) =>
    page.getByTestId(id).evaluate((el) => el.getBoundingClientRect().width);
  await expect.poll(() => width('details')).toBe(0);
  expect(await width('main')).toBeGreaterThanOrEqual(360);
});

test('unknown route shows a not-found state', async ({ page }) => {
  await page.goto('/does-not-exist');
  await expect(page.getByRole('status')).toContainText("This page doesn't exist.");
});

test('brand icons and manifest are served from our origin', async ({ page, request }) => {
  await page.goto('/');
  const icons = await page
    .locator('link[rel="icon"], link[rel="apple-touch-icon"]')
    .evaluateAll((links) => links.map((l) => (l as HTMLLinkElement).getAttribute('href')));
  expect(icons).toEqual(
    expect.arrayContaining([
      '/favicon.ico',
      '/favicon.svg',
      '/favicon-dark.svg',
      '/apple-touch-icon.png',
    ]),
  );
  const manifest = await (await request.get('/manifest.webmanifest')).json();
  expect(manifest).toMatchObject({
    name: 'Cenacle',
    theme_color: '#161616',
    background_color: '#161616',
  });
  for (const href of [...icons, ...manifest.icons.map((i: { src: string }) => i.src)]) {
    const res = await request.get(href!);
    expect(res.status(), href!).toBe(200);
  }
});

test('the favicon follows the system theme', async ({ page, browserName }) => {
  // Firefox and WebKit do not pass an emulated colour scheme into SVG images
  // drawn on a canvas, which is how this test reads the icon.
  test.skip(browserName !== 'chromium', 'reads the icon through a canvas (Chromium)');
  // Samples the arch stroke of /favicon.svg drawn at 64 px.
  const archColor = async () =>
    page.evaluate(async () => {
      const img = new Image(64, 64);
      img.src = `/favicon.svg?t=${Math.random()}`;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 64;
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(img, 0, 0, 64, 64);
      // Left leg of the arch: x = 10, y = 32 in the 2.25..45.75 viewBox.
      const [r, g, b] = ctx.getImageData(11, 43, 1, 1).data;
      return [r, g, b];
    });
  await page.goto('/');
  await page.emulateMedia({ colorScheme: 'light' });
  expect(await archColor()).toEqual([0x1a, 0x1a, 0x1a]); // logo ink
  await page.emulateMedia({ colorScheme: 'dark' });
  expect(await archColor()).toEqual([0xf2, 0xf2, 0xf2]); // logo ink on dark
});
