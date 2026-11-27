import { expect, test } from '@playwright/test';

test('homepage detail, workflow, and activity reads share a two-request limit', async ({ page }) => {
  let active = 0;
  let peak = 0;
  let reads = 0;
  await page.route(/\/api\/v1\/deals\/[^/?]+(?:\/(?:activity|delivery))?(?:\?.*)?$/, async route => {
    active++;
    reads++;
    peak = Math.max(peak, active);
    try {
      const response = await route.fetch();
      await new Promise(resolve => setTimeout(resolve, 80));
      await route.fulfill({ response });
    } finally { active--; }
  });
  await page.goto('/');
  for (const name of ['需要你关注', '最新变化', '全球合规']) {
    await expect(page.getByRole('region', { name, exact: true })).toHaveAttribute('aria-busy', 'false');
  }
  expect(reads).toBeGreaterThanOrEqual(6);
  expect(peak).toBeLessThanOrEqual(2);
});

test('a transient workflow read failure is retried before displaying a warning', async ({ page }) => {
  let failed = false;
  await page.route('**/api/v1/deals/*/delivery', async route => {
    if (!failed) {
      failed = true;
      await route.fulfill({ status: 503, json: { error: { code: 'provider_unavailable', message: 'Temporary connection failure' } } });
    } else await route.continue();
  });
  await page.goto('/');
  const attention = page.getByRole('region', { name: '需要你关注', exact: true });
  await expect(attention).toHaveAttribute('aria-busy', 'false');
  expect(failed).toBeTruthy();
  await expect(attention.getByRole('alert')).toHaveCount(0);
  await expect(attention.locator('a[href^="/twins/"]').first()).toBeVisible();
});
