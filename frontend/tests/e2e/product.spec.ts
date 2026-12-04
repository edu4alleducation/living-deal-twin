import { expect, test, type Page } from '@playwright/test';
import type { DealDetail, Evidence, Knowledge } from '../../src/lib/product-api/types';
const dealId='10000000-0000-4000-8000-000000000001';
const dealDetailRoute = (url: URL) => url.pathname === `/api/v1/deals/${dealId}`;

async function openTwinEvidence(page: Page) {
  const archive = page.getByRole('region', { name: /^证据档案/ });
  const response = await page.request.get(`/api/v1/deals/${dealId}`);
  expect(response.ok()).toBeTruthy();
  const deal = await response.json() as DealDetail;
  const requirement = deal.requirements.find(item => item.rule_type === 'minimum_flow')
    ?? deal.requirements.find(item => item.clause_evidence_id);
  const evidenceId = requirement?.clause_evidence_id;
  expect(evidenceId).toBeTruthy();
  const evidenceResponse = await page.request.get(`/api/v1/deals/${dealId}/evidence/${evidenceId}`);
  expect(evidenceResponse.ok()).toBeTruthy();
  const evidence = await evidenceResponse.json() as Evidence;
  const document = deal.documents.find(item => [
    item.id,
    item.latest_version.id,
    item.latest_version.source_snapshot_id,
  ].includes(evidenceId ?? '') || item.latest_version.id === evidence.document_version_id
    || item.latest_version.source_snapshot_id === evidence.provenance.source_snapshot_id);
  const sourceUrl = evidence.provenance.source_url?.replace(/#.*$/, '') || undefined;
  const sourceKey = document
    ? `document:${document.id}`
    : sourceUrl
      ? `url:${sourceUrl}`
      : evidence.provenance.external_id
        ? `source:${evidence.provenance.source_system}:${evidence.provenance.external_id}`
        : `evidence:${evidenceId}`;
  const source = archive.locator(`[data-panel-item][data-source-key="${sourceKey}"]`);
  await expect(source).toHaveCount(1);
  await expect(source).toContainText(/买方要求/);
  await source.locator('[data-panel-toggle]').click();
  const sourceAction = source.getByRole('button', { name: /^查看原文(?: · 第 \d+ 页)?$/ });
  await expect(sourceAction).toHaveCount(1);
  await sourceAction.click();
}

async function snapshot(page:Page):Promise<DealDetail> {
  const response=await page.request.get(`/api/v1/deals/${dealId}`);
  expect(response.ok()).toBeTruthy();
  return response.json();
}
test('evidence review updates only the dependent finding and survives navigation',async({page})=>{
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto('/twins');
  await page.locator(`a[href="/twins/${dealId}"]`).click();
  await expect(page.getByRole('heading',{name:'P100 工业泵 · 德国供货合作',exact:true})).toBeVisible();
  const before=await snapshot(page);
  await page.getByRole('button', { name: '概览', exact: true }).click();
  await page.getByRole('button',{name:'查看证据',exact:true}).click();
  await openTwinEvidence(page);
  const evidenceDialog = page.getByRole('dialog', { name: '来源原文' });
  await expect(evidenceDialog).toBeVisible();
  await expect(evidenceDialog.locator('blockquote')).toContainText('P100');
  await expect(evidenceDialog.getByText(/中文解释|中文释义|定位待验证|定位已验证/)).toHaveCount(0);
  await page.getByRole('button',{name:'关闭证据',exact:true}).click();
  await page.getByRole('button',{name:'查看产品适配判断',exact:true}).click();
  const reportRow = page.locator('[data-requirement-id]').filter({ hasText: '提供 P100 型号专项测试报告' });
  await reportRow.locator('[data-panel-toggle]').click();
  const chooser=page.waitForEvent('filechooser');
  await reportRow.getByRole('button',{name:'补充报告',exact:true}).click();
  await (await chooser).setFiles({name:'P100-test-report.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4\n% Local synthetic test report\n%%EOF')});
  await expect(page.getByRole('button',{name:'打开复核',exact:true})).toBeVisible({timeout:15000});
  await page.getByRole('button',{name:'查看来源证据',exact:true}).first().click();
  await expect(page.getByRole('dialog', { name: '来源原文' }).locator('blockquote')).toContainText('108');
  await page.getByRole('button',{name:'关闭证据',exact:true}).click();
  await page.getByRole('button',{name:'打开复核',exact:true}).click();
  await page.getByRole('button',{name:'接受并重新评估',exact:true}).click();
  await expect.poll(async () => (await snapshot(page)).revision, { timeout: 15000 }).toBe(before.revision + 1);
  await expect(page.getByRole('heading',{name:'复核提取结果',exact:true})).toHaveCount(0);
  const after=await snapshot(page);
  expect(after.findings.find(f=>f.check_key==='p100_model_test_report')?.status).toBe('met');
  for(const key of ['p100_rated_flow','p100_english_manual','counterparty_screening'])
    expect(after.findings.find(f=>f.check_key===key)).toEqual(before.findings.find(f=>f.check_key===key));
  expect(after.recommendation.state).toBe('clarify_and_prepare');
  expect(after.actions.find(a=>a.resolution_mode==='evidence')?.state).toBe('completed');
  await page.getByRole('button',{name:'商机进展',exact:true}).click();
  await expect(page.getByRole('list', { name: '时间日志', exact: true }).getByText('已接受证据并更新关联判定。',{exact:true})).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'P100 工业泵 · 德国供货合作', exact: true })).toBeVisible();
  expect((await snapshot(page)).revision).toBe(after.revision);
  await page.screenshot({ animations: 'disabled',path:'test-results/mvp-twin.png',fullPage:true});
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
  await page.getByRole('link', { name: '查看连接', exact: true }).click();
  await expect(page.locator('main')).toContainText('海外业务协作群');
  await expect(page.locator('.product-theme')).toHaveCount(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBeTruthy();
  await page.goto('/sign-in');
  await expect(page.locator('a[href*="/api/v1/auth/local/start"]')).toBeVisible();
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
  await expect(page.getByRole('heading', { name: '业务伙伴', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Müller Industrial GmbH', exact: true }).click();
  const partner = page.getByRole('dialog', { name: 'Müller Industrial GmbH', exact: true });
  await expect(partner).toContainText('DEMO-DE-001');
  const source = partner.getByRole('button', { name: /^查看来源/ }).first();
  await source.click();
  const evidence = page.getByRole('dialog', { name: '原文与解释' });
  await expect(evidence).toContainText('DEMO-DE-001');
  await page.keyboard.press('Escape');
  await expect(evidence).toBeHidden();
  await expect(partner).toBeVisible();
  await expect(source).toBeFocused();
  await partner.locator(`a[href^="/twins/${dealId}?"]`).click();
  await expect(page.getByRole('heading', { name: 'P100 工业泵 · 德国供货合作', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '概览', exact: true }).click();
  const twinUrl = page.url();
  await page.getByRole('button', { name: '查看交易方资料', exact: true }).click();
  const twinCompany = page.getByRole('dialog', { name: 'Müller Industrial GmbH', exact: true });
  await expect(twinCompany).toBeVisible();
  await expect(twinCompany.getByRole('heading', { name: 'Müller Industrial GmbH', exact: true })).toBeVisible();
  await expect(page).toHaveURL(twinUrl);
  await page.keyboard.press('Escape');
  await expect(twinCompany).toBeHidden();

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
  const localEntry = page.getByRole('link', { name: '继续本地工作区', exact: true });
  const fixtureReentry = page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/auth/local/start');
  await localEntry.click();
  expect((await fixtureReentry).headers()['x-data-source']).toBe('fixtures');
  await expect(page).toHaveURL('/');
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '商机分身' }).click();
  await expect(page.locator(`a[href="/twins/${dealId}"]`)).toContainText(title);
  const afterSession = await (await page.request.get('/api/v1/session')).json();
  expect(afterSession.workspace.id).toBe(beforeSession.workspace.id);
  expect(afterSession.csrf_token).not.toBe(beforeSession.csrf_token);
  const invalidRedirect = await page.request.get('/api/v1/auth/local/start?return_to=//example.com', { maxRedirects: 0 });
  expect(invalidRedirect.status()).toBe(400);
});

test('the Twin keeps assessment, risk, compliance, and company details in one workspace', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1680, height: 960 });
  await page.goto(`/twins/${dealId}?panel=requirements`);
  await page.getByRole('button', { name: '概览', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'P100 工业泵 · 德国供货合作', exact: true })).toBeVisible();
  const mascot = page.locator('[data-twin-dog]');
  await expect(mascot).toBeVisible();
  const panel = page.getByRole('region', { name: '所选商机详情' });
  const product = page.getByRole('button', { name: '查看产品适配判断', exact: true });
  await expect(product).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.getByRole('heading', { name: '产品适配' })).toBeVisible();
  const requirementList = panel.locator('[data-panel-list="requirements"]');
  await expect(panel.getByText('我方可提供', { exact: true })).toHaveCount(1);
  await expect(panel.getByText('已有证据支持', { exact: true })).toHaveCount(2);
  await expect(panel.locator('dt:visible').filter({ hasText: '买方要求' })).toHaveCount(0);
  const pendingRequirement = requirementList.locator('[data-requirement-id]').filter({ hasText: '提供 P100 型号专项测试报告' });
  await expect(pendingRequirement).toHaveCount(1);
  await expect(pendingRequirement).toHaveAttribute('data-supported', 'false');
  await expect(requirementList.locator('[data-requirement-id]').filter({ hasText: '流量达到 100 m³/h' })).toHaveAttribute('data-supported', 'true');
  await expect(requirementList.locator('[data-requirement-id]').filter({ hasText: '提供英文安装手册' })).toHaveAttribute('data-supported', 'true');
  const graph = page.getByRole('group', { name: '商机分身关联图' });
  const cards = graph.locator('[data-node]');
  await expect(cards).toHaveCount(4);
  const graphBox = (await graph.boundingBox())!;
  const panelBox = (await panel.boundingBox())!;
  expect(panelBox.x).toBeGreaterThanOrEqual(graphBox.x + graphBox.width);
  expect(panelBox.width).toBeGreaterThan(graphBox.width);
  await expect(panel.getByText('已有结果', { exact: true })).toBeHidden();
  await page.screenshot({ animations: 'disabled', path: 'test-results/twin-visual-desktop.png', fullPage: true });
  const flowRow = requirementList.locator('[data-requirement-id]').filter({ hasText: '流量达到 100 m³/h' });
  await flowRow.locator('[data-panel-toggle]').click();
  await expect(flowRow.getByText('现有报告实测', { exact: true })).toBeVisible();
  await expect(flowRow.getByText('110 m3/h', { exact: true })).toBeVisible();

  const twinUrl = page.url();
  await page.getByRole('button', { name: '查看交易方资料', exact: true }).click();
  const twinCompany = page.getByRole('dialog', { name: 'Müller Industrial GmbH', exact: true });
  await expect(twinCompany).toBeVisible();
  await expect(twinCompany.getByRole('heading', { name: 'Müller Industrial GmbH', exact: true })).toBeVisible();
  await expect(page).toHaveURL(twinUrl);
  await page.keyboard.press('Escape');
  await expect(twinCompany).toBeHidden();
  await expect(panel.getByRole('heading', { name: '产品适配', exact: true })).toBeVisible();
  await expect(page.getByText('查看 AI 建议', { exact: true })).toHaveCount(0);
  await graph.getByRole('button', { name: '查看合规', exact: true }).click();
  await expect(panel.getByRole('heading', { name: '合规', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '查看风险', exact: true }).click();
  await expect(panel.getByRole('heading', { name: '风险' })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await product.click();
  await expect(panel.getByRole('heading', { name: '产品适配' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBeTruthy();
  await page.evaluate(() => window.scrollTo({top:0,behavior:'instant'}));
  await page.screenshot({ animations: 'disabled', path: 'test-results/twin-visual-mobile.png', fullPage: true });
  await page.getByRole('button', { name: '查看证据', exact: true }).click();
  await expect(panel.getByRole('heading', { name: '证据档案' })).toBeVisible();
  await panel.scrollIntoViewIfNeeded();
  await expect(panel).toBeInViewport();
  await page.goto(`/twins/${dealId}?finding=p100_model_test_report`);
  await expect(panel.getByRole('heading', { name: '产品适配' })).toBeVisible();
  await expect(panel.getByRole('button', { name: /P100 型号专项测试报告/ })).toHaveAttribute('aria-expanded', 'true');
});

test('pending buyer clearance offers a localized copyable email', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/twins');
  const deal = await snapshot(page);
  let clearance: DealDetail['findings'][number] = {
    ...deal.findings[0],
    requirement_id: null,
    check_key: 'market_import_clearance',
    kind: 'buyer_import_clearance',
    status: 'unresolved',
    freshness: 'current',
    is_current: true,
    explanation: '待买方确认进口申报主体及 EORI。',
  };
  await page.route(dealDetailRoute, route => route.fulfill({
    json: {
      ...deal,
      opportunity: { ...deal.opportunity, market: 'Germany' },
      findings: [clearance],
    },
  }));
  const link = `/twins/${dealId}?finding=market_import_clearance`;
  await page.goto(link);
  const compliance = page.getByRole('region', { name: '合规', exact: true });
  const buyerRow = compliance.locator(`[data-finding-id="${clearance.id}"]`);
  const buyerToggle = buyerRow.locator('[data-panel-toggle]');
  if (await buyerToggle.getAttribute('aria-expanded') !== 'true') await buyerToggle.click();
  await compliance.getByText('起草邮件向买方索取', { exact: true }).click();
  const language = compliance.getByLabel('邮件语言');
  await expect(language).toHaveText('Deutsch');
  await expect(compliance.getByText(/EORI-Nummer, die für diese Einfuhranmeldung/)).toBeVisible();
  await language.click();
  await compliance.getByRole('option', { name: 'English', exact: true }).click();
  await expect(compliance.getByText(/full legal name of the company acting as the customs declarant/)).toBeVisible();
  await compliance.getByRole('button', { name: '复制邮件', exact: true }).click();
  await expect(compliance.getByRole('status')).toHaveText('已复制邮件');
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain('Subject: Import clearance details');
  expect(copied).toContain('EORI number');
  expect(copied).toContain(deal.manufacturer.legal_name);

  clearance = { ...clearance, status: 'met', explanation: '进口申报主体与 EORI 已确认。' };
  await page.reload();
  const confirmedRow = compliance.locator(`[data-finding-id="${clearance.id}"]`);
  await expect(confirmedRow).toHaveAttribute('data-state', 'clear');
  await expect(confirmedRow).toContainText('已确认');
  await expect(compliance.getByText('起草邮件向买方索取')).toHaveCount(0);
  clearance = { ...clearance, kind: 'seller_import_clearance', status: 'unresolved', explanation: '请我方补充进口申报主体及 EORI。' };
  await page.reload();
  const unresolvedRow = compliance.locator(`[data-finding-id="${clearance.id}"]`);
  await expect(unresolvedRow).toHaveAttribute('data-state', 'needs_info');
  await expect(compliance.getByText('起草邮件向买方索取')).toHaveCount(0);
});

test('background market research is accessible in evidence and stays out of compliance', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/twins');
  const deal = await snapshot(page);
  const marketSource = deal.findings.find((finding) => finding.check_key === 'market_product_compliance')!;
  expect(marketSource.evidence_ids?.length).toBeGreaterThan(0);
  await page.route(dealDetailRoute, route => route.fulfill({
    json: {
      ...deal,
      findings: [{
        ...marketSource,
        check_key: 'market_research_context',
        requirement_id: null,
        status: 'not_applicable',
        explanation: '市场研究来源供背景参考。',
      }],
    },
  }));

  await page.goto(`/twins/${dealId}?finding=market_research_context`);
  const evidence = page.getByRole('region', { name: /^证据档案/ });
  const sourceId = marketSource.evidence_ids?.[0];
  expect(sourceId).toBeTruthy();
  const sourceEvidenceResponse = await page.request.get(`/api/v1/deals/${dealId}/evidence/${sourceId}`);
  expect(sourceEvidenceResponse.ok()).toBeTruthy();
  const sourceEvidence = await sourceEvidenceResponse.json() as Evidence;
  const sourceDocument = deal.documents.find(document => [
    document.id,
    document.latest_version.id,
    document.latest_version.source_snapshot_id,
  ].includes(sourceId ?? '') || document.latest_version.id === sourceEvidence.document_version_id
    || document.latest_version.source_snapshot_id === sourceEvidence.provenance.source_snapshot_id);
  const sourceUrl = sourceEvidence.provenance.source_url?.replace(/#.*$/, '') || undefined;
  const sourceKey = sourceDocument
    ? `document:${sourceDocument.id}`
    : sourceUrl
      ? `url:${sourceUrl}`
      : sourceEvidence.provenance.external_id
        ? `source:${sourceEvidence.provenance.source_system}:${sourceEvidence.provenance.external_id}`
        : `evidence:${sourceId}`;
  const research = evidence.locator(`[data-panel-item][data-source-key="${sourceKey}"]`);
  await expect(research).toHaveCount(1);
  await research.locator('[data-panel-toggle]').click();
  const researchAction = research.getByRole('button', { name: /^查看原文(?: · 第 \d+ 页)?$/ });
  await expect(researchAction).toHaveCount(1);
  await researchAction.click();
  await expect(page.getByRole('dialog', { name: '来源原文' })).toBeVisible();
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: '查看合规', exact: true }).click();
  const compliance = page.getByRole('region', { name: '合规', exact: true });
  await expect(compliance.getByRole('heading', { name: '需关注', exact: true })).toBeVisible();
  await expect(compliance.locator('[data-finding-id]')).toHaveCount(0);
  await expect(compliance.getByText(/其他合规记录|市场合规调研/)).toHaveCount(0);
});

