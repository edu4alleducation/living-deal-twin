import { expect, test } from "@playwright/test";

test.use({ contextOptions: { reducedMotion: "reduce" }, launchOptions: { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] } });
test.setTimeout(120_000);

const twin = "/twins/10000000-0000-4000-8000-000000000002?view=overview";

test("the homepage mascot faces lower when the pointer is centered", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  const dog = page.locator("[data-twin-dog]");
  await expect(dog).toHaveAttribute("data-state", "ready", { timeout: 15_000 });
  const box = (await dog.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await expect.poll(async () => Number(await dog.getAttribute("data-pitch"))).toBeCloseTo(.18, 1);
});

test("live dog rotates on input, stays idle, and leaves with the overview", async ({ page }) => {
  await page.addInitScript(() => {
    const original = window.createImageBitmap;
    const images: ImageBitmap[] = [];
    Object.defineProperty(window, "__dogBitmaps", { value: images });
    window.createImageBitmap = ((...args: unknown[]) =>
      Reflect.apply(original, window, args).then((image: ImageBitmap) => {
        images.push(image);
        return image;
      })) as typeof original;
  });
  await page.goto(twin, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("group", { name: "商机分身关联图" })).toBeVisible({ timeout: 60_000 });
  const dog = page.locator("[data-twin-dog]");
  await expect(dog).toHaveAttribute("data-state", "ready", { timeout: 15_000 });
  const canvas = dog.locator("canvas");
  await expect(canvas).toBeVisible();
  await expect(page.locator('[data-twin-dog] img[src*="blue-earth-still"]')).toBeHidden();
  const frames = () => dog.getAttribute("data-render-count").then(Number);
  const initial = await frames();
  await page.waitForTimeout(800);
  expect(await frames()).toBe(initial);
  expect(await page.evaluate(() => (window as unknown as { __dogBitmaps: ImageBitmap[] }).__dogBitmaps.length)).toBeGreaterThan(0);
  await page.screenshot({ path: "/tmp/live-3d-dog-desktop.png" });
  await page.getByRole("group", { name: "商机分身关联图" }).screenshot({ path: "/tmp/live-3d-dog-detail.png" });
  const before = await canvas.screenshot();
  const bounds = (await canvas.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * .8, bounds.y + bounds.height * .55, { steps: 5 });
  await page.mouse.up();
  expect(await dog.evaluate(element => getComputedStyle(element).outlineStyle)).toBe("none");
  expect(await dog.evaluate(element => getComputedStyle(element, "::after").content)).toBe("none");
  await expect.poll(frames).toBeGreaterThan(initial);
  expect((await canvas.screenshot()).equals(before)).toBe(false);
  await page.getByRole("group", { name: "商机分身关联图" }).screenshot({ path: "/tmp/live-3d-dog-rotated.png" });
  await dog.focus();
  const rotated = await frames();
  await page.keyboard.press("ArrowLeft");
  await expect.poll(frames).toBeGreaterThan(rotated);
  await page.getByRole("button", { name: "报价与交付", exact: true }).click();
  await expect(dog).toHaveCount(0);
  await expect.poll(() => page.evaluate(() =>
    (window as unknown as { __dogBitmaps: ImageBitmap[] }).__dogBitmaps.every(image => image.width === 0)
  )).toBe(true);
  await expect(page.locator('img[src*="clipboard"]')).toHaveCount(0);
  await page.getByRole("button", { name: "概览", exact: true }).click();
  await expect(dog).toHaveAttribute("data-state", "ready", { timeout: 15_000 });
});

