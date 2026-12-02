import { expect, test } from '@playwright/test';
import type { AccountDto, SendMessageRequest } from '@maily/shared';

test.use({ serviceWorkers: 'block' });

test.beforeEach(async ({ page }) => {
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      const url = new URL(route.request().url());
      switch (url.pathname) {
        case '/api/auth/config':
          return route.fulfill({ json: { authRequired: false } });
        case '/api/accounts':
          return route.fulfill({
            json: [
              { id: 'test', email: 'sender@example.com', displayName: null, provider: 'imap' },
            ] satisfies AccountDto[],
          });
        case '/api/settings':
        case '/api/settings/server':
          return route.fulfill({ json: {} });
        case '/api/uploads':
          return route.fulfill({
            json: {
              uploadId: 'notes',
              filename: url.searchParams.get('filename'),
              mimeType: 'text/plain',
              sizeBytes: 4,
            },
          });
        case '/api/uploads/notes':
          return route.fulfill({ json: { ok: true } });
        case '/api/accounts/test/send':
          return route.fulfill({ json: { outboxId: 'queued', dueAt: Date.now() + 60_000 } });
        default:
          return route.fulfill({ json: [] });
      }
    },
  );
  await page.goto('/compose');
});

test('collapses extra recipients and restores Bcc and underline after reload', async ({ page }) => {
  await expect(page.getByPlaceholder('Add recipients')).toBeVisible();
  const extra = page.getByRole('button', { name: 'Cc/Bcc' });
  await expect(extra).toHaveAttribute('aria-expanded', 'false');
  await extra.click();
  await page.getByRole('textbox', { name: 'Bcc' }).fill('private@example.com');
  await extra.click();
  await expect(extra).toHaveText('Cc/Bcc (1)');

  await page.getByRole('textbox', { name: 'Subject' }).fill('Notes');
  const body = page.getByRole('textbox', { name: 'Message body' });
  await body.fill('Underlined text');
  await body.press('Control+a');
  await page.getByRole('button', { name: 'Underline' }).click();
  await expect(body.locator('u')).toHaveText('Underlined text');

  await page.locator('input[type=file]').setInputFiles({
    name: 'notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Test'),
  });
  const remove = page.getByRole('button', { name: 'Remove attachment notes.txt' });
  await expect(remove).toBeVisible();
  const deletion = page.waitForRequest(
    (request) => request.url().endsWith('/api/uploads/notes') && request.method() === 'DELETE',
  );
  await remove.click();
  await deletion;
  await expect(remove).toHaveCount(0);

  await expect
    .poll(() =>
      page.evaluate(async (cacheModule) => {
        const { getDraft } = await import(cacheModule);
        const id = sessionStorage.getItem('maily.activeDraft');
        return id && (await getDraft(id));
      }, '/src/db/cache.ts'),
    )
    .toMatchObject({
      bodyHtml: '<u>Underlined text</u>',
      bcc: 'private@example.com',
      uploads: [],
    });
  await page.reload();
  await expect(body.locator('u')).toHaveText('Underlined text');
  await expect(page.getByText('private@example.com', { exact: true })).toBeVisible();

  const sendLater = page.getByRole('button', { name: 'Send later' });
  await sendLater.click();
  await expect(page.getByRole('button', { name: 'Schedule', exact: true })).toBeVisible();
  await sendLater.click();

  const sending = page.waitForRequest((request) =>
    request.url().endsWith('/api/accounts/test/send'),
  );
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const payload = (await sending).postDataJSON() as SendMessageRequest;
  expect(payload).toMatchObject({
    to: [],
    bcc: ['private@example.com'],
    html: '<u>Underlined text</u>',
  });
});

test('keeps the toolbar above an occluded visual viewport while the body scrolls', async ({
  page,
}) => {
  const body = page.getByRole('textbox', { name: 'Message body' });
  await body.fill('A long message.\n'.repeat(100));
  const keyboardHeight = 300;
  const visibleBottom = await page.evaluate((inset) => {
    const viewport = window.visualViewport!;
    const height = window.innerHeight - inset;
    // Model a docked mobile keyboard that resizes the visual viewport only.
    Object.defineProperty(viewport, 'height', { value: height, configurable: true });
    viewport.dispatchEvent(new Event('resize'));
    return height;
  }, keyboardHeight);
  const toolbar = page.getByRole('group', { name: 'Text formatting' });
  const box = (await toolbar.boundingBox())!;
  expect(box.y + box.height).toBeCloseTo(visibleBottom, 0);
  expect(await page.locator('main').evaluate((main) => main.scrollHeight > main.clientHeight)).toBe(
    true,
  );
});
