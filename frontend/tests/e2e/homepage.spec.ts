import { expect, test } from '@playwright/test';

import { signInWithFixturePassword } from "./fixture-password";

test('direct login defaults to chat and preserves the compliance destination', async ({ page }) => {
  const response = await page.request.get('/api/v1/auth/local/start', { maxRedirects: 0 });
  expect(response.headers().location).toBe('/');
  await page.goto('/sign-in?return_to=%2Fcompliance');
  await signInWithFixturePassword(page, '/compliance');
});

test('ordinary sign-in lands on chat and keeps explicit deep links', async ({ page }) => {
  await page.goto('/sign-in');
  await signInWithFixturePassword(page, '/');
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeVisible();
  await page.goto('/sign-in?return_to=%2Fschedule');
  await signInWithFixturePassword(page, '/schedule');
});

test('the compact navigation still opens the calendar and compliance directly', async ({ page }) => {
  const navigation = page.getByRole('navigation', { name: '主导航' });
  await page.goto('/');
  await navigation.getByRole('link', { name: '交付排程' }).click();
  await expect(page).toHaveURL('/schedule');
  await page.goto('/');
  await navigation.getByRole('link', { name: '全球合规' }).click();
  await expect(page).toHaveURL('/compliance');
});

test('closing the task drawer with Escape restores focus', async ({ page }) => {
  await page.goto('/');
  const toggle = page.getByRole('button', { name: '对话', exact: true });
  await toggle.click();
  const drawer = page.getByRole('dialog', { name: '待办与对话' });
  await expect(drawer).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(drawer).not.toBeVisible();
  await expect(toggle).toBeFocused();
});

test('future delivery waits with a stage badge and completed deals are closed', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-11-27T04:00:00Z') });
  await page.route('**/api/v1/delivery/schedule', async route => {
    const response = await route.fetch();
    const schedule = await response.json();
    const order = schedule.orders.find((item: { assignment?: unknown }) => item.assignment);
    expect(order).toBeTruthy();
    order.assignment.mode = 'onsite';
    order.assignment.slot.start = '2026-12-16T05:00:00Z';
    order.assignment.slot.end = '2026-12-16T07:00:00Z';
    order.assignment.test_end = order.assignment.slot.end;
    order.assignment.lateness_seconds = 0;
    order.assignment.freight.departure = '2026-12-16T09:00:00Z';
    order.assignment.freight.label = '优先空运';
    order.record.completion = null;
    order.record.rejected = null;
    order.infeasible_slot = null;
    schedule.orders = [order];
    await route.fulfill({ response, json: schedule });
  });
  await page.route('**/api/v1/chat/conversations', async route => {
    const response = await route.fetch();
    const chats = await response.json();
    await route.fulfill({ response, json: [...chats, {
      id: '10000000-0000-4000-8000-000000000237',
      deal_id: '10000000-0000-4000-8000-000000000237',
      title: '已签收的测试商机', active: true, closed: true, completed: true, mascot_slot: 4,
    }] });
  });
  await page.goto('/');
  const toggle = page.getByRole('button', { name: '对话', exact: true });
  const count = toggle.locator('#home-task-count');
  await expect(count).toHaveCSS('color', 'rgb(247, 206, 120)');
  const combined = Number(await count.innerText());
  await toggle.click();
  const calendar = page.getByRole('dialog', { name: '待办与对话' });
  await expect(calendar).toContainText('13:00—15:00');
  await expect(calendar).toContainText('17:00');
  await expect(calendar).toContainText('验收');
  await expect(calendar).toContainText('计划发运');
  const delivery = calendar.getByRole('heading', { name: /^需交付/ });
  const deliveryRow = delivery.locator('..').getByRole('button', { name: /现场验收.*已排程.*优先空运.*计划发运/ });
  await expect(deliveryRow).toHaveCount(1);
  await expect(deliveryRow.getByText('交付', { exact: true })).toHaveCSS('color', 'rgb(165, 222, 194)');
  await expect(calendar.getByRole('heading', { name: /^需交付/ })).toHaveText('需交付 1');
  await expect(calendar.getByRole('heading', { name: /^需处理/ })).toHaveText(`需处理 ${combined - 1}`);
  await expect(calendar.getByRole('heading', { name: /^需处理/ })).toHaveCSS('color', 'rgb(237, 244, 255)');
  await expect(calendar.getByRole('button', { name: /展开对话栏|缩小对话栏/ })).toHaveCount(0);
  await expect(calendar.getByText(/^已处理/)).toHaveCount(0);
  await calendar.getByText(/^已结束/).click();
  await expect(calendar.getByRole('button', { name: '已签收的测试商机' })).toBeVisible();

  await page.route('**/api/v1/deals?*', route => route.fulfill({ json: { items: [], next_cursor: null } }));
  await page.reload();
  await expect(count).toHaveText('1');
  await expect(count).toHaveCSS('color', 'rgb(165, 222, 194)');
});

test('a failed schedule read stays visible while the Twin queue remains usable', async ({ page }) => {
  await page.route('**/api/v1/delivery/schedule', route => route.fulfill({ status: 503,
    json: { error: { code: 'provider_unavailable', message: 'Schedule unavailable' } } }));
  await page.goto('/');
  await page.getByRole('button', { name: '对话', exact: true }).click();
  await expect(page.getByText('排程暂时无法读取', { exact: false })).toBeVisible();
  await expect(page.getByRole('dialog').getByRole('listitem').first()).toBeVisible();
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
  await page.getByRole('button', { name: '对话', exact: true }).click();
  const attention = page.getByRole('dialog', { name: '待办与对话' });
  await expect(attention.getByText('分页后的优先商机', { exact: true })).toBeVisible();
  await attention.getByRole('button', { name: /分页后的优先商机/ }).click();
  await expect(page).toHaveURL('/?deal=10000000-0000-4000-8000-000000000099');
});

test('an unavailable deal list shows a warning while saved conversations remain usable', async ({ page }) => {
  await page.route(/\/api\/v1\/deals(?:\?.*)?$/, route => route.fulfill({ status: 503,
    json: { error: { code: 'provider_unavailable', message: 'Delivery unavailable' } } }));
  await page.goto('/');
  await page.getByRole('button', { name: '对话', exact: true }).click();
  const attention = page.getByRole('dialog', { name: '待办与对话' });
  await expect(attention.getByRole('alert').filter({ hasText: '商机暂时无法读取' })).toBeVisible();
  await expect(attention.getByRole('listitem').first()).toBeVisible();
});
