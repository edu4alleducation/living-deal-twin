import { expect, test } from '@playwright/test';

test('the compact masthead shows 知球 branding and the sidebar retains Home navigation', async ({ page }) => {
  await page.goto('/');
  const brand = page.getByRole('main').getByRole('heading', { level: 1, name: '知球' });
  await expect(brand).toBeVisible();
  const home = page.locator('aside a[href="/"]');
  await expect(home).toHaveCount(1);
  const mascot = home.locator('img');
  await expect(mascot).toHaveAttribute('src', '/artwork/navbar-dog-front-144.webp');
  await expect(mascot).toHaveJSProperty('naturalWidth', 144);
  await expect(home).toHaveAttribute('aria-current', 'page');
});
