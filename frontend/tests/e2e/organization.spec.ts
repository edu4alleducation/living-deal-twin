import { expect, test } from '@playwright/test';

const deal = '10000000-0000-4000-8000-000000000001';
const company = '00000000-0000-4000-8000-000000000011';

test('Twin opened from a company returns to that company', async ({ page }) => {
  await page.goto(`/companies/${company}`);
  await page.locator(`a[href^="/twins/${deal}?"]`).click();
  await expect(page.getByRole('link', { name: '返回公司资料', exact: true })).toHaveAttribute('href', `/companies/${company}`);
  await page.getByRole('link', { name: '返回公司资料', exact: true }).click();
  await expect(page).toHaveURL(`/companies/${company}`);
});

test('Twin ignores an unrelated or external back destination', async ({ page }) => {
  for (const value of ['https://example.com', '00000000-0000-4000-8000-000000000014']) {
    await page.goto(`/twins/${deal}?from_company=${encodeURIComponent(value)}`);
    await expect(page.getByRole('link', { name: '全部商机', exact: true })).toHaveAttribute('href', '/twins');
  }
});

test('Twin has a concise header and explicit risk-check context', async ({ page }) => {
  await page.goto(`/twins/${deal}`);
  await expect(page.getByRole('button', { name: '刷新', exact: true })).toBeVisible();
  await expect(page.getByRole('navigation', { name: '商机详情' })).toBeVisible();
  await page.getByRole('button', { name: '概览', exact: true }).press('Enter');
  await page.getByRole('button', { name: '查看风险', exact: true }).press('Enter');
  await expect(page.getByText('筛查结果仅代表所列来源与查询范围，不等于交易方安全保证。', { exact: true })).toBeVisible();
});

test('Schedule is discoverable in fixture navigation', async ({ page }) => {
  await page.goto('/twins');
  await page.getByRole('link', { name: '交付排程', exact: true }).click();
  await expect(page.getByText('查看验收安排与可用时段。', { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: '共享验收台' })).toBeVisible();
  await expect(page.getByText('请连接业务服务后查看交付排程。', { exact: true })).toHaveCount(0);
});

test('all compliance markets link to the counted active deals', async ({ page }) => {
  await page.goto('/compliance');
  const response = await page.request.get('/api/v1/deals?status=active&limit=1');
  expect(response.ok()).toBeTruthy();
  const { total } = await response.json();
  expect(total).toBeGreaterThan(0);
  await expect(page.getByRole('combobox', { name: '搜索国家或地区' })).toHaveValue('全部市场');
  await page.getByRole('region', { name: '全球市场地球' }).getByRole('link', { name: `查看商机（${total}）`, exact: true }).click();
  await expect(page).toHaveURL('/twins?active=1');
});

test('compliance fills the laptop viewport and scrolls only the results before pagination', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 780 });
  await page.goto('/compliance');
  const globe = page.getByRole('region', { name: '全球市场地球' });
  const library = page.getByRole('region', { name: '合规资料库' });
  const results = page.getByRole('region', { name: '合规资料结果' });
  const pagination = page.getByRole('navigation', { name: '合规资料分页' });
  await expect(pagination.getByText(/^1 \/ \d+$/)).toBeInViewport();
  const [globeBox, libraryBox, pagerBox] = await Promise.all([globe.boundingBox(), library.boundingBox(), pagination.boundingBox()]);
  expect(globeBox!.height).toBeCloseTo(libraryBox!.height, 0);
  expect(libraryBox!.y + libraryBox!.height).toBeGreaterThan(740);
  expect(libraryBox!.y + libraryBox!.height).toBeLessThan(780);
  expect(await results.evaluate(element => element.scrollHeight > element.clientHeight)).toBeTruthy();
  await results.evaluate(element => { element.scrollTop = element.scrollHeight; });
  expect(await pagination.boundingBox()).toEqual(pagerBox);
  await pagination.getByRole('button', { name: '下一页' }).click();
  await expect(pagination.getByText(/^2 \/ \d+$/)).toBeInViewport();
  expect(await results.evaluate(element => element.scrollTop)).toBe(0);
});