test('the risk panel identifies demo records and brands the Zhihu news receipt', async ({ page }) => {
  await page.goto('/twins');
  const deal = await snapshot(page);
  const template = deal.findings.find((finding) => finding.evidence_ids?.length)!;
  const evidenceId = template.evidence_ids![0];
  await page.route(dealDetailRoute, route => route.fulfill({
    json: {
      ...deal,
      findings: ['hualan_elbe_demo_profile', 'counterparty_identity', 'adverse_news', 'people_adverse_news', 'counterparty_screening', 'counterparty_person_screening'].map((key) => ({
        ...template,
        id: crypto.randomUUID(),
        check_key: key,
        requirement_id: null,
        status: 'met',
        zhihu_search_evidence_id: key === 'adverse_news' ? evidenceId : null,
      })),
    },
  }));
  await page.goto(`/twins/${dealId}?finding=adverse_news`);
  const risk = page.getByRole('region', { name: '风险', exact: true });
  await expect(risk.getByRole('heading', { name: '未发现问题', exact: true })).toBeVisible();
  const buyerFile = risk.locator('[data-finding-id]').filter({ hasText: '买方档案' });
  await expect(buyerFile).toHaveCount(1);
  await expect(buyerFile).toHaveAttribute('data-state', 'clear');
  await buyerFile.locator('[data-panel-toggle]').click();
  await expect(buyerFile).toContainText(template.explanation);
  const news = risk.getByRole('button', { name: /知乎负面新闻 · 买方企业/ });
  await expect(risk.getByRole('button', { name: /知乎负面新闻 · 买方联系人/ })).toBeVisible();
  await expect(risk.getByRole('button', { name: /OpenSanctions 筛查 · 买方企业/ })).toBeVisible();
  await expect(risk.getByRole('button', { name: /OpenSanctions 筛查 · 买方联系人/ })).toBeVisible();
  await expect(news.locator('img')).toHaveCount(1);
  await expect(risk.getByText('知乎发现 · 报价前必核')).toHaveCount(0);
  const newsCard = risk.locator('[data-finding-id]').filter({ hasText: '知乎负面新闻 · 买方企业' });
  const newsToggle = newsCard.locator('[data-panel-toggle]');
  if (await newsToggle.getAttribute('aria-expanded') !== 'true') await newsToggle.click();
  const receipt = newsCard.getByRole('button', { name: /查看检索记录|查看证据/ });
  await expect(receipt).toHaveCount(1);
  await receipt.click();
  await expect(page.getByRole('dialog', { name: '来源原文' })).toBeVisible();
});

