import { expect, test } from '@playwright/test';

test('direct login defaults to the overview and preserves the compliance destination', async ({ page }) => {
  const response = await page.request.get('/api/v1/auth/feishu/start', { maxRedirects: 0 });
  expect(response.headers().location).toBe('/');
  await page.goto('/sign-in?return_to=%2Fcompliance');
  const start = page.locator('a[href^="/api/v1/auth/feishu/start"]');
  expect(new URL((await start.getAttribute('href'))!, 'http://localhost').searchParams.get('return_to')).toBe('/compliance');
});

test('ordinary sign-in lands on the overview and keeps explicit deep links', async ({ page }) => {
  await page.goto('/sign-in');
  await page.getByRole('link', { name: '继续本地工作区' }).click();
  await expect(page).toHaveURL('/');
  await expect(page.getByRole('heading', { name: '待处理', exact: true })).toBeVisible();
  await page.goto('/sign-in?return_to=%2Fschedule');
  const start = page.locator('a[href^="/api/v1/auth/feishu/start"]');
  expect(new URL((await start.getAttribute('href'))!, 'http://localhost').searchParams.get('return_to')).toBe('/schedule');
});

test('overview attention, calendar and globe reach their own destinations', async ({ page }) => {
  await page.goto('/');
  const attention = page.getByRole('region', { name: '待处理', exact: true });
  const twin = attention.locator('a[href^="/twins/"]').first();
  await expect(twin).toBeVisible();
  const destination = await twin.getAttribute('href');
  await twin.click();
  await expect(page).toHaveURL(destination!);
  await page.goto('/');
  await page.getByRole('link', { name: '查看本周排程' }).click();
  await expect(page).toHaveURL('/schedule');
  await page.goto('/');
  await page.getByRole('link', { name: '查看全球合规' }).click();
  await expect(page).toHaveURL('/compliance');
});

test('recent changes show details in a modal without navigating and restore focus', async ({ page }) => {
  await page.goto('/');
  const changes = page.getByRole('region', { name: '最新变化', exact: true });
  const change = changes.getByRole('button').first();
  await expect(change).toBeVisible();
  await change.click();
  const modal = page.getByRole('dialog');
  await expect(modal).toBeVisible();
  await expect(modal.getByRole('link')).toHaveCount(0);
  await expect(page).toHaveURL('/');
  await page.keyboard.press('Escape');
  await expect(modal).not.toBeVisible();
  await expect(change).toBeFocused();
});

test('recent changes remain loading until their activity reads finish', async ({ page }) => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/v1/deals/*/activity?*', async route => {
    await pending;
    await route.continue();
  });
  await page.goto('/');
  const changes = page.getByRole('region', { name: '最新变化', exact: true });
  try {
    await expect(page.getByRole('region', { name: '待处理', exact: true }).locator('a[href^="/twins/"]').first()).toBeVisible();
    await expect(changes).toHaveAttribute('aria-busy', 'true');
    await expect(changes.getByText('暂无变化', { exact: true })).toHaveCount(0);
  } finally {
    release();
  }
  await expect(changes.getByRole('button').first()).toBeVisible();
});

test('overview remains usable on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '待处理', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: '查看全球合规' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
});

test('calendar shows acceptance and planned freight on the selected Shanghai date', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-11-27T04:00:00Z') });
  await page.route('**/api/v1/delivery/schedule', async route => {
    const response = await route.fetch();
    const schedule = await response.json();
    const order = schedule.orders.find((item: { assignment?: unknown }) => item.assignment);
    expect(order).toBeTruthy();
    order.assignment.mode = 'onsite';
    order.assignment.slot.start = '2026-12-02T05:00:00Z';
    order.assignment.slot.end = '2026-12-02T07:00:00Z';
    order.assignment.freight.departure = '2026-12-02T09:00:00Z';
    order.assignment.freight.label = '优先空运';
    order.record.completion = null;
    order.record.rejected = null;
    order.infeasible_slot = null;
    schedule.orders = [order];
    await route.fulfill({ response, json: schedule });
  });
  await page.goto('/');
  const calendar = page.getByRole('region', { name: '交付排程', exact: true });
  await expect(calendar.getByRole('button', { name: /周五 11\/27/ })).toBeVisible();
  await expect(calendar.locator('[aria-current="date"]')).toContainText('27');
  await calendar.getByRole('button', { name: /周三 12\/02/ }).click();
  await expect(calendar).toContainText('13:00—15:00');
  await expect(calendar).toContainText('17:00');
  await expect(calendar).toContainText('验收');
  await expect(calendar).toContainText('计划发运');
  await expect(calendar.getByRole('link', { name: /现场验收/ })).toHaveCount(1);
  await expect(calendar.getByRole('link', { name: /优先空运/ })).toHaveCount(1);
});

test('a failed schedule read stays visible while the Twin queue remains usable', async ({ page }) => {
  await page.route('**/api/v1/delivery/schedule', route => route.fulfill({ status: 503,
    json: { error: { code: 'provider_unavailable', message: 'Schedule unavailable' } } }));
  await page.goto('/');
  await expect(page.getByText('排程暂时无法读取', { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: '待处理', exact: true }).locator('a[href^="/twins/"]').first()).toBeVisible();
});

test('attention includes a priority Twin returned on a later API page', async ({ page }) => {
  await page.route(/\/api\/v1\/deals(?:\?.*)?$/, async route => {
    const fixtureUrl = new URL(route.request().url());
    fixtureUrl.searchParams.delete('cursor');
    const response = await route.fetch({ url: fixtureUrl.toString() });
    const source = await response.json();
    const later = { ...source.items[0], id: '10000000-0000-4000-8000-000000000099',
      title: '分页后的优先商机', active_jobs: [{ id: 'review-job', kind: 'research', status: 'needs_review' }] };
    const secondPage = new URL(route.request().url()).searchParams.get('cursor') === 'home-next';
    await route.fulfill({ response, json: { items: secondPage ? [later] : source.items,
      next_cursor: secondPage ? null : 'home-next', total: source.items.length + 1 } });
  });
  await page.goto('/');
  const attention = page.getByRole('region', { name: '待处理', exact: true });
  await expect(attention.getByText('分页后的优先商机', { exact: true })).toBeVisible();
  await expect(attention.locator('a[href="/twins/10000000-0000-4000-8000-000000000099"]')).toBeVisible();
});

test('unavailable workflow details show a warning while the Twin links remain usable', async ({ page }) => {
  await page.route('**/api/v1/deals/*/delivery', route => route.fulfill({ status: 503,
    json: { error: { code: 'provider_unavailable', message: 'Delivery unavailable' } } }));
  await page.goto('/');
  const attention = page.getByRole('region', { name: '待处理', exact: true });
  await expect(attention.getByText('部分商机流程暂时无法读取', { exact: true })).toBeVisible();
  await expect(attention.locator('a[href^="/twins/"]').first()).toBeVisible();
});