test('company markets connect compliance to related companies and deals', async ({ page }) => {
  await page.goto('/compliance');
  const selector = page.getByRole('combobox', { name: '搜索国家或地区' });
  await selector.fill('德国');
  await page.getByRole('option', { name: '德国', exact: true }).click();
  await page.getByRole('link', { name: '查看商机（2）' }).click();
  await expect(page).toHaveURL(/\/twins\?country=DE&active=1$/);
  const country = page.getByRole('combobox', { name: '按国家或地区筛选' });
  await expect(country).toHaveValue('德国');
  await expect(page.getByText('显示 1–2 条，共 2 条')).toBeVisible();
  await country.fill('瑞典');
  await page.getByRole('option', { name: '瑞典', exact: true }).click();
  await expect(page).toHaveURL(/\/twins\?country=SE&active=1$/);
  await expect(page.getByText('还没有匹配的机会')).toBeVisible();
  await page.goto('/compliance');
  await selector.fill('瑞典');
  await page.getByRole('option', { name: '瑞典', exact: true }).click();
  await expect(page.getByRole('link', { name: '查看商机（0）' })).toHaveAttribute('href', '/twins?country=SE&active=1');

});

test('an archived Twin does not count as an active country relationship', async ({ page }) => {
  await page.goto(`/twins/${deal}`);
  const response = await page.request.get(`/api/v1/deals/${deal}`);
  const before = await response.json();
  const session = await (await page.request.get('/api/v1/session')).json();
  const updated = await page.request.patch(`/api/v1/deals/${deal}`, {
    headers: { 'X-CSRF-Token': session.csrf_token, 'Idempotency-Key': crypto.randomUUID() },
    data: { base_revision: before.revision, status: 'archived' },
  });
  expect(updated.ok()).toBeTruthy();
  await page.goto('/compliance');
  await page.getByRole('combobox', { name: '搜索国家或地区' }).fill('德国');
  await page.getByRole('option', { name: '德国', exact: true }).click();
  await page.getByRole('link', { name: '查看商机（1）' }).click();
  await expect(page.getByText('显示 1–1 条，共 1 条')).toBeVisible();
  await expect(page.getByRole('link', { name: 'P100 工业泵 · 德国供货合作', exact: false })).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: '按状态筛选' })).toHaveCount(0);
  const stage = page.getByRole('combobox', { name: '按商业阶段筛选' });
  await stage.click();
  await expect(page.getByRole('option', { name: '售前' })).toHaveCSS('color', 'rgb(247, 206, 120)');
  await expect(page.getByRole('option', { name: '履约中' })).toHaveCSS('color', 'rgb(139, 223, 169)');
  await page.getByRole('option', { name: '已结束' }).click();
  const ended = page.getByRole('link', { name: /P100 工业泵 · 德国供货合作/ });
  await expect(ended.getByText('已结束', { exact: true })).toHaveCSS('color', 'rgb(178, 186, 199)');

});

test('an active Twin count read failure is not presented as no active deals', async ({ page }) => {
  await page.route('**/api/v1/deals?**', route => {
    if (new URL(route.request().url()).searchParams.get('limit') !== '100') return route.continue();
    return route.fulfill({ status: 503, json: { error: { message: 'Unavailable' } } });
  });
  await page.goto('/compliance');
  await page.getByRole('combobox', { name: '搜索国家或地区' }).fill('法国');
  await page.getByRole('option').filter({ hasText: '法国' }).click();
  const link = page.getByRole('link', { name: '查看商机（数量暂不可用）' });
  await expect(link).toHaveAttribute('href', '/twins?country=FR&active=1');
  await link.click();
  await expect(page.getByRole('combobox', { name: '按国家或地区筛选' })).toHaveValue('法国');

});
