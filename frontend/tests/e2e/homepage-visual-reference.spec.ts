import { expect, test } from '@playwright/test';

test.setTimeout(60_000);

test.use({ launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] } });

for (const viewport of [{ width: 1280, height: 646 }, { width: 1468, height: 829 }, { width: 3020, height: 1962 }]) {
  test(`the four-panel composition fits ${viewport.width} × ${viewport.height}`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    await page.goto('/');
    const panels = ['待处理', '交付排程', '最新变化', '市场分布'].map(name => page.getByRole('region', { name, exact: true }));
    for (const panel of panels) await expect(panel).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 });
    await expect(page.locator('[data-home-dog] [data-twin-dog]')).toHaveAttribute('data-state', 'ready', { timeout: 20_000 });
    const boxes = await Promise.all(panels.map(panel => panel.boundingBox()));
    for (const box of boxes) {
      expect(box).not.toBeNull();
      expect(box!.y).toBeGreaterThanOrEqual(0);
      expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);
    }
    expect(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1)).toBeTruthy();
    const [attention, schedule, changes] = boxes.map(box => box!);
    const dog = (await page.locator('[data-home-dog]').boundingBox())!;
    const model = (await page.locator('[data-home-dog] [data-twin-dog]').boundingBox())!;
    expect(model.width).toBeLessThan(dog.width);
    expect(model.x + model.width / 2).toBeCloseTo(dog.x + dog.width / 2, 0);
    expect(model.y + model.height / 2).toBeCloseTo(dog.y + dog.height / 2, 0);
    expect(Math.abs(dog.x + dog.width / 2 - (attention.x + attention.width + schedule.x) / 2)).toBeLessThan(8);
    expect(Math.abs(dog.y + dog.height / 2 - (attention.y + attention.height + changes.y) / 2)).toBeLessThan(8);
    await page.locator('img').evaluateAll(images => Promise.all(images.map(image => (image as HTMLImageElement).decode().catch(() => undefined))));
    await page.screenshot({ path: testInfo.outputPath(`homepage-${viewport.width}.png`), fullPage: true });
  });
}


test('mobile keeps the native dog and every panel readable without horizontal scrolling', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.getByRole('region', { name: '市场分布', exact: true })).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 });
  const dog = page.locator('[data-home-dog] [data-twin-dog]');
  await dog.scrollIntoViewIfNeeded();
  await expect(dog).toHaveAttribute('data-state', 'ready', { timeout: 20_000 });
  const globe = page.getByRole('link', { name: '打开全球合规地图' });
  await globe.scrollIntoViewIfNeeded();
  await globe.locator('img').evaluate((image: HTMLImageElement) => image.decode());
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  await page.screenshot({ path: testInfo.outputPath('homepage-mobile.png'), fullPage: true });
});