test('the risk panel explains a missing individual screening record', async ({ page }) => {
  await page.goto('/twins');
  const deal = await snapshot(page);
  const template = deal.findings[0];
  await page.route(dealDetailRoute, route => route.fulfill({ json: {
    ...deal, findings: [{ ...template, check_key: 'counterparty_screening', kind: 'screening',
      requirement_id: null, status: 'met', is_current: true }],
  } }));
  await page.goto(`/twins/${dealId}?finding=counterparty_screening`);
  const risk = page.getByRole('region', { name: '风险', exact: true });
  const incomplete = risk.locator('[data-finding-id="counterparty_person_screening"]');
  await expect(incomplete).toContainText('待处理');
  await incomplete.locator('[data-panel-toggle]').click();
  await expect(incomplete.getByText('提供具名买方联系人后，可按人名核验。', { exact: true })).toBeVisible();

});

test('the Twin risk panel shows the shared checklist status and retains the screening finding', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/twins');
  const deal = await snapshot(page);
  const template = deal.findings[0];
  const screening = {
    ...template, id: crypto.randomUUID(), check_key: 'counterparty_person_screening',
    kind: 'screening', requirement_id: null, status: 'unresolved', explanation: '原始名单结果需要核对。',
  };
  const companyScreening = {
    ...screening, id: crypto.randomUUID(), check_key: 'counterparty_screening', status: 'met',
  };
  const news = {
    ...template, id: crypto.randomUUID(), check_key: 'people_adverse_news',
    kind: 'people_adverse_news', requirement_id: null, status: 'unresolved',
  };
  const screeningLabel = '联系人名单筛查';
  const newsLabel = '联系人负面新闻';
  await page.route(dealDetailRoute, route => route.fulfill({ json: {
    ...deal, findings: [companyScreening, screening, news],
  } }));
  await page.route(`**/api/v1/deals/${dealId}/delivery`, route => route.fulfill({ json: {
    revision: deal.revision, phase: 'review', blockers: [], record: {},
    packet: { items: [
      { label: '买方企业名单筛查', finding_id: companyScreening.id, checklist_status: 'verified' },
      { label: screeningLabel, finding_id: screening.id, checklist_status: 'approved_to_proceed' },
      { label: newsLabel, finding_id: news.id, checklist_status: 'pending', news_search: {
        subject: 'Alex Example', completed_queries: 1, total_queries: 2,
        leads: [{ evidence_id: template.evidence_ids?.[0] ?? news.id, publisher: 'publisher.example',
          title: 'Regulatory inquiry names a former director', excerpt: 'Alex Example was mentioned as a former director.',
          title_zh: '监管调查报道提到一名前董事', excerpt_zh: '报道称，亚历克斯·埃克桑普尔曾任董事。' }],
      } },
    ] },
  } }));
  await page.goto(`/twins/${dealId}`);
  await page.getByRole('button', { name: '查看风险', exact: true }).click();
  const verified = page.locator(`[data-finding-id="${companyScreening.id}"]`);
  await expect(verified).toHaveAttribute('data-state', 'clear');
  await verified.locator('[data-panel-toggle]').click();
  await expect(verified).toContainText(companyScreening.explanation);
  const approved = page.locator(`[data-finding-id="${screening.id}"]`);
  await expect(approved).toHaveAttribute('data-state', 'not_checked');
  await approved.locator('[data-panel-toggle]').click();
  await expect(approved).toContainText('已批准继续');
  const pending = page.locator(`[data-finding-id="${news.id}"]`);
  await expect(pending).toHaveAttribute('data-state', 'flagged');
  await pending.locator('[data-panel-toggle]').click();
  await expect(pending).toContainText('完成 1/2 项检索');
  await expect(pending.getByRole('button', { name: '监管调查报道提到一名前董事' })).toBeVisible();
  await expect(pending).toContainText('报道称，亚历克斯·埃克桑普尔曾任董事。');
  await expect(approved.getByText(screening.explanation, { exact: true })).toBeVisible();
});

