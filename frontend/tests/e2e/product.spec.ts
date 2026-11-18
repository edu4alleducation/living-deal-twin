import { expect, test, type Page } from '@playwright/test';
import type { DealDetail } from '../../src/lib/product-api/types';
const dealId='10000000-0000-4000-8000-000000000001';
async function snapshot(page:Page):Promise<DealDetail> {
  const response=await page.request.get(`/api/v1/deals/${dealId}`);
  expect(response.ok()).toBeTruthy();
  return response.json();
}
test('evidence review updates only the dependent finding and survives navigation',async({page})=>{
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto('/twins');
  await page.locator(`a[href="/twins/${dealId}"]`).click();
  await expect(page.getByRole('heading',{name:'P100 工业泵 · 德国供货合作',exact:true})).toBeVisible();
  const before=await snapshot(page);
  await page.getByRole('button',{name:/^证据\s*\d+$/}).click();
  await page.getByRole('button',{name:/查看来源|来源 \d/}).first().click();
  await expect(page.getByRole('heading',{name:'原文与解释'})).toBeVisible();
  await expect(page.locator('blockquote')).toContainText('P100');
  await expect(page.getByText('中文解释',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'关闭证据',exact:true}).click();
  await page.getByRole('button',{name:/^行动\s*\d+$/}).click();
  const chooser=page.waitForEvent('filechooser');
  await page.getByRole('button',{name:'上传 PDF 证据',exact:true}).click();
  await (await chooser).setFiles({name:'P100-test-report.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4\n% Local synthetic test report\n%%EOF')});
  await expect(page.getByRole('button',{name:'打开复核',exact:true})).toBeVisible({timeout:15000});
  await page.getByRole('button',{name:'查看来源证据',exact:true}).first().click();
  await expect(page.locator('blockquote')).toContainText('108');
  await page.getByRole('button',{name:'关闭证据',exact:true}).click();
  await page.getByRole('button',{name:'打开复核',exact:true}).click();
  await page.getByRole('button',{name:'接受并重新评估',exact:true}).click();
  await expect(page.getByText('版本 3',{exact:true})).toBeVisible({timeout:15000});
  const after=await snapshot(page);
  expect(after.findings.find(f=>f.check_key==='p100_model_test_report')?.status).toBe('met');
  for(const key of ['p100_rated_flow','p100_english_manual','counterparty_screening'])
    expect(after.findings.find(f=>f.check_key===key)).toEqual(before.findings.find(f=>f.check_key===key));
  expect(after.recommendation.state).toBe('clarify_and_prepare');
  expect(after.actions.find(a=>a.resolution_mode==='evidence')?.state).toBe('completed');
  await page.getByRole('button',{name:/^活动\s*\d+$/}).click();
  await expect(page.getByRole('heading',{name:'活动记录',exact:true})).toBeVisible();
  await expect(page.getByText('已接受证据并更新关联判定。',{exact:true})).toBeVisible();
  await page.reload();
  await expect(page.getByText('版本 3',{exact:true})).toBeVisible();
  await page.screenshot({path:'test-results/mvp-twin.png',fullPage:true});
  expect(errors).toEqual([]);
});

test('mobile pages recover from an API error and show empty search and team settings',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  let failOnce=true;
  await page.route(/\/api\/v1\/deals(?:\?.*)?$/, async route=>{
    if(failOnce){failOnce=false;await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:{code:'provider_unavailable',message:'业务服务暂时不可用。',details:{},request_id:'test'}})});}
    else await route.continue();
  });
  await page.goto('/twins');
  await expect(page.getByText('业务服务暂时不可用。',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'重试',exact:true}).click();
  await expect(page.locator(`a[href="/twins/${dealId}"]`)).toBeVisible();
  await page.getByPlaceholder('搜索买方、产品或机会').fill('no-matching-opportunity');
  await expect(page.getByRole('heading',{name:'还没有匹配的机会'})).toBeVisible();
  await page.locator('a[href="/knowledge"]:visible').first().click();
  await expect(page.locator('main')).toContainText('P100');
  await page.getByRole('button', { name: '用户菜单', exact: true }).click();
  await page.getByRole('menuitem', { name: '工作区设置', exact: true }).click();
  await expect(page.locator('main')).toContainText('海外业务协作群');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBeTruthy();
  await page.goto('/sign-in');
  await expect(page.locator('a[href*="/api/v1/auth/feishu/start"]')).toBeVisible();
  await expect(page.getByText(/Try demo|试用演示|评委入口/)).toHaveCount(0);
});

test('extension-injected body attributes do not block Twin navigation', async ({ page }) => {
  const hydrationErrors: string[] = [];
  page.on('console', message => {
    if (message.type() === 'error' && /hydrat|server rendered HTML/i.test(message.text())) hydrationErrors.push(message.text());
  });
  page.on('pageerror', error => hydrationErrors.push(error.message));
  await page.route('**/twins', async route => {
    if (route.request().resourceType() !== 'document') return route.continue();
    const response = await route.fetch();
    // Simulate Grammarly modifying the body before React hydrates.
    const html = (await response.text()).replace(/<body([^>]*)>/, '<body$1 data-new-gr-c-s-check-loaded="14.1348.0" data-gr-ext-installed="">');
    await route.fulfill({ response, body: html });
  });
  await page.goto('/twins');
  await page.locator(`a[href="/twins/${dealId}"]`).click();
  await expect(page.getByRole('heading', { name: 'P100 工业泵 · 德国供货合作', exact: true })).toBeVisible();
  expect(hydrationErrors).toEqual([]);
});


