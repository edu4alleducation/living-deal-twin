import { expect, test } from '@playwright/test';

test('the compact sidebar retains the 知球 brand and Home navigation', async ({ page }) => {
  await page.goto('/');
  const brand = page.getByRole('main').getByRole('heading', { level: 1, name: '今天想推进什么？' });
  await expect(brand).toBeVisible();
  const home = page.locator('aside a[href="/"]');
  await expect(home).toHaveCount(1);
  const mascot = home.locator('img');
  await expect(mascot).toHaveAttribute('src', '/artwork/navbar-dog-front-144.webp');
  await expect(mascot).toHaveJSProperty('naturalWidth', 144);
  await expect(home).toHaveAttribute('aria-current', 'page');
  const account = page.getByRole("button", { name: "用户菜单" });
  const x = (await account.boundingBox())!.x;
  await home.hover();
  await expect(home.locator(".rail-label")).toHaveCSS("opacity", "1");
  expect((await account.boundingBox())!.x).toBe(x);
  await page.mouse.move(800, 200);
  await expect(home.locator(".rail-label")).toHaveCSS("opacity", "0");
  expect((await account.boundingBox())!.x).toBe(x);
});

test("the disconnected Feishu logo sits above the profile and starts authorization", async ({ page }) => {
  const session = await (await page.request.get("/api/v1/session")).json();
  await page.route("**/api/v1/session", route => route.fulfill({
    json: { ...session, role: "owner" }, headers: { "x-data-source": "backend" },
  }));
  await page.route("**/api/v1/chat/feishu", route => route.fulfill({
    json: { configured: true, connected: false },
  }));
  await page.route("**/api/v1/auth/feishu/start?**", route => {
    const params = new URL(route.request().url()).searchParams;
    expect(params.get("connect_workspace")).toBe("true");
    expect(params.get("return_to")).toBe("/");
    expect(route.request().headers().accept).toBe("application/json");
    return route.fulfill({ json: {
      authorization_url: "https://accounts.feishu.cn/open-apis/authen/v1/authorize?prompt=consent",
    } });
  });
  await page.route("https://accounts.feishu.cn/open-apis/authen/v1/authorize?**",
    route => route.fulfill({ status: 200, body: "Feishu authorization" }));
  await page.goto("/");
  const feishu = page.getByRole("link", { name: "飞书 · 授权连接" });
  await feishu.hover();
  await expect(feishu).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  const image = feishu.locator("img");
  await expect(image).toHaveAttribute("src", "/artwork/feishu-logo.svg");
  const backingAlpha = await image.evaluate(async (logo: HTMLImageElement) => {
    await logo.decode();
    const pixels = document.createElement("canvas").getContext("2d")!;
    pixels.drawImage(logo, 0, 0);
    return pixels.getImageData(Math.floor(logo.width / 2), 1, 1, 1).data[3];
  });
  expect(backingAlpha).toBe(0);
  await expect(image).toHaveCSS("filter", "grayscale(1)");
  const profile = await page.getByRole("button", { name: "用户菜单" }).boundingBox();
  const logo = await feishu.boundingBox();
  expect(profile!.x).toBe(logo!.x);
  expect(profile!.y - logo!.y - logo!.height).toBeGreaterThanOrEqual(13);
  await feishu.click();
  await expect(page).toHaveURL("https://accounts.feishu.cn/open-apis/authen/v1/authorize?prompt=consent");
});
