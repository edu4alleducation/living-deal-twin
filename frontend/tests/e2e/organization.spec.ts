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
  await expect(page.getByRole('region', { name: '共享验收台' })).toBeVisible();
  await expect(page.getByText('请连接业务服务后查看交付排程。', { exact: true })).toHaveCount(0);
});

test('company markets connect compliance to related companies and deals', async ({ page }) => {
  await page.goto('/compliance');
  const marketList = page.getByRole('region', { name: '公司市场列表' });
  await expect(marketList.getByRole('button', { name: '德国 · 1 家公司 · 2 个未归档商机', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: '查看德国商机 2 笔' }).click();
  const germany = page.getByRole('dialog', { name: '德国的商机' });
  await expect(germany.locator('article')).toHaveCount(2);
  await expect(germany.getByRole('link', { name: 'Müller Industrial GmbH' }).first()).toHaveAttribute('href', `/companies/${company}`);
  await expect(germany.getByRole('link', { name: 'P100 工业泵 · 德国供货合作', exact: true })).toHaveAttribute('href', `/twins/${deal}?from_company=${company}`);
  await germany.getByRole('button', { name: '关闭国家商机列表' }).click();

  await marketList.getByRole('button', { name: '瑞典 · 1 家公司 · 无未归档商机', exact: true }).click();
  await page.getByRole('button', { name: '查看瑞典商机 0 笔' }).click();
  const sweden = page.getByRole('dialog', { name: '瑞典的商机' });
  await expect(sweden.getByText('此市场暂无关联的未归档商机。')).toBeVisible();
  await sweden.getByRole('button', { name: '关闭国家商机列表' }).click();

  await page.getByText('查看标记说明', { exact: true }).click();
  await expect(page.getByText('标记显示公司注册国家或地区。', { exact: true })).toBeVisible();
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
  await expect(page.getByRole('button', { name: '德国 · 1 家公司 · 1 个未归档商机', exact: true })).toHaveAttribute('data-active', 'true');
  await page.getByRole('button', { name: '查看德国商机 1 笔' }).click();
  const germany = page.getByRole('dialog', { name: '德国的商机' });
  await expect(germany.locator('article')).toHaveCount(1);
  await expect(germany.locator(`a[href^="/twins/${deal}?"]`)).toHaveCount(0);
});

test('a relationship read failure is not presented as no active deals', async ({ page }) => {
  await page.route('**/api/v1/compliance/relationships', route => route.fulfill({ status: 503, json: { error: { message: 'Unavailable' } } }));
  await page.goto('/compliance');
  await expect(page.getByRole('button', { name: '查看德国商机 暂不可用' })).toBeVisible();
  await expect(page.getByRole('region', { name: '公司市场列表' }).getByRole('button')).toHaveCount(0);
  await page.getByRole('combobox', { name: '搜索国家或地区' }).fill('法国');
  await page.getByRole('option').filter({ hasText: '法国' }).click();
  await page.getByRole('button', { name: '查看法国商机 暂不可用' }).click();
  const france = page.getByRole('dialog', { name: '法国的商机' });
  await expect(france.getByRole('alert')).toContainText('暂时无法读取公司与商机关联。');
  await expect(france.getByText('此市场暂无关联的未归档商机。')).toHaveCount(0);
});
