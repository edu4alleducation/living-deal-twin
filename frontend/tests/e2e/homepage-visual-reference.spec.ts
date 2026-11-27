import { expect, test } from '@playwright/test';

test.setTimeout(60_000);

test.use({ launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] } });

for (const viewport of [{ width: 1280, height: 646 }, { width: 1468, height: 829 }, { width: 3020, height: 1962 }]) {
  test(`the four-panel composition fits ${viewport.width} × ${viewport.height}`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    await page.goto('/');
    const panels = ['需要你关注', '交付排程', '最新变化', '全球合规'].map(name => page.getByRole('region', { name, exact: true }));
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
  await expect(page.getByRole('region', { name: '全球合规', exact: true })).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 });
  const dog = page.locator('[data-home-dog] [data-twin-dog]');
  await dog.scrollIntoViewIfNeeded();
  await expect(dog).toHaveAttribute('data-state', 'ready', { timeout: 20_000 });
  const globe = page.getByRole('link', { name: '查看全球合规' });
  await globe.scrollIntoViewIfNeeded();
  await globe.locator('img').evaluate((image: HTMLImageElement) => image.decode());
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  await page.screenshot({ path: testInfo.outputPath('homepage-mobile.png'), fullPage: true });
});