test('risk findings remain readable inside the Twin inspector', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/twins/${dealId}?view=overview`);
  await page.getByRole('button', { name: '查看风险', exact: true }).click();
  const panel = page.getByRole('region', { name: '风险', exact: true });
  const finding = panel.locator('[data-finding-id]').filter({ has: page.getByRole('button', { name: /OpenSanctions 筛查 · 买方企业/ }) });
  await expect(finding).toBeVisible();
  await finding.getByRole('button', { name: /OpenSanctions 筛查 · 买方企业/ }).click();
  await expect(panel.getByText('流量达到 100 m³/h', { exact: true })).toHaveCount(0);

  for (const width of [1280, 1024, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const { sections, fitting } = await finding.evaluate((row) => ({
      sections: [...row.children].map((child) => {
        const { top, bottom } = child.getBoundingClientRect();
        return { top, bottom };
      }),
      fitting: row.scrollWidth <= row.clientWidth + 1,
    }));
    expect(fitting, `finding width at ${width}px`).toBe(true);
    expect(sections).toHaveLength(2);
    for (let index = 1; index < sections.length; index += 1) {
      expect(sections[index].top, `section ${index} at ${width}px`).toBeGreaterThanOrEqual(sections[index - 1].bottom - 1);
    }
  }

  await page.goto(`/twins/${dealId}?finding=p100_rated_flow`);
  const requirements = page.getByRole('region', { name: '产品适配', exact: true });
  const flow = requirements.getByRole('listitem').filter({ hasText: '流量达到 100 m³/h' });
  await expect(flow.locator('[data-panel-toggle]')).toHaveAttribute('aria-expanded', 'true');
  await flow.getByRole('button', { name: '产品规格摘录', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '来源原文' })).toBeVisible();
});

test('workspace pages share the root gradient and icon rail while retaining readable mobile layouts', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto('/twins');
  await expect(page.getByRole('heading', { name: '商机分身', exact: true })).toBeVisible();
  await expect(page.locator(`a[href="/twins/${dealId}"]`)).toBeVisible();
  const shellTreatment = await page.locator('.product-theme').evaluate(element => {
    const style = getComputedStyle(element);
    return [style.backgroundImage, style.backgroundColor];
  });
  expect(shellTreatment[0]).toContain('linear-gradient');
  await expect(page.locator('.workspace-rail')).toBeVisible();
  await expect(page.locator('.rail-navigation')).toBeVisible();
  await page.screenshot({ animations: 'disabled', path: 'test-results/workspace-twins-list.png', fullPage: true });
  await page.locator('a[href="/companies"]:visible').first().click();
  const profilePath = '/companies/00000000-0000-4000-8000-000000000011';
  const partner = page.getByRole('button', { name: 'Müller Industrial GmbH', exact: true });
  await expect(partner).toBeVisible();
  await expect(page.locator('.product-theme')).toHaveCount(1);
  await expect(page.locator('.workspace-rail')).toBeVisible();
  await page.screenshot({ animations: 'disabled', path: 'test-results/workspace-companies.png', fullPage: true });
  await partner.click();
  const drawer = page.getByRole('dialog', { name: 'Müller Industrial GmbH', exact: true });
  await expect(drawer).toContainText('DEMO-DE-001');
  await page.screenshot({ animations: 'disabled', path: 'test-results/workspace-company-profile.png', fullPage: true });
  await drawer.getByRole('button', { name: '关闭伙伴详情' }).click();
  await page.locator('a[href="/knowledge"]:visible').first().click();
  await expect(page.getByRole('tab', { name: '产品目录', exact: true })).toBeVisible();
  await expect(page.locator('.product-theme')).toHaveCount(1);
  await page.screenshot({ animations: 'disabled', path: 'test-results/workspace-our-company.png', fullPage: true });
  await page.getByRole('link', { name: /打开 P100 .*产品详情/ }).click();
  await page.getByRole('tab', { name: '来源', exact: true }).click();
  await expect(page.getByRole('button', { name: '打开原文件', exact: true }).first()).toBeVisible();
  await page.getByRole('tab', { name: '详情', exact: true }).click();
  await page.getByRole('button', { name: '额定流量的来源', exact: true }).click();
  await expect(page.getByText(/SYNTHETIC DATASHEET: Model P100/)).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [path, text, file] of [
    ['/twins', 'P100 工业泵 · 德国供货合作', 'twins-list'],
    ['/companies', 'Nordic Flow Partners', 'companies'],
    [profilePath, 'DEMO-DE-001', 'company-profile'],
    ['/knowledge', '华源流体设备', 'our-company'],
    ['/knowledge/products/00000000-0000-4000-8000-000000000012', '产品规格', 'product-detail'],
    ['/settings', '工作区设置', 'settings'],
    ['/settings/team', '平台访问角色', 'team'],
    ['/settings/responsibilities', '核心流程负责人', 'responsibilities'],
    ['/schedule', '年', 'schedule'],
  ]) {
    await page.goto(path);
    await expect(page.locator('main')).toContainText(text);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBeTruthy();
    await page.screenshot({ animations: 'disabled', path: `test-results/workspace-${file}-mobile.png`, fullPage: true });
  }
});

test('company and product layouts support unrelated industries without custom artwork', async ({ page }) => {
  await page.route('**/api/v1/knowledge', async route => {
    const response = await route.fetch();
    const data: Knowledge = await response.json();
    if (!data.manufacturer || !data.products[0]) throw new Error('Expected local knowledge fixture');
    data.manufacturer.legal_name = '远航新材料';
    data.manufacturer.description = '面向海外市场的材料制造商。';
    const template = data.products[0];
    data.products = [
      { ...template, sku: 'FLEX-200', name: '多层隔热膜', attributes: [
        { name: '厚度', value: '0.8', unit: 'mm' },
        { name: '幅宽', value: '1200', unit: 'mm' },
        { name: '卷长', value: '50', unit: 'm' },
      ] },
      { ...template, id: '00000000-0000-4000-8000-000000000099', sku: 'LINEN-30', name: '亚麻混纺面料', attributes: [] },
    ];
    await route.fulfill({ response, json: data });
  });
  await page.route(/\/api\/v1\/(documents|claims)\?/, route => route.fulfill({ json: { items: [], next_cursor: null } }));
  await page.route('**/api/v1/companies/00000000-0000-4000-8000-000000000010', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), legal_name: '远航新材料', description: '面向海外市场的材料制造商。' } });
  });
  await page.goto('/knowledge');
  await expect(page.getByRole('heading', { name: '远航新材料', exact: true })).toBeVisible();
  await expect(page.locator('main')).toContainText('0.8 mm');
  await expect(page.locator('main')).toContainText('1200 mm');
  await expect(page.locator('main')).toContainText('50 m');
  await expect(page.locator('main img')).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBeTruthy();
  await page.getByRole('link', { name: /打开 LINEN-30/ }).click();
  const emptyProduct = page.getByRole('dialog', { name: 'LINEN-30 亚麻混纺面料' });
  await expect(emptyProduct.getByText('暂无已记录的产品规格。')).toBeVisible();
  await page.getByRole('tab', { name: '来源', exact: true }).click();
  await expect(page.getByRole('heading', { name: '产品资料', exact: true })).toBeVisible();
});

test('motion keeps navigation responsive and respects reduced-motion preferences', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/twins');
  const card = page.locator(`a[href="/twins/${dealId}"]`);
  await expect(card).toBeVisible();
  await expect.poll(() => page.locator('main').evaluate(element =>
    element.getAnimations({ subtree: true }).filter(animation => animation.playState === 'running').length
  )).toBe(0);
  const row = page.locator('.signal-card').filter({ has: card });
  const restingBackground = await row.evaluate(element => getComputedStyle(element).backgroundColor);
  await card.hover();
  await expect(row).not.toHaveCSS('background-color', restingBackground);
  await card.click();
  await expect(page).toHaveURL(`/twins/${dealId}`);
  await page.goto('/twins');
  await expect(card).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(row).toHaveCSS('background-color', restingBackground);

  const menuButton = page.getByRole('button', { name: '用户菜单', exact: true });
  await menuButton.click();
  await expect(page.getByRole('menu', { name: '用户菜单', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menuButton).toHaveAttribute('aria-expanded', 'false');
  await expect(menuButton).toBeFocused();
  await expect(page.getByRole('menu', { name: '用户菜单', exact: true })).toBeHidden();
  await expect(page.locator('#workspace-user-menu')).toHaveAttribute('inert', '');
  await page.locator('a[href="/companies"]:visible').first().click();
  await expect(page.getByRole('heading', { name: '业务伙伴', exact: true })).toBeVisible();

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`/twins/${dealId}`);
  await page.getByRole('button', { name: '概览', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'P100 工业泵 · 德国供货合作', exact: true })).toBeVisible();
  expect(await page.locator('.product-theme').evaluate(element =>
    element.getAnimations({ subtree: true }).filter(animation => animation.playState === 'running').length
  )).toBe(0);
  expect(await page.locator('main').evaluate(element => {
    const style = getComputedStyle(element);
    return [style.transform, style.filter];
  })).toEqual(['none', 'none']);
  await page.getByRole('button', { name: '查看证据', exact: true }).click();
  await openTwinEvidence(page);
  await expect(page.getByRole('dialog', { name: '来源原文', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '关闭证据', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '来源原文', exact: true })).toBeHidden();
});

test('product details remain usable while related documents load', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  let releaseDocuments!: () => void;
  let documentsRequested!: () => void;
  const gate = new Promise<void>(resolve => { releaseDocuments = resolve; });
  const requested = new Promise<void>(resolve => { documentsRequested = resolve; });
  await page.route(/\/api\/v1\/documents\?/, async route => {
    documentsRequested();
    await gate;
    await route.fulfill({ status: 503, json: { error: { code: 'provider_unavailable', message: '资料服务暂时不可用。', details: {}, request_id: 'cohort-test' } } });
  });
  await page.goto('/knowledge/products/00000000-0000-4000-8000-000000000012');
  await requested;
  await expect(page.getByRole('heading', { name: /P100 .*工业离心泵/ })).toBeVisible();
  await expect(page.getByRole('tablist', { name: '产品详情页签' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '产品规格', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: '知识与来源', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: '资料', exact: true }).click();
  await expect(page.getByRole('heading', { name: '产品资料', exact: true })).toBeVisible();
  await expect(page.getByText('资料服务暂时不可用。', { exact: true })).toBeHidden();
  releaseDocuments();
  await expect(page.getByText('资料服务暂时不可用。', { exact: true })).toBeVisible();
  const treatment = await page.locator('.motion-page-cohort').evaluate(element => ({
    animation: getComputedStyle(element).animationName,
    regions: [...element.querySelectorAll('section[aria-labelledby]')].map(region => getComputedStyle(region).animationName),
  }));
  expect(treatment.animation).toBe('motion-page-cohort-entry');
  expect(treatment.regions.every(name => name === 'none')).toBeTruthy();
  await page.locator('a[href="/companies"]:visible').first().click();
  await expect(page.getByRole('heading', { name: 'Müller Industrial GmbH', exact: true })).toBeVisible();
  const search = page.getByPlaceholder('搜索公司名称');
  await search.fill('Nordic');
  await expect(page.getByRole('heading', { name: 'Nordic Flow Partners', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Müller Industrial GmbH', exact: true })).toBeHidden();
  await expect(search).toBeFocused();
  await page.locator('a[href="/twins"]:visible').first().click();
  await expect(page.locator(`.motion-page-cohort a[href="/twins/${dealId}"]`)).toBeVisible();
});

test('an open Twin refreshes when another channel posts a new revision', async ({ page }) => {
  let revised = false;
  const explanation = '飞书已收到新报告，实测结果支持该要求。';
  await page.clock.install();
  await page.route(`**/api/v1/deals/${dealId}/revision`, async route => {
    const response = await route.fetch();
    const current = await response.json() as { revision: number };
    await route.fulfill({ response, json: { revision: current.revision + Number(revised) } });
  });
  await page.route(dealDetailRoute, async route => {
    const response = await route.fetch();
    if (!revised) return route.fulfill({ response });
    const deal: DealDetail = await response.json();
    deal.revision += 1;
    const finding = deal.findings.find(row => row.check_key === 'p100_model_test_report');
    if (finding) {
      finding.status = 'met';
      finding.explanation = explanation;
    }
    await route.fulfill({ response, json: deal });
  });
  await page.goto(`/twins/${dealId}?finding=p100_model_test_report`);
  await expect(page.getByRole('heading', { name: '产品适配', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '编辑', exact: true })).toBeEnabled();
  revised = true;
  await page.clock.fastForward(30_000);
  const refreshedRow = page.locator('[data-requirement-id]').filter({ hasText: 'P100 型号专项测试报告' });
  await expect(page.locator('[data-panel-list="requirements"]')).toHaveCount(1);
  await expect(refreshedRow).toHaveCount(1);
  await expect(refreshedRow).toHaveAttribute('data-supported', 'true');
  const refreshedToggle = refreshedRow.locator('[data-panel-toggle]');
  if (await refreshedToggle.getAttribute('aria-expanded') !== 'true') await refreshedToggle.click();
  await expect(refreshedRow.getByText(explanation, { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: '产品适配', exact: true })).toBeVisible();
});

test('owner workspace reset requires confirmation and retries cleanup only', async ({ page }) => {
  const requests: { confirmation: string; files_only: boolean }[] = [];
  await page.route('**/api/v1/session', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), 'x-data-source': 'backend' } });
  });
  await page.route('**/api/v1/workspace/reset', async route => {
    expect(route.request().headers()['x-csrf-token']).toBeTruthy();
    requests.push(route.request().postDataJSON());
    await route.fulfill({ json: requests.length === 1
      ? { deleted_deals: 3, pending_files: 1 }
      : { deleted_deals: 0, pending_files: 0 },
    });
  });
  await page.goto('/twins');
  const menuButton = page.getByRole('button', { name: '用户菜单', exact: true });
  const openReset = async () => {
    if (await menuButton.getAttribute('aria-expanded') !== 'true') await menuButton.click();
    return page.getByRole('menu').getByRole('button', { name: '清空工作区数据', exact: true });
  };
  await (await openReset()).click();
  const confirmation = page.getByRole('dialog');
  const submit = confirmation.getByRole('button', { name: '永久删除' });
  await expect(submit).toBeDisabled();
  await confirmation.getByRole('button', { name: '取消' }).click();
  await expect(confirmation).toBeHidden();
  expect(requests).toHaveLength(0);
  await (await openReset()).click();
  await confirmation.getByRole('textbox').fill('清空工作区数据');
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(confirmation.getByText(/还有 1 个附件/)).toBeVisible();
  await confirmation.getByRole('button', { name: '检查并重试清理' }).click();
  await expect(confirmation).toBeHidden();
  expect(requests).toEqual([
    { confirmation: '清空工作区数据', files_only: false },
    { confirmation: '清空工作区数据', files_only: true },
  ]);
  await expect(page).toHaveURL(/\/knowledge$/);
  await expect(page.getByRole('button', { name: '用户菜单', exact: true })).toBeVisible();
  await page.unrouteAll({ behavior: 'wait' });
});

test('owner demo reset restores the baseline through the demo endpoint', async ({ page }) => {
  const requests: unknown[] = [];
  await page.route('**/api/v1/session', async route => {
    const response = await route.fetch();
    const session = await response.json();
    await route.fulfill({
      response, headers: { ...response.headers(), 'x-data-source': 'backend' },
      json: { ...session, capabilities: [...session.capabilities, 'demo_reset'] },
    });
  });
  await page.route('**/api/v1/workspace/demo/reset', async route => {
    expect(route.request().headers()['x-csrf-token']).toBeTruthy();
    requests.push(route.request().postDataJSON());
    await route.fulfill({ json: { deleted_deals: 1, pending_files: 0, pending_calendar: 0 } });
  });
  await page.goto('/twins');
  await page.getByRole('button', { name: '用户菜单', exact: true }).click();
  await page.getByRole('menu').getByRole('button', { name: '清空新增数据', exact: true }).click();
  const confirmation = page.getByRole('dialog', { name: '清空新增数据？' });
  await expect(confirmation.getByText(/恢复预置商机/)).toBeVisible();
  const submit = confirmation.getByRole('button', { name: '清空新增数据', exact: true });
  await expect(submit).toBeDisabled();
  await confirmation.getByRole('textbox').fill('清空新增数据');
  await submit.click();
  await expect(confirmation).toBeHidden();
  expect(requests).toEqual([{ confirmation: '重置演示', files_only: false }]);
  await expect(page).toHaveURL(/\/twins$/);
  await page.unrouteAll({ behavior: 'wait' });
});

test('buyer confirmation opens blank delivery inputs before showing the shared schedule', async ({ page }) => {
  const deal = await snapshot(page);
  await page.clock.install({ time: new Date('2026-11-21T18:30:00+08:00') });
  const oldSlot = { label: '已有订单时段', start: '2026-11-24T09:00:00+08:00', end: '2026-11-24T10:00:00+08:00' };
  const newSlot = { label: '本单验收时段', start: '2026-11-25T13:00:00+08:00', end: '2026-11-25T15:00:00+08:00' };
  const alternativeSlot = { label: '备选验收时段', start: '2026-11-26T13:00:00+08:00', end: '2026-11-26T14:00:00+08:00' };
  const receipt = { at: '2026-11-21T12:00:00+08:00' };
  const freight = {
    label: '陆运', cutoff: '2026-11-25T16:00:00+08:00',
    departure: '2026-11-25T17:00:00+08:00', arrival: '2026-11-27T21:00:00.000Z', cost: 0,
  };
  let confirmed = false;
  let saved = false;
  let disrupted = false;
  let videoDeclined = false;
  let researchReady = false;
  const disruption = {
    slot: newSlot, reported: { ...receipt, text: '买方验收员来不了了。' },
    leads: [
      { technique: 'video', action: '确认视频验收', title: '视频见证来源', url: 'https://zhuanlan.zhihu.com/p/1' },
      { technique: 'local_representative', action: '确认现场代表', title: '现场代表来源', url: 'https://zhuanlan.zhihu.com/p/2' },
    ],
  };
  let restored = false;
  let infeasible = false;
  const restorationReceipt = { at: '2026-11-21T16:52:00+08:00', text: '验收员又能来了。' };
  const inputs = {
    ready_at: newSlot.start, due_at: '2026-11-28T17:00:00+08:00',
    test_minutes: 60, release_minutes: 30, freight: [freight],
  };
  const record = () => ({
    order: confirmed ? receipt : null, inputs: saved ? inputs : null, disruption: disrupted ? {
      ...disruption, research_status: researchReady ? 'ready' : 'pending',
      buyer_video_declined: videoDeclined ? { ...receipt, text: '买方不接受视频验收。' } : null,
      leads: researchReady ? disruption.leads : [],
    } : null,
    onsite_restorations: restored ? [{ disruption, receipt: restorationReceipt }] : [],
    latest_update: restored ? restorationReceipt : null,
  });
  const delivery = () => ({ revision: 3, phase: confirmed ? 'ongoing' : 'awaiting_buyer', blockers: [], record: record() });
  await page.route(dealDetailRoute, route => route.fulfill({
    json: { ...deal, commercial_stage: confirmed ? 'won' : 'preparing_quote' },
  }));
  await page.route(`**/api/v1/deals/${dealId}/delivery/decision`, async route => {
    expect(route.request().postDataJSON().decision).toBe('confirm_buyer');
    confirmed = true;
    await route.fulfill({ json: delivery() });
  });
  await page.route(`**/api/v1/deals/${dealId}/delivery`, async route => {
    if (route.request().method() === 'PUT') {
      expect(route.request().postDataJSON()).toEqual({ base_revision: 3, inputs });
      saved = true;
    }
    await route.fulfill({ json: delivery() });
  });
  await page.route('**/api/v1/delivery/schedule', route => route.fulfill({
    json: { slots: [oldSlot, newSlot, alternativeSlot], orders: [
      {
        deal_id: '10000000-0000-4000-8000-000000000002', title: '已有排程的其他订单',
        revision: 3, record: { order: receipt },
        assignment: { slot: oldSlot, freight, mode: 'onsite', lateness_seconds: 0 },
      },
      ...(confirmed ? [{
        deal_id: dealId, title: '本单验收', revision: 3, record: record(),
        infeasible_slot: infeasible ? newSlot : null,
        assignment: saved && !infeasible ? {
          slot: newSlot, test_end: '2026-11-25T14:00:00+08:00', freight,
          mode: videoDeclined ? 'remote_declined' : disrupted ? 'remote_pending' : 'onsite', lateness_seconds: 0,
        } : null,
        recommended_recovery: videoDeclined ? 'onsite' : disrupted ? 'video' : null,
        recovery_windows: [
          { slot: oldSlot, occupied_by: '已有排程的其他订单' },
          { slot: alternativeSlot, assignment: {
            slot: alternativeSlot, test_end: alternativeSlot.end, mode: 'onsite', lateness_seconds: 12 * 3600,
            freight: { ...freight, arrival: '2026-11-29T05:00:00+08:00' },
          } },
        ],
      }] : []),
    ] },
  }));

  await page.goto(`/twins/${dealId}`);
  await page.getByRole('button', { name: '报价与交付', exact: true }).click();
  await page.getByRole('button', { name: '确认买方已接受' }).click();
  await expect(page.getByText('待填写交付条件')).toBeVisible();
  const reportInspection = page.getByRole('link', { name: '报告验收员无法到场' });
  await expect(reportInspection).toHaveCount(0);
  const calendar = page.getByRole('region', { name: '共享验收排程' });
  await expect(calendar).toHaveCount(0);
  await expect(page.getByLabel('可开始验收')).toHaveValue('');
  await expect(page.getByLabel('买方到货期限')).toHaveValue('');
  await expect(page.getByLabel('验收时长（分钟）')).toHaveValue('');
  await expect(page.getByLabel('验收后到可交运（分钟）')).toHaveValue('');
  await expect(page.getByLabel('预计运输时长（小时）')).toHaveValue('');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  expect(saved).toBe(false);
  await page.getByLabel('可开始验收').fill('2026-11-25T13:00');
  await page.getByLabel('买方到货期限').fill('2026-11-28T17:00');
  await page.getByLabel('验收时长（分钟）').fill('60');
  await page.getByLabel('验收后到可交运（分钟）').fill('30');
  await page.getByLabel('运输方式').fill('陆运');
  await page.getByLabel('截货', { exact: true }).fill('2026-11-25T16:00');
  await page.getByLabel('预计运输时长（小时）').fill('60');
  await page.getByLabel('计划发运').fill('2026-11-25T17:00');
  await expect(page.locator('output')).toHaveText('11/28 05:00');
  await page.getByLabel('计划发运').fill('2026-11-25T17:30');
  await expect(page.locator('output')).toHaveText('11/28 05:30');
  await page.getByLabel('计划发运').fill('2026-11-25T17:00');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.getByRole('button', { name: '查看共享验收排程', exact: true }).click();
  await expect(calendar).toBeVisible();
  await expect(calendar.getByRole('heading', { level: 3 })).toHaveCount(5);
  await expect(calendar.getByRole('heading', { name: /11\/23.*周一/ })).toBeVisible();
  await expect(calendar.getByRole('heading', { name: /11\/27.*周五/ })).toBeVisible();
  await expect(calendar.getByRole('link', { name: /13:00 · 当前安排/ })).toBeVisible();
  await expect(reportInspection).toHaveAttribute('href', `/?deal=${dealId}&inspection_report=1`);
  await expect(calendar.getByRole('link', { name: /已有排程的其他订单/ })).toBeVisible();
  await expect(page.getByText('待填写交付条件')).toHaveCount(0);

  disrupted = true;
  await page.reload();
  await page.getByRole('button', { name: '报价与交付', exact: true }).click();
  await page.getByRole('button', { name: '比较验收方案', exact: true }).click();
  await expect(calendar.getByRole('heading', { name: '现场验收无法进行，待确认新方案' })).toBeVisible();
  await expect(reportInspection).toHaveCount(0);
  await expect(calendar.getByText('原现场验收', { exact: true })).toBeVisible();
  await expect(calendar.getByRole('link', { name: /当前安排/ })).toHaveCount(0);
  await expect(calendar.getByText('知乎调研中 · 结果会自动显示')).toBeVisible();
  await expect(calendar.getByRole('link', { name: '视频验收 · 知乎调研' })).toHaveCount(0);
  researchReady = true;
  await page.clock.fastForward(30_000);
  await expect(calendar.getByRole('link', { name: '视频验收 · 知乎调研' })).toHaveAttribute('href', 'https://zhuanlan.zhihu.com/p/1');
  await expect(calendar.getByText('知乎调研中 · 结果会自动显示')).toHaveCount(0);
  await expect(calendar.getByRole('link', { name: '视频验收 · 知乎调研' }).locator('img')).toHaveAttribute('src', '/artwork/sources/zhihu.png');
  await expect(calendar.getByRole('link', { name: '委托现场代表 · 知乎调研' })).toHaveAttribute('href', 'https://zhuanlan.zhihu.com/p/2');
  await expect(calendar.getByRole('link', { name: '改期现场验收 · 知乎调研' })).toHaveCount(0);
  await calendar.getByRole('button', { name: /视频验收 推荐/ }).click();
  await expect(calendar.getByText(/拟视频验收 · 待确认/)).toBeVisible();
  await expect(calendar.getByText('11/28 05:00 到货 · 预计提前 12 小时')).toBeVisible();
  await expect(calendar.getByText('预计最早到货')).toBeVisible();
  await calendar.getByRole('button', { name: '委托现场代表' }).click();
  await expect(calendar.getByText(/拟委托现场代表 · 待核实/)).toBeVisible();
  const picker = calendar.getByLabel('预览验收时段');
  const occupiedSlotOption = calendar.getByRole('option', { name: '11/24 09:00 · 已占用', exact: true });
  await picker.click();
  await occupiedSlotOption.click();
  await expect(calendar.getByText('09:00 · 时段冲突', { exact: true })).toBeVisible();
  await calendar.getByRole('button', { name: /改期现场验收/ }).click();
  await expect(calendar.getByText('原现场验收', { exact: true })).toBeVisible();
  await expect(calendar.getByText('13:00 · 拟改期', { exact: true })).toBeVisible();
  await expect(calendar.getByText('11/29 05:00 到货 · 预计晚到 12 小时')).toBeVisible();
  await picker.click();
  await occupiedSlotOption.click();
  await expect(calendar.getByRole('button', { name: '双方已同意，确认改期' })).toBeDisabled();
  await expect(page.getByText('原时段暂留 · 11/25 13:00', { exact: true })).toBeVisible();
  videoDeclined = true;
  await page.clock.fastForward(30_000);
  await expect(calendar.getByRole('heading', { name: '买方已拒绝视频验收' })).toBeVisible();
  await expect(calendar.getByRole('button', { name: '视频验收', exact: true })).toHaveCount(0);
  await expect(calendar.getByRole('button', { name: /改期现场验收 推荐/ })).toHaveAttribute('aria-pressed', 'true');
  await picker.click();
  await calendar.getByRole('option', { name: '11/26 13:00', exact: true }).click();
  await expect(calendar.getByText('11/29 05:00 到货 · 预计晚到 12 小时')).toBeVisible();
  await expect(calendar.getByRole('link', { name: '委托现场代表 · 知乎调研' })).toBeVisible();
  await expect(calendar.getByText('原时段暂留', { exact: false })).toBeVisible();
  await picker.click();
  await occupiedSlotOption.click();
  await expect(calendar.getByRole('button', { name: '双方已同意，确认改期' })).toBeDisabled();
  videoDeclined = false;
  disrupted = false;
  restored = true;
  await page.reload();
  await page.getByRole('button', { name: '报价与交付', exact: true }).click();
  await page.getByRole('button', { name: '查看共享验收排程', exact: true }).click();
  await expect(calendar.getByRole('link', { name: '13:00 · 现场验收已恢复' })).toBeVisible();
  await expect(calendar.getByRole('group', { name: '排程方案' })).toHaveCount(0);
  const history = page.getByRole('region', { name: '交付时间线' }).locator('details').filter({ hasText: '历史变更' });
  await history.locator('summary').click();
  await expect(history.getByText('现场验收已恢复', { exact: true })).toBeVisible();
  await expect(history.locator('time', { hasText: '11/21 16:52' })).toHaveAttribute('datetime', restorationReceipt.at);

  await page.goto('/schedule');
  const monthGrid = page.getByRole('group', { name: '月度验收日历' });
  await expect(monthGrid.getByRole('button')).toHaveCount(30);
  await expect(monthGrid.getByText('周日', { exact: true })).toBeVisible();
  await monthGrid.getByRole('button', { name: /11\/25周三，1 项验收/ }).click();
  const dayDetails = page.getByRole('dialog', { name: /11\/25周三/ });
  await expect(dayDetails.getByRole('link', { name: /本单验收/ })).toHaveAttribute('href', `/twins/${dealId}?view=delivery`);
  await expect(dayDetails.getByText(/13:00\s*–\s*14:00/)).toBeVisible();
  await expect(dayDetails.getByText('预计到货 11/28 05:00')).toBeVisible();
  await expect(dayDetails.getByRole('button', { name: '编辑交付条件' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dayDetails).toHaveCount(0);
  infeasible = true;
  await page.clock.fastForward(30_000);
  await monthGrid.getByRole('button', { name: /11\/25周三，1 个暂留时段/ }).click();
  await expect(dayDetails.getByText('原时段暂留 · 待改期')).toBeVisible();
  await expect(dayDetails.getByRole('link', { name: /本单验收/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.goto(`/twins/${dealId}`);
  await page.getByRole('button', { name: '报价与交付', exact: true }).click();
  await page.getByRole('button', { name: '查看共享验收排程', exact: true }).click();
  await expect(calendar.getByRole('link', { name: '13:00 · 原时段暂留' })).toBeVisible();
  await page.goto('/schedule');
  await page.getByRole('button', { name: '下个月' }).click();
  await expect(monthGrid).toHaveAccessibleDescription('2026年12月');
  await page.getByRole('button', { name: '下个月', exact: true }).click();
  await expect(monthGrid).toHaveAccessibleDescription('2027年1月');
  await page.getByRole('button', { name: '上个月', exact: true }).click();
  await page.getByRole('button', { name: '上个月', exact: true }).click();
  await expect(monthGrid).toHaveAccessibleDescription('2026年11月');
  await monthGrid.getByRole('button', { name: /11\/23周一，无排程/ }).click();
  await expect(page.getByRole('dialog').getByText('当天没有验收时段。')).toBeVisible();
});

test('editing working hours refreshes the offered inspection windows', async ({ page, browserName }) => {
  await page.clock.install({ time: new Date('2026-12-02T09:00:00+08:00') });
  const evening = { label: '傍晚', start: '2026-12-03T18:00:00+08:00', end: '2026-12-03T19:00:00+08:00' };
  const defaults = { timezone: 'Asia/Shanghai', weekdays: [0, 1, 2, 3, 4], starts_at: '09:00', ends_at: '19:00', gap_minutes: 30 };
  const hours = { ...defaults, weekdays: [0, 1, 2, 4], starts_at: '10:00', gap_minutes: 45 };
  let saved = false;
  const schedule = () => ({
    slots: [evening], orders: [], working_hours: saved ? hours : defaults, available_slots: saved ? [] : [evening],
  });
  await page.route('**/api/v1/delivery/schedule', route => route.fulfill({ json: schedule() }));
  await page.route('**/api/v1/delivery/working-hours', route => {
    expect(route.request().postDataJSON()).toEqual({ working_hours: hours, previous_working_hours: defaults });
    saved = true;
    return route.fulfill({ json: schedule() });
  });
  await page.goto('/schedule');
  await expect(page.getByRole('button', { name: /12\/04.*可排程/ })).toBeVisible();
  await page.getByRole('button', { name: /12\/03.*可排程/ }).click();
  const dayDetails = page.getByRole('dialog', { name: /12\/03/ });
  await expect(dayDetails.getByText('工作时间 09:00–19:00')).toBeVisible();
  await expect(dayDetails.getByText('可用验收时段')).toHaveCount(0);
  await expect(dayDetails.getByRole('heading')).toBeFocused();
  await page.keyboard.press('Escape');
  const heading = page.locator('header').filter({ has: page.getByRole('heading', { name: '交付排程', exact: true }) });
  const edit = heading.getByRole('button', { name: '验收工作时间', exact: true });
  const editor = page.getByRole('dialog', { name: '验收工作时间' });
  await expect(edit).toBeVisible();
  await expect(page.getByText('周一、周二、周三、周四、周五 · 09:00–19:00 · Asia/Shanghai')).toBeHidden();
  await edit.click();
  await expect(editor).toBeVisible();
  await expect(editor.getByRole('heading', { name: '验收工作时间' })).toBeFocused();
  await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab');
  const monday = editor.getByRole('checkbox', { name: '周一' });
  await expect(monday).toBeFocused();
  await expect(monday.locator('..').getByText('周一')).toHaveCSS('outline-style', 'solid');
  await editor.getByRole('checkbox', { name: '周四' }).uncheck();
  await editor.getByLabel('开始时间').fill('10:00');
  await page.keyboard.press('Escape');
  await expect(editor).toBeHidden();
  await edit.click();
  await expect(editor.getByRole('checkbox', { name: '周四' })).toBeChecked();
  await editor.getByRole('checkbox', { name: '周四' }).uncheck();
  await editor.getByLabel('开始时间').fill('10:00');
  const gap = editor.getByLabel('验收间隔（分钟）');
  await expect(gap).toHaveValue('30');
  await gap.fill('45');
  await editor.getByRole('button', { name: '保存工作时间' }).click();
  await expect(editor).toBeHidden();
  await edit.click();
  await expect(editor.getByLabel('开始时间')).toHaveValue('10:00');
  await expect(gap).toHaveValue('45');
  await expect(editor.getByRole('checkbox', { name: '周四' })).not.toBeChecked();
  await editor.getByRole('button', { name: '取消' }).click();
  await expect(page.getByRole('button', { name: /12\/03.*休息日/ })).toBeVisible();
});

test('delivery completion leaves a rejected partial receipt open for review', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-18T12:00:00+08:00'));
  const deal = await snapshot(page);
  const document = deal.documents[0];
  const confirmation = { ...document, id: 'confirmed-order', title: '已审核买方确认单.pdf', review_state: 'accepted' };
  const partial = { ...document, id: 'partial-receipt', title: '首批签收单.pdf', review_state: 'accepted' };
  const receipt = { ...document, id: 'reviewed-receipt', title: '已审核汇总签收单.pdf', review_state: 'accepted' };
  const draft = { ...receipt, id: 'draft-receipt', title: '待审核签收单.pdf', review_state: 'pending' };
  let completed = false;
  let archived = false;
  const slot = { label: '验收台', start: '2026-12-07T09:00:00+08:00', end: '2026-12-07T11:00:00+08:00' };
  const freight = { label: '运输', cutoff: '2026-12-07T13:00:00+08:00',
    departure: '2026-12-07T14:00:00+08:00', arrival: '2026-12-17T09:00:00+08:00', cost: 0 };
  const inputs = { ready_at: slot.start, due_at: freight.arrival, test_minutes: 120, release_minutes: 30, freight: [freight] };
  const delivery = () => ({
    revision: completed ? 4 : 3, phase: completed ? 'completed' : 'ongoing', blockers: [],
    record: { inputs, order: { at: '2026-12-02T10:00:00+08:00', confirmation_document_id: confirmation.id }, completion: completed ? {
      document_id: receipt.id, at: '2026-12-17T10:00:00+08:00', text: '核对了两批的签收数量',
    } : null },
  });
  await page.route(dealDetailRoute, route => {
    if (route.request().method() === 'PATCH') archived = route.request().postDataJSON().status === 'archived';
    return route.fulfill({ json: {
      ...deal, status: archived ? 'archived' : 'active', commercial_stage: 'won',
      delivery_completed: completed, documents: [confirmation, partial, receipt, draft],
    } });
  });
  await page.route('**/api/v1/delivery/schedule', route => route.fulfill({ json: { slots: [], orders: [{
    deal_id: dealId, title: deal.title, revision: delivery().revision, record: delivery().record,
    assignment: { slot, mode: 'onsite', freight, test_end: slot.end, lateness_seconds: 0 },
  }] } }));
  await page.route(`**/api/v1/deals/${dealId}/delivery`, route => route.fulfill({ json: delivery() }));
  await page.route(`**/api/v1/deals/${dealId}/delivery/complete`, route => {
    const selection = route.request().postDataJSON();
    const reason = '核对了两批的签收数量';
    if (selection.document_id === partial.id) {
      expect(selection).toEqual({ base_revision: 3, document_id: partial.id, reason });
      return route.fulfill({ status: 422, json: {
        error: { code: 'delivery_receipt_scope_mismatch', message: '请上传已审核的全量签收单。' },
      } });
    }
    expect(selection).toEqual({ base_revision: 3, document_id: receipt.id, reason });
    completed = true;
    return route.fulfill({ json: delivery() });
  });

  await page.goto(`/twins/${dealId}?view=delivery`);
  await page.getByRole('button', { name: '核对并完成交付', exact: true }).click();
  const submit = page.getByRole('button', { name: '确认交付完成' });
  await expect(submit).toBeDisabled();
  const picker = page.getByRole('dialog', { name: '选择签收文件' });
  await page.getByRole('button', { name: '添加签收文件' }).click();
  await expect(picker.getByRole('button', { name: confirmation.title })).toHaveCount(0);
  await picker.getByRole('button', { name: partial.title }).click();
  await page.getByLabel('交付确认依据').fill('核对了两批的签收数量');
  await submit.click();
  await expect(page.getByRole('alert').filter({ hasText: '请上传已审核的全量签收单。' })).toBeVisible();
  await expect(page.getByRole('link', { name: '下载签收单' })).toHaveCount(0);
  await page.getByRole('button', { name: '更换', exact: true }).click();
  await picker.getByRole('button', { name: receipt.title }).click();
  await submit.click();
  await expect(page.getByRole('link', { name: '下载签收单' }))
    .toHaveAttribute('href', `/api/v1/deals/${dealId}/documents/${receipt.id}/file`);
  await page.getByRole('button', { name: '归档商机', exact: true }).click();
  await expect.poll(() => archived).toBe(true);
  await page.getByRole('button', { name: '恢复商机', exact: true }).click();
  await expect.poll(() => archived).toBe(false);
  await expect(page.getByRole('link', { name: '下载签收单' })).toBeVisible();
});