test('a populated short desktop keeps all panels in view and longer rows reachable', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 646 });
  await page.clock.setFixedTime(new Date('2026-11-28T09:00:00+08:00'));

  const deals = [
    { title: '杜伊斯堡仓储园消防泵组', company: 'Rheinkai Anlagenbau GmbH', market: 'DE', action: '买方要求现场见证泵组联动，暂不接受视频替代。' },
    { title: 'Valewick Utility Systems Ltd. 工业泵交付', company: 'Valewick Utility Systems Ltd.', market: 'GB', action: '请在飞书补充 P100 工业泵的额定流量、压力要求与最新验收记录。' },
    { title: '鹿特丹码头循环水泵更新', company: 'Rotterdam Terminal', market: 'NL', action: '设备表给出 96 m³/h，技术负责人须确认是单泵还是运行泵组的工作点，并提供能够证明当前使用工况的原始设备表。' },
    { title: '上海采购项目', company: 'Shanghai Process', market: 'China', action: '' },
    { title: '新加坡供水设备升级', company: 'Singapore Waterworks', market: 'SG', action: '' },
  ];
  const ids = deals.map((_, index) => `10000000-0000-4000-8000-${String(index + 2).padStart(12, '0')}`);
  const timestamp = (index: number) => `2026-11-28T0${8 - index}:00:00+08:00`;
  await page.route('**/api/v1/deals?*', async route => {
    const response = await route.fetch();
    const { items: [template] } = await response.json();
    const items = deals.map(({ title, company, market, action }, index) => ({
      ...template,
      id: ids[index],
      title,
      counterparty_name: company,
      updated_at: timestamp(index),
      next_action: action ? template.next_action : null,
      recommendation_state: action ? 'clarify_and_prepare' : 'ready_for_next_step',
      home_context: { buyer_name: company, model: 'HL–F160 / HL–J25', market, action_explanation: action, company_ids: [] },
    }));
    const homeActivity = items.slice(0, 3).map((deal, index) => ({
      dealId: deal.id,
      activity: { id: deal.id, occurred_at: timestamp(index), kind: 'deal.created', actor_kind: 'human', summary: '创建商机', payload: {} },
    }));
    await route.fulfill({ response, json: { items, homeActivity, total: items.length, next_cursor: null } });
  });
  await page.route('**/api/v1/delivery/home-attention?*', route => route.fulfill({
    json: ids.slice(0, 3).map(deal_id => ({ deal_id, phase: 'review', has_order: false, has_quote: false, ready: false })),
  }));
  await page.route('**/api/v1/delivery/schedule', async route => {
    const response = await route.fetch();
    const schedule = await response.json();
    const order = schedule.orders[0];
    const assignment = order.assignment;
    assignment.mode = 'onsite';
    assignment.slot = { ...assignment.slot, start: '2026-12-01T09:00:00+08:00', end: '2026-12-01T11:00:00+08:00' };
    assignment.freight = { ...assignment.freight, label: '优先空运', departure: '2026-12-01T17:00:00+08:00' };
    await route.fulfill({ response, json: schedule });
  });

  await page.goto('/');
  const [attention, schedule, changes, compliance] = ['待处理', '交付排程', '最新变化', '市场分布']
    .map(name => page.getByRole('region', { name, exact: true }));
  for (const panel of [attention, schedule, changes, compliance]) {
    await expect(panel).toHaveAttribute('aria-busy', 'false');
  }
  await expect(attention.locator('a[href^="/twins/"]')).toHaveCount(3);
  await expect(schedule.getByRole('link', { name: /现场验收/ })).toBeInViewport({ ratio: 1 });
  await expect(schedule.getByRole('link', { name: /优先空运/ })).toBeInViewport({ ratio: 1 });
  await expect(changes.getByRole('button', { name: /创建商机/ })).toHaveCount(3);
  await expect(compliance.getByRole('listitem')).toHaveCount(5);
  await expect(compliance.getByRole('listitem').filter({ hasText: '中国大陆' })).toContainText('🇨🇳 中国大陆');
  for (const panel of [attention, schedule, changes, compliance]) {
    await expect(panel).toBeInViewport({ ratio: 1 });
  }
  const dock = page.locator('[data-home-dog]');
  await expect(dock.locator('[data-twin-dog]')).toHaveAttribute('data-state', 'ready');
  const [upper, lower, mascot] = await Promise.all([attention.boundingBox(), changes.boundingBox(), dock.boundingBox()]);
  expect(Math.abs(mascot!.y + mascot!.height / 2 - (upper!.y + upper!.height + lower!.y) / 2)).toBeLessThan(1);
  expect(mascot!.y + mascot!.height / 2).toBeLessThan(370);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(646);
  const globeImage = compliance.locator('img');
  await expect(globeImage).toHaveAttribute('src', '/artwork/home-compliance-globe-480.webp');
  await expect(globeImage).toHaveJSProperty('naturalWidth', 480);
  await page.screenshot({ path: testInfo.outputPath('homepage-populated-1280.png') });

  const lastAttention = attention.getByRole('link', { name: /鹿特丹码头循环水泵更新/ });
  await lastAttention.focus();
  await expect(lastAttention.getByText(deals[2].action, { exact: true })).toBeInViewport({ ratio: 1 });
  await changes.getByRole('button', { name: /鹿特丹码头循环水泵更新/ }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(await page.evaluate(() => scrollY)).toBe(0);
});