test('companies link to their deals and shared sources without mixing in our manufacturer', async ({ page }) => {
  const companyId = '00000000-0000-4000-8000-000000000011';
  const otherId = '00000000-0000-4000-8000-000000000014';
  await page.goto('/companies');
  await expect(page.getByRole('heading', { name: '公司', exact: true })).toBeVisible();
  await page.locator(`a[href="/companies/${companyId}"]`).click();
  await expect(page.getByRole('heading', { name: 'Müller Industrial GmbH', exact: true })).toBeVisible();
  await expect(page.locator('main')).toContainText('DEMO-DE-001');
  await page.getByRole('button', { name: /^查看来源/ }).first().click();
  await expect(page.getByRole('dialog', { name: '原文与解释' })).toContainText('DEMO-DE-001');
  await page.getByRole('button', { name: '关闭证据', exact: true }).click();
  await page.locator(`a[href="/twins/${dealId}"]`).click();
  await expect(page.getByRole('heading', { name: 'P100 工业泵 · 德国供货合作', exact: true })).toBeVisible();
  await page.locator(`main a[href="/companies/${companyId}"]`).first().click();
  await expect(page.getByRole('heading', { name: 'Müller Industrial GmbH', exact: true })).toBeVisible();

  const first = await page.request.get('/api/v1/companies?limit=1');
  expect(first.ok()).toBeTruthy();
  const batch = await first.json();
  expect(batch.items).toHaveLength(1);
  expect(batch.items[0].id).toBe(companyId);
  expect(batch.next_cursor).toBeTruthy();
  const second = await page.request.get('/api/v1/companies?limit=1&cursor=' + encodeURIComponent(batch.next_cursor));
  expect((await second.json()).items[0].id).toBe(otherId);
  const invalidCursor = await page.request.get('/api/v1/companies?limit=1&q=Nordic&cursor=' + encodeURIComponent(batch.next_cursor));
  expect(invalidCursor.status()).toBe(400);
  const noDeals = await page.request.get('/api/v1/deals?company_id=' + otherId);
  expect((await noDeals.json()).items).toEqual([]);
  const sourceId = '00000000-0000-4000-8000-000000000205';
  const ownSource = await page.request.get(`/api/v1/evidence/${sourceId}?subject_type=company&subject_id=${companyId}`);
  expect(ownSource.ok()).toBeTruthy();
  expect((await ownSource.json()).quote).toContain('DEMO-DE-001');
  const unrelated = await page.request.get(`/api/v1/evidence/${sourceId}?subject_type=company&subject_id=${otherId}`);
  expect(unrelated.status()).toBe(404);
  expect((await page.request.get(`/api/v1/deals/${dealId}/evidence/${sourceId}`)).status()).toBe(404);
  expect((await page.request.get('/api/v1/deals?company_id=')).status()).toBe(422);
  expect((await page.request.get('/api/v1/deals?company_id=invalid-id')).status()).toBe(422);
  const companyList = await (await page.request.get('/api/v1/companies')).json();
  expect(companyList.items.some((c: {id: string}) => c.id === '00000000-0000-4000-8000-000000000010')).toBeFalsy();
  await page.goto('/companies/' + otherId);
  await expect(page.getByRole('heading', { name: 'Nordic Flow Partners', exact: true })).toBeVisible();
  await expect(page.locator('main a[href^="/twins/"]')).toHaveCount(0);
  await page.setViewportSize({width:390,height:844});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBeTruthy();
});

test('local logout and re-entry preserve the workspace without claiming Feishu authentication', async ({ page }) => {
  await page.goto('/twins');
  await expect(page.locator(`a[href="/twins/${dealId}"]`)).toBeVisible();
  const beforeSession = await (await page.request.get('/api/v1/session')).json();
  const deal = await snapshot(page);
  const title = 'P100 工业泵 · 本地保存的商机';
  const saved = await page.request.patch(`/api/v1/deals/${dealId}`, {
    headers: { 'X-CSRF-Token': beforeSession.csrf_token, 'Idempotency-Key': 'local-session-retention' },
    data: { base_revision: deal.revision, title },
  });
  expect(saved.ok()).toBeTruthy();
  await page.getByRole('button', { name: '用户菜单', exact: true }).click();
  await page.getByRole('menuitem', { name: '退出登录', exact: true }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
  expect((await page.request.get('/api/v1/session')).status()).toBe(401);
  await expect(page.getByText('本地样例工作区，未连接真实飞书认证。', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: '继续本地工作区', exact: true }).click();
  await expect(page).toHaveURL(/\/twins$/);
  await expect(page.locator(`a[href="/twins/${dealId}"]`)).toContainText(title);
  const afterSession = await (await page.request.get('/api/v1/session')).json();
  expect(afterSession.workspace.id).toBe(beforeSession.workspace.id);
  expect(afterSession.csrf_token).not.toBe(beforeSession.csrf_token);
  const invalidRedirect = await page.request.get('/api/v1/auth/feishu/start?return_to=//example.com', { maxRedirects: 0 });
  expect(invalidRedirect.status()).toBe(400);
});
