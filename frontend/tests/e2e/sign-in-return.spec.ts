import { expect, test } from '@playwright/test';

test('sign-in keeps known product/settings destinations and rejects external returns', async ({ page }) => {
  for (const target of ['/knowledge/products/00000000-0000-4000-8000-000000000012', '/settings/team', '/settings/responsibilities', '/settings/rules', '/settings/workspace', '/twins/10000000-0000-4000-8000-000000000001?from_company=00000000-0000-4000-8000-000000000011', 'https://example.com']) {
    await page.goto(`/sign-in?return_to=${encodeURIComponent(target)}`);
    await expect(page.getByLabel('工作邮箱', { exact: true })).toBeVisible();
    await expect(page.getByLabel('密码', { exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: '继续本地工作区' })).toHaveCount(0);
    await expect(page.locator('input[name="return_to"]')).toHaveValue(target.startsWith('https:') ? '/' : target);
  }
});