test("the approved still stays visible when the 3D model cannot load", async ({ page }) => {
  await page.route("**/artwork/twin-dog/blue-earth-dog.glb", route => route.abort());
  await page.goto(twin, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("group", { name: "商机分身关联图" })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator("[data-twin-dog]")).toHaveAttribute("data-state", "unavailable", { timeout: 15_000 });
  const still = page.locator('[data-twin-dog] img[src*="blue-earth-still"]');
  await expect(still).toBeVisible();
  expect(await still.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
  await page.screenshot({ path: "/tmp/twin-dog-front-fallback.png" });
  await page.getByRole("button", { name: "查看风险", exact: true }).click();
  await expect(page.getByRole("button", { name: "查看风险", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("a lost WebGL context returns to the still without breaking the overview", async ({ page }) => {
  await page.goto(twin, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("group", { name: "商机分身关联图" })).toBeVisible({ timeout: 60_000 });
  const dog = page.locator("[data-twin-dog]");
  await expect(dog).toHaveAttribute("data-state", "ready", { timeout: 15_000 });
  await dog.locator("canvas").evaluate((canvas: HTMLCanvasElement) => {
    const gl = canvas.getContext("webgl2");
    const extension = gl?.getExtension("WEBGL_lose_context");
    if (!extension) throw new Error("Test browser cannot trigger real WebGL context loss");
    extension.loseContext();
  });
  await expect(dog).toHaveAttribute("data-state", "unavailable", { timeout: 15_000 });
  await expect(page.locator('[data-twin-dog] img[src*="blue-earth-still"]')).toBeVisible();
  await page.getByRole("button", { name: "查看风险", exact: true }).click();
  await expect(page.getByRole("button", { name: "查看风险", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("vertical touch scrolling passes through the live dog", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
  try {
    const page = await context.newPage();
    await page.goto(twin, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("group", { name: "商机分身关联图" })).toBeVisible({ timeout: 60_000 });
    const dog = page.locator("[data-twin-dog]");
    await expect(dog).toHaveAttribute("data-state", "ready", { timeout: 15_000 });
    const tabScroll = page.locator('[data-twin-tab-content]');
    await expect.poll(() => tabScroll.evaluate(element => element.scrollHeight - element.clientHeight)).toBeGreaterThan(0);
    await page.screenshot({ path: "/tmp/live-3d-dog-mobile.png", fullPage: true });
    const bounds = (await dog.locator("canvas").boundingBox())!;
    const x = bounds.x + bounds.width / 2;
    const y = bounds.y + bounds.height / 2;
    const initial = await tabScroll.evaluate(element => element.scrollTop);
    const input = await context.newCDPSession(page);
    await input.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    for (let step = 1; step <= 6; step++) {
      await input.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + step * 12, y }] });
    }
    await input.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect.poll(async () => Math.abs(Number(await dog.getAttribute("data-yaw")))).toBeGreaterThan(.05);
    const touchYaw = Number(await dog.getAttribute("data-yaw"));
    await page.waitForTimeout(200);
    expect(Math.abs(Number(await dog.getAttribute("data-yaw")) - touchYaw)).toBeLessThan(.001);
    await input.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    for (let step = 1; step <= 12; step++) {
      await input.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y - step * 18 }] });
      await page.waitForTimeout(16);
    }
    await input.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect.poll(() => tabScroll.evaluate(element => element.scrollTop)).toBeGreaterThan(initial);
    await input.detach();
  } finally {
    await context.close();
  }
});

test("dog starts at its resting pitch and follows the cursor across the graph without rendering while idle", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(twin, { waitUntil: "domcontentloaded" });
  const graph = page.getByRole("group", { name: "商机分身关联图" });
  await expect(graph).toBeVisible({ timeout: 60_000 });
  const dog = graph.locator("[data-twin-dog]");
  await expect(dog).toHaveAttribute("data-state", "ready", { timeout: 15_000 });
  const yaw = () => dog.getAttribute("data-yaw").then(Number);
  const pitch = () => dog.getAttribute("data-pitch").then(Number);
  const frames = () => dog.getAttribute("data-render-count").then(Number);
  const orbit = graph.locator("[data-orbit-stage]");
  const partner = graph.getByRole("button", { name: "查看交易方资料", exact: true });
  await expect(partner).toBeVisible();
  expect(await yaw()).toBeCloseTo(0, 3);
  expect(await pitch()).toBeCloseTo(.3, 2);
  await graph.screenshot({ path: "/tmp/twin-dog-tracking-default.png" });

  const graphBounds = (await graph.boundingBox())!;
  const orbitBounds = (await orbit.boundingBox())!;
  const partnerBounds = (await partner.boundingBox())!;
  await page.mouse.move(graphBounds.x + graphBounds.width - 4, graphBounds.y + graphBounds.height / 2);
  await expect.poll(yaw).toBeLessThan(-.5);
  await page.mouse.move(orbitBounds.x + 18, orbitBounds.y + 18);
  await expect.poll(yaw).toBeGreaterThan(.15);
  await expect.poll(pitch).toBeLessThan(-.35);
  await expect.poll(pitch).toBeGreaterThan(-.65);
  await page.mouse.move(orbitBounds.x + orbitBounds.width / 2, orbitBounds.y + orbitBounds.height - 18);
  await expect.poll(pitch).toBeGreaterThan(.74);
  const bottomPitch = await pitch();
  await graph.screenshot({ path: "/tmp/twin-dog-tracking-bottom.png" });
  await page.mouse.move(orbitBounds.x + 18, orbitBounds.y + orbitBounds.height - 18);
  await expect.poll(yaw).toBeGreaterThan(.4);
  await expect.poll(pitch).toBeGreaterThan(.74);
  await graph.screenshot({ path: "/tmp/twin-dog-tracking-lower-diagonal.png" });

  await page.mouse.move(partnerBounds.x + partnerBounds.width / 2, partnerBounds.y + partnerBounds.height * .75);
  await expect.poll(pitch).toBeGreaterThan(bottomPitch);
  await graph.screenshot({ path: "/tmp/twin-dog-tracking-partner.png" });

  await page.mouse.move(graphBounds.x + graphBounds.width + 16, graphBounds.y + graphBounds.height / 2);
  await expect.poll(async () => Math.abs(await yaw())).toBeLessThan(.002);
  await expect.poll(async () => Math.abs((await pitch()) - .3)).toBeLessThan(.002);
  await expect.poll(() => dog.getAttribute("data-pending-frame")).toBe("0");
  const idle = await frames();
  await page.waitForTimeout(300);
  expect(await frames()).toBe(idle);
});
