import { expect, test } from "@playwright/test";

test.use({ launchOptions: { args: ["--enable-unsafe-swiftshader"] } });

for (const viewport of [{ width: 1280, height: 646 }, { width: 1468, height: 829 }, { width: 390, height: 844 }]) {
  test(`chat homepage and drawer fit ${viewport.width} × ${viewport.height}`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.route("**/api/v1/chat/conversations", route => route.fulfill({ json: {
      id: "00000000-0000-4000-8000-000000000141", deal_id: null, items: [], next_cursor: null,
    } }));
    await page.goto("/");
    const composer = page.getByRole("textbox", { name: "输入消息" });
    await expect(composer).toBeInViewport({ ratio: 1 });
    const layout = page.locator("[data-drawer-open]");
    await expect(layout).toHaveCSS("background-image", /radial-gradient\((?:ellipse )?at 50% 42%/);
    const originalComposer = (await composer.boundingBox())!;
    await expect(page.getByRole("button", { name: "上传合规资料" })).toBeInViewport({ ratio: 1 });
    await expect(page.locator('img[src="/artwork/chat-home-dog.webp"]')).toHaveJSProperty("naturalHeight", 250);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBeTruthy();
    await page.screenshot({ path: testInfo.outputPath("chat-home.png") });
    await page.getByRole("button", { name: "待办", exact: true }).click();
    const drawer = page.getByRole("dialog", { name: "待办与对话" });
    await expect(drawer).toBeInViewport({ ratio: 1 });
    await expect(drawer).toHaveCSS("animation-name", "none");
    await expect(drawer.getByRole("heading", { name: "需要你关注" })).toBeVisible();
    if (viewport.width >= 1040) {
      const [resized, panel] = await Promise.all([composer.boundingBox(), drawer.boundingBox()]);
      expect(resized!.x).toBeLessThan(originalComposer.x);
      expect(resized!.x + resized!.width).toBeLessThan(panel!.x);
    }
    await page.screenshot({ path: testInfo.outputPath("chat-drawer.png") });
  });
}

test("the homepage mascot follows the desktop pointer and can focus the composer", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const page = await context.newPage();
    await page.goto("/");
    const mascot = page.getByRole("button", { name: "聚焦消息输入" });
    await expect(mascot).toHaveAttribute("data-state", "ready", { timeout: 20_000 });
    await page.mouse.move(220, 140);
    const yaw = () => mascot.getAttribute("data-yaw").then(Number);
    await expect.poll(yaw).toBeGreaterThan(0.2);
    await page.mouse.move(1100, 630);
    await expect.poll(yaw).toBeLessThan(-0.2);
    await mascot.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("textbox", { name: "输入消息" })).toBeFocused();
  } finally {
    await context.close();
  }
});
