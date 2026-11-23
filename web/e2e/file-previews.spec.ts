// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test, type Page } from '@playwright/test';
import { expectNoAxeViolations, expectTargetSizes, mockApi, mockMessage } from './helpers';

/** A small PDF with one line of text on each page. */
function pdf(lines: string[]): Buffer {
  const objects: string[] = [];
  const kids = lines.map((_, i) => `${4 + i * 2} 0 R`).join(' ');
  objects.push('<< /Type /Catalog /Pages 2 0 R >>');
  objects.push(`<< /Type /Pages /Kids [${kids}] /Count ${lines.length} >>`);
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  lines.forEach((line, i) => {
    const content = `BT /F1 24 Tf 72 720 Td (${line}) Tj ET`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
    );
    objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  });
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

const file = (n: number, name: string, content_type: string, extra = {}) => ({
  id: `01a15e50-f11e-7000-8000-00000000030${n}`,
  name,
  content_type,
  size: 48_000,
  width: null,
  height: null,
  has_thumbnail: false,
  ...extra,
});
const REPORT = file(1, 'report.pdf', 'application/pdf');
const PLAN = file(
  2,
  'plan.docx',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  {
    has_preview: true,
  },
);
const SHEET = file(
  3,
  'sums.xlsx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
);
const CLIP = file(4, 'demo.webm', 'video/webm');
const SONG = file(5, 'theme.mp3', 'audio/mpeg');
const BROKEN = file(6, 'broken.pdf', 'application/pdf');

async function serve(page: Page) {
  const fetched: string[] = [];
  await page.route('**/api/files/*/*', (route) => {
    const url = new URL(route.request().url());
    fetched.push(url.pathname);
    switch (url.pathname) {
      case `/api/files/${REPORT.id}/content`:
        return route.fulfill({
          contentType: 'application/pdf',
          body: pdf(['Quarterly report', 'Second page']),
        });
      case `/api/files/${PLAN.id}/preview`:
        return route.fulfill({ contentType: 'application/pdf', body: pdf(['The plan']) });
      case `/api/files/${BROKEN.id}/content`:
        return route.fulfill({ contentType: 'application/pdf', body: 'not a pdf at all' });
      case `/api/files/${CLIP.id}/content`:
        return; // still loading: the player stays
      default:
        return route.fulfill({ status: 404 });
    }
  });
  return fetched;
}

test('PDFs and converted Office files open in the viewer, media plays in the message', async ({
  page,
}, testInfo) => {
  await mockApi(page, {
    messages: [
      { ...mockMessage(1, 'Files for Friday'), files: [REPORT, PLAN, SHEET, CLIP, SONG, BROKEN] },
    ],
  });
  const fetched = await serve(page);
  await page.goto('/');
  const message = page.getByTestId('message').filter({ hasText: 'Files for Friday' });

  // Video plays in the message; audio the browser cannot load stays a card.
  await expect(message.getByTestId('video')).toBeVisible();
  await expect(message.getByTestId('video')).toHaveAttribute('controls', '');
  await expect(message.getByTestId('audio')).toHaveCount(0);
  await expect(message.getByTestId('file').filter({ hasText: 'theme.mp3' })).toBeVisible();
  // An Office file without a preview is a link, as before.
  await expect(message.getByRole('link', { name: 'sums.xlsx', exact: true })).toBeVisible();
  await expectTargetSizes(page, testInfo);

  // A PDF opens in the app, page after page, its text selectable.
  await message.getByRole('button', { name: 'Open report.pdf' }).click();
  const viewer = page.getByRole('dialog', { name: 'report.pdf' });
  await expect(viewer.getByTestId('pdf-page')).toHaveCount(2);
  await expect(viewer).toContainText('2 pages');
  await expect(viewer.getByRole('group', { name: 'Page 1 of 2' })).toContainText(
    'Quarterly report',
  );
  await expect(viewer.getByRole('link', { name: 'Download' })).toHaveAttribute(
    'href',
    `/api/files/${REPORT.id}/content?download=true`,
  );
  const first = viewer.getByTestId('pdf-page').first();
  const before = (await first.boundingBox())!.width;
  await viewer.getByRole('button', { name: 'Zoom in' }).click();
  await expect(viewer.getByLabel('Zoom', { exact: true })).toHaveText('125%');
  await expect.poll(async () => (await first.boundingBox())!.width).toBeGreaterThan(before);
  await expectTargetSizes(page, testInfo, '[role="dialog"]');
  await expectNoAxeViolations(page);
  await page.keyboard.press('Escape');

  // An Office file shows the PDF the server made of it; download keeps the original.
  await message.getByRole('button', { name: 'Open plan.docx' }).click();
  const plan = page.getByRole('dialog', { name: 'plan.docx' });
  await expect(plan.getByTestId('pdf-page')).toHaveCount(1);
  await expect(plan).toContainText('The plan');
  await expect(plan.getByRole('link', { name: 'Download' })).toHaveAttribute(
    'href',
    `/api/files/${PLAN.id}/content?download=true`,
  );
  expect(fetched).toContain(`/api/files/${PLAN.id}/preview`);
  await page.keyboard.press('Escape');

  // A file pdf.js cannot read says so and points to the download.
  await message.getByRole('button', { name: 'Open broken.pdf' }).click();
  const broken = page.getByRole('dialog', { name: 'broken.pdf' });
  await expect(broken.getByRole('alert')).toContainText('This file cannot be shown.');
  await expect(broken.getByRole('button', { name: 'Zoom in' })).toBeDisabled();
});
