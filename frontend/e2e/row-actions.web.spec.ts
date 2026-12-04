/**
 * The message list's hover actions (read/unread, delete, star) must receive the click.
 *
 * On a mouse, MessageRow swaps the account label + timestamp for the action buttons on
 * hover; both layers share one grid cell. The label fades to opacity 0, and any opacity
 * below 1 creates a stacking context that paints it ABOVE the plain actions layer — so
 * the invisible label swallowed every click, which fell through to the row link and
 * merely opened the message. Trash, read/unread and star all looked dead.
 *
 * jsdom does no painting or hit-testing, so this is only observable in a real engine:
 * each click here is a raw mouse click at the icon's on-screen centre, as a user's is.
 */
import { expect, test, type Page } from '@playwright/test';
import type { RowFixtureLog } from '../src/rendering-fixtures.js';

// Hover actions only exist on a hover-capable fine pointer; the suite default is a phone.
test.use({
  viewport: { width: 1280, height: 800 },
  isMobile: false,
  hasTouch: false,
  deviceScaleFactor: 1,
  userAgent: undefined,
});

const log = (page: Page) => page.evaluate((): RowFixtureLog => window.rowFixtureLog);

/**
 * Read the log once any navigation the click caused has rendered. A router navigation
 * commits a tick after the click, so reading straight away would make "did not open
 * the message" pass vacuously.
 */
async function settledLog(page: Page): Promise<RowFixtureLog> {
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))),
  );
  return log(page);
}

/** Hover the row, then click the centre of the labelled action like a mouse would. */
async function clickAction(page: Page, label: string): Promise<void> {
  const row = page.getByRole('link', { name: /Quarterly report/ });
  await row.hover();
  const action = row.getByRole('button', { name: label, exact: true });
  await expect(action).toBeVisible();
  // Let the opacity swap finish so the check matches what a user sees.
  await expect(action.locator('..')).toHaveCSS('opacity', '1');
  const box = await action.boundingBox();
  if (!box) throw new Error(`${label} has no box`);
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  // The topmost element under the cursor must be the action itself (or its icon).
  const hit = await page.evaluate(
    ({ x, y }) => document.elementFromPoint(x, y)?.closest('[role="button"]')?.ariaLabel ?? null,
    { x, y },
  );
  expect(hit).toBe(label);
  await page.mouse.click(x, y);
}

test.describe('message row hover actions', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/rendering-fixtures/');
    await page.evaluate(() => window.renderRowFixture());
    await page.getByTestId('row-fixture').waitFor();
  });

  test('mark as read fires the toggle, not the row link', async ({ page }) => {
    await clickAction(page, 'Mark as read');
    const { calls, paths } = await settledLog(page);
    expect(calls).toEqual(['read:row-1:true']);
    expect(paths.every((p) => p === '/')).toBe(true);
  });

  test('delete fires delete, not the row link', async ({ page }) => {
    await clickAction(page, 'Delete');
    const { calls, paths } = await settledLog(page);
    expect(calls).toEqual(['delete:row-1']);
    expect(paths.every((p) => p === '/')).toBe(true);
  });

  test('star fires the flag toggle, not the row link', async ({ page }) => {
    await clickAction(page, 'Star');
    const { calls, paths } = await settledLog(page);
    expect(calls).toEqual(['flag:row-1:true']);
    expect(paths.every((p) => p === '/')).toBe(true);
  });

  test('a click on the row body still opens the message', async ({ page }) => {
    // Guards the fix from going too far: only the action cell stops navigation.
    await page.getByText('Numbers attached').click();
    await expect.poll(async () => (await log(page)).paths).toContain('/m/row-1');
    expect((await log(page)).calls).toEqual([]);
  });
});
