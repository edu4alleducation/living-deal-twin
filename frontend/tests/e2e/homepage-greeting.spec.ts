import { expect, test } from '@playwright/test';
import { homeGreeting } from '../../src/lib/home-overview-data';

for (const [utc, expected] of [
  ['2026-11-26T20:59:00Z', '晚上好，林岚'],
  ['2026-11-26T21:00:00Z', '早上好，林岚'],
  ['2026-11-27T03:59:00Z', '早上好，林岚'],
  ['2026-11-27T04:00:00Z', '下午好，林岚'],
  ['2026-11-27T09:59:00Z', '下午好，林岚'],
  ['2026-11-27T10:00:00Z', '晚上好，林岚'],
]) {
  test(`greeting follows the Shanghai day boundary at ${utc}`, () => {
    expect(homeGreeting(new Date(utc), ' 林岚 ')).toBe(expected);
  });
}

test('greeting remains natural without a display name', () => {
  expect(homeGreeting(new Date('2026-11-27T04:00:00Z'), '')).toBe('下午好');
});

test('the masthead has the greeting on the left and 知球 branding on the right', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-11-27T04:00:00Z') });
  await page.goto('/');
  const greeting = page.getByRole('heading', { name: /下午好/ });
  const brand = page.locator('main header a[aria-label="知球首页"]');
  await expect(greeting).toBeVisible();
  await expect(brand).toHaveText('知球');
  const left = (await greeting.boundingBox())!;
  const right = (await brand.boundingBox())!;
  expect(left.x + left.width).toBeLessThan(right.x);
  const home = page.locator('aside a[href="/"]');
  await expect(home).toHaveCount(1);
  const mascot = home.locator('img');
  await expect(mascot).toHaveAttribute('src', '/artwork/navbar-dog-front-144.webp');
  await expect(mascot).toHaveJSProperty('naturalWidth', 144);
  await expect(home).toHaveAttribute('aria-current', 'page');
});
