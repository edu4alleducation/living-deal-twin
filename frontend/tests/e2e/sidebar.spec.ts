import { expect, test, type Locator } from "@playwright/test";

async function expectBox(locator: Locator, property: "x" | "width", value: number) {
  await expect.poll(async () => (await locator.boundingBox())?.[property]).toBeCloseTo(value, 0);
}

test("hover previews the rail without moving content; pinning pushes content and survives navigation", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/twins");
  await page.mouse.move(800, 500);
  await expect(page.getByRole("heading", { name: "P100 工业泵 · 德国供货合作", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "用户菜单", exact: true })).toBeVisible();
  const shell = page.locator(".signal-app");
  const rail = page.getByRole("complementary", { name: "工作区导航" });
  const main = page.locator(".signal-main");
  const toggle = rail.locator(".rail-menu");
  await expect(shell).toHaveAttribute("data-navigation", "collapsed");
  await expectBox(rail, "width", 66);
  await expectBox(main, "x", 66);
  const originalWidth = (await main.boundingBox())!.width;
  expect(await rail.evaluate(element => Number.parseFloat(getComputedStyle(element).transitionDuration))).toBeGreaterThan(0);
  const mainTransition = await main.evaluate(element => ({
    duration: Number.parseFloat(getComputedStyle(element).transitionDuration),
    properties: getComputedStyle(element).transitionProperty,
  }));
  expect(mainTransition.duration).toBeGreaterThan(0);
  expect(mainTransition.properties === "all" || mainTransition.properties.includes("margin-left")).toBeTruthy();

  await page.mouse.move(30, 500);
  await expect(shell).toHaveAttribute("data-navigation", "preview");
  await expectBox(rail, "width", 218);
  await expectBox(main, "x", 66);
  await expectBox(main, "width", originalWidth);
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await page.screenshot({ path: "test-results/sidebar-hover.png", animations: "disabled" });

  await toggle.click();
  await expect(shell).toHaveAttribute("data-navigation", "pinned");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await page.mouse.move(800, 500);
  await expectBox(rail, "width", 218);
  await expectBox(main, "x", 218);
  await expectBox(main, "width", originalWidth - 152);
  await page.screenshot({ path: "test-results/sidebar-pinned.png", animations: "disabled" });

  await rail.getByRole("link", { name: "业务伙伴", exact: true }).click();
  await expect(page).toHaveURL(/\/companies$/);
  await expect(shell).toHaveAttribute("data-navigation", "pinned");
  await expectBox(main, "x", 218);
  await toggle.click();
  await expect(shell).toHaveAttribute("data-navigation", "collapsed");
  await expectBox(main, "x", 66);
  await expectBox(rail, "width", 66);

  await page.mouse.move(800, 500);
  await page.mouse.move(30, 500);
  await expect(shell).toHaveAttribute("data-navigation", "preview");
  await page.mouse.move(800, 500);
  await expect(shell).toHaveAttribute("data-navigation", "collapsed");
  await expectBox(main, "x", 66);
});

test("keyboard preview, pinning, Escape and reduced motion remain accessible", async ({ page }) => {
  await page.goto("/twins");
  await page.mouse.move(800, 500);
  const shell = page.locator(".signal-app");
  const toggle = page.locator(".rail-menu");
  await page.keyboard.press("Tab");
  await expect(toggle).toBeFocused();
  await expect(shell).toHaveAttribute("data-navigation", "preview");
  await page.keyboard.press("Space");
  await expect(shell).toHaveAttribute("data-navigation", "pinned");
  await page.keyboard.press("Space");
  await expect(shell).toHaveAttribute("data-navigation", "collapsed");
  await page.keyboard.press("Tab");
  await expect(shell).toHaveAttribute("data-navigation", "preview");
  await page.keyboard.press("Escape");
  await expect(toggle).toBeFocused();
  await expect(shell).toHaveAttribute("data-navigation", "collapsed");

  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(page.locator(".workspace-rail")).toHaveCSS("transition-duration", /^(0s)(, 0s)*$/);
  await expect(page.locator(".signal-main")).toHaveCSS("transition-duration", /^(0s)(, 0s)*$/);
});

test.describe("touch sidebar", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test("opens as a drawer and closes after selecting a page", async ({ page }) => {
    await page.goto("/twins");
    const shell = page.locator(".signal-app");
    const rail = page.getByRole("complementary", { name: "工作区导航" });
    const main = page.locator(".signal-main");
    const width = (await main.boundingBox())!.width;
    await rail.locator(".rail-menu").tap();
    await expectBox(rail, "width", 210);
    await expectBox(main, "x", 54);
    await expectBox(main, "width", width);
    await rail.getByRole("link", { name: "业务伙伴", exact: true }).tap();
    await expect(page).toHaveURL(/\/companies$/);
    await expect(shell).toHaveAttribute("data-navigation", "collapsed");
    await expectBox(rail, "width", 54);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  });
});
