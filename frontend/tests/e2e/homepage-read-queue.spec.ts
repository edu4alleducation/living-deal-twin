import { expect, test } from '@playwright/test';

test('homepage task reads stay bounded and skip dashboard activity', async ({ page }) => {
  let active = 0;
  let peak = 0;
  let reads = 0;
  let activity = 0;
  await page.route(/\/api\/v1\/deals\/[^/?]+(?:\/(?:activity|delivery))?(?:\?.*)?$/, async route => {
    active++;
    reads++;
    if (route.request().url().includes("/activity")) activity++;
    peak = Math.max(peak, active);
    try {
      const response = await route.fetch();
      await new Promise(resolve => setTimeout(resolve, 80));
      await route.fulfill({ response });
    } finally { active--; }
  });
  await page.goto('/');
  await page.getByRole('button', { name: '待办', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('listitem').first()).toBeVisible();
  expect(reads).toBeGreaterThanOrEqual(2);
  expect(activity).toBe(0);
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
  await page.getByRole('button', { name: '待办', exact: true }).click();
  const attention = page.getByRole('dialog', { name: '待办与对话' });
  await expect(attention.getByRole('listitem').first()).toBeVisible();
  expect(failed).toBeTruthy();
  await expect(attention.getByRole('alert')).toHaveCount(0);
});
