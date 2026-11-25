import { expect, test } from '@playwright/test';

test.use({ launchOptions: { args: ['--enable-unsafe-swiftshader'] } });

for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
  test(`organized workspace keeps its gradient and fits ${viewport.width}px`, async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    await page.setViewportSize(viewport);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    for (const [name, path, ready] of [
      ['twins', '/twins', '我的商机分身'],
      ['twin-detail', '/twins/10000000-0000-4000-8000-000000000001', 'P100 工业泵 · 德国供货合作'],
      ['companies', '/companies', 'Nordic Flow Partners'],
      ['company-detail', '/companies/00000000-0000-4000-8000-000000000011', '相关 Twin'],
      ['our-company', '/knowledge', '产品列表'],
      ['product', '/knowledge/products/00000000-0000-4000-8000-000000000012', '产品概览'],
      ['settings', '/settings', '工作区设置'],
      ['team', '/settings/team', '平台访问角色'],
      ['responsibilities', '/settings/responsibilities', '核心流程负责人'],
      ['connections', '/settings/connections', '海外业务协作群'],
      ['rules', '/settings/rules', '核验升级时限'],
      ['workspace', '/settings/workspace', '工作区资料'],
      ['schedule', '/schedule', '共享验收台'],
      ['compliance', '/compliance', '公司所在市场'],
    ]) {
      await page.goto(path);
      await expect(page.locator('main')).toContainText(ready, { timeout: 15_000 });
      if (name === 'compliance') await expect(page.locator('[data-ready]')).toHaveAttribute('data-ready', 'true', { timeout: 15_000 });
      await expect(page.locator('.product-theme')).toHaveCSS('background-image', /linear-gradient/);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), name).toBeTruthy();
      await page.screenshot({ path: testInfo.outputPath(`${name}-${viewport.width}.png`), fullPage: true, animations: 'disabled' });
    }
    expect(errors).toEqual([]);
  });
}
