import { expect, test } from '@playwright/test';

test('sign-in keeps known product/settings destinations and rejects external returns', async ({ page }) => {
  for (const target of ['/knowledge/products/00000000-0000-4000-8000-000000000012', '/settings/team', '/settings/responsibilities', '/settings/rules', '/settings/workspace', '/twins/10000000-0000-4000-8000-000000000001?from_company=00000000-0000-4000-8000-000000000011', 'https://example.com']) {
    await page.goto(`/sign-in?return_to=${encodeURIComponent(target)}`);
    const link = page.locator('a[href^="/api/v1/auth/feishu/start"]');
    const href = await link.getAttribute('href');
    expect(new URL(href!, 'http://localhost').searchParams.get('return_to')).toBe(target.startsWith('https:') ? '/twins' : target);
  }
});
