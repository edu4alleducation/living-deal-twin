import { expect, test } from '@playwright/test';

test.use({ launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] } });

test('the same 3D dog looks across the page without changing position or rendering while idle', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/');
  const dog = page.locator('[data-home-dog] [data-twin-dog]');
  await expect(dog).toHaveAttribute('data-state', 'ready', { timeout: 20_000 });
  const box = (await dog.boundingBox())!;
  const yaw = () => dog.getAttribute('data-yaw').then(Number);
  const frames = () => dog.getAttribute('data-render-count').then(Number);
  await page.mouse.move(100, 150);
  await expect.poll(yaw).toBeGreaterThan(0.2);
  await page.mouse.move(1200, 600);
  await expect.poll(yaw).toBeLessThan(-0.2);
  const pitch = () => dog.getAttribute('data-pitch').then(Number);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await expect.poll(pitch).toBeCloseTo(-0.05, 1);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height);
  await expect.poll(pitch).toBeGreaterThan(0.25);
  const moved = (await dog.boundingBox())!;
  expect(moved.x).toBeCloseTo(box.x, 1);
  expect(moved.y).toBeCloseTo(box.y, 1);
  await expect.poll(() => dog.getAttribute('data-pending-frame')).toBe('0');
  const settled = await frames();
  await page.waitForTimeout(250);
  expect(await frames()).toBe(settled);
  await page.getByRole('region', { name: '待处理', exact: true }).locator('a[href^="/twins/"]').first().click();
  await expect(page).toHaveURL(/\/twins\//);
});

test('reduced motion keeps the centre dog resting and the four panels usable', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  const dog = page.locator('[data-home-dog] [data-twin-dog]');
  await expect(dog).toHaveAttribute('data-state', 'ready', { timeout: 20_000 });
  const before = await dog.getAttribute('data-yaw');
  await page.mouse.move(1200, 500);
  await page.mouse.move(100, 100);
  expect(await dog.getAttribute('data-yaw')).toBe(before);
  await expect(page.getByRole('region', { name: '待处理', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: '市场分布', exact: true })).toBeVisible();
});
