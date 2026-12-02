import { expect, test } from "@playwright/test";

test.use({ launchOptions: { args: ["--enable-unsafe-swiftshader"] } });

for (const viewport of [{ width: 1280, height: 646 }, { width: 1468, height: 829 }, { width: 390, height: 844 }]) {
  test(`chat homepage and drawer fit ${viewport.width} × ${viewport.height}`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.route("**/api/v1/chat/conversations", route => route.request().method() === "GET" ? route.continue() : route.fulfill({ json: {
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
    await page.getByRole("button", { name: "对话", exact: true }).click();
    const drawer = page.getByRole("dialog", { name: "待办与对话" });
    await expect(drawer).toBeInViewport({ ratio: 1 });
    await expect(drawer).toHaveCSS("animation-name", "none");
    await expect(drawer.getByRole("heading", { name: /^需处理/ })).toBeVisible();
    if (viewport.width >= 1040) {
      const [resized, panel] = await Promise.all([composer.boundingBox(), drawer.boundingBox()]);
      expect(resized!.x).toBeLessThan(originalComposer.x);
      expect(resized!.x + resized!.width).toBeLessThan(panel!.x);
    }
    await page.screenshot({ path: testInfo.outputPath("chat-drawer.png") });
  });
}

test("the homepage mascot follows the desktop pointer without intercepting clicks", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const page = await context.newPage();
    await page.goto("/");
    const mascot = page.locator("[data-twin-dog]");
    await expect(mascot).toHaveAttribute("data-state", "ready", { timeout: 20_000 });
    await page.mouse.move(220, 140);
    const yaw = () => mascot.getAttribute("data-yaw").then(Number);
    await expect.poll(yaw).toBeGreaterThan(0.2);
    await page.mouse.move(1100, 630);
    await expect.poll(yaw).toBeLessThan(-0.2);
    await expect(mascot).toHaveAttribute("aria-hidden", "true");
    await expect(mascot).toHaveCSS("pointer-events", "none");
    const bounds = (await mascot.boundingBox())!;
    await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await expect(page.getByRole("textbox", { name: "输入消息" })).not.toBeFocused();
    await expect(page.getByRole("heading", { name: "今天想推进什么？" })).toBeVisible();
  } finally {
    await context.close();
  }
});

test("keyboard focus lights the whole homepage composer", async ({ page }) => {
  await page.goto("/");
  const input = page.getByRole("textbox", { name: "输入消息" });
  const composer = page.getByRole("group", { name: "消息编辑器" }).filter({ has: input });
  const idle = await composer.evaluate(element => getComputedStyle(element).boxShadow);
  await page.getByRole("button", { name: "添加 PDF" }).focus();
  await page.keyboard.press("Tab");
  await expect(input).toBeFocused();
  await expect(input).toHaveCSS("outline-style", "none");
  await expect(composer).not.toHaveCSS("box-shadow", idle);
});
