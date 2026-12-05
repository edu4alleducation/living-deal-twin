import { expect, test, type Locator, type Page } from "@playwright/test";

test.use({ contextOptions: { reducedMotion: "reduce" }, launchOptions: { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] } });
test.setTimeout(120_000);

const seedTwin = "/twins/10000000-0000-4000-8000-000000000001?view=overview";
const deliveryTwin = "/twins/10000000-0000-4000-8000-000000000002?view=overview";
const groupName = "商机分身关联图";

type Box = {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
  radius: number;
};

type Layout = {
  dog: Box;
  controls: Record<string, Box>;
};

function overlap(left: Box, right: Box) {
  return left.left < right.right && left.right > right.left &&
    left.top < right.bottom && left.bottom > right.top;
}

async function openOverview(page: Page, url: string) {
  await page.goto(url, { waitUntil: "domcontentloaded" });
  const graph = page.getByRole("group", { name: groupName });
  await expect(graph).toBeVisible({ timeout: 60_000 });
  await expect(graph.locator("[data-twin-dog]")).toBeVisible({ timeout: 60_000 });
  return graph;
}

async function readLayout(graph: Locator): Promise<Layout> {
  const layout = await graph.evaluate((root) => {
    const toBox = (element: Element): Box => {
      const rect = element.getBoundingClientRect();
      return {
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
        centerX: rect.left + rect.width / 2,
        centerY: rect.top + rect.height / 2,
        radius: parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0,
      };
    };
    const dog = root.querySelector("[data-twin-dog]");
    if (!dog) throw new Error("Twin dog is missing");
    const controls = Object.fromEntries(Array.from(root.querySelectorAll<HTMLElement>("[data-node]")).map((element) => [
      element.dataset.node,
      toBox(element),
    ])) as Record<string, Box>;
    return { dog: toBox(dog), controls };
  });
  return layout as Layout;
}

test("overview uses four compact controls on one circular path around the dog", async ({ page }) => {
  const graph = await openOverview(page, deliveryTwin);

  await expect(graph.locator("[data-graph-lines], [data-graph-ports]")).toHaveCount(0);
  const controls = graph.locator("[data-node]");
  await expect(controls).toHaveCount(4);
  await expect(graph.locator("[data-node-count]")).toHaveCount(4);
  await expect(graph.locator("[data-node-count]:visible")).toHaveCount(4);
  await expect(graph.locator("[data-node-count][data-pending=true]")).toHaveCount(0);
  await expect(page.locator('[role="tooltip"]:visible')).toHaveCount(0);

  for (const count of await graph.locator("[data-node-count]").all()) {
    await expect(count).toHaveText(/^\d+$/);
  }

  const layout = await readLayout(graph);
  const ring = (await graph.locator("[data-orbit-path]").boundingBox())!;
  expect(Math.abs(ring.width - ring.height)).toBeLessThan(1);
  for (const control of Object.values(layout.controls)) {
    const radius = Math.hypot(control.centerX - layout.dog.centerX, control.centerY - layout.dog.centerY);
    expect(Math.abs(radius - ring.width / 2)).toBeLessThan(2);
  }
  const directions = { requirements: [0, -1], risks: [1, 0], compliance: [-1, 0], evidence: [0, 1] };
  for (const [id, [x, y]] of Object.entries(directions)) {
    const control = layout.controls[id];
    expect(control, id + " control is missing").toBeTruthy();
    expect(control.width).toBeGreaterThanOrEqual(44);
    expect(control.height).toBeGreaterThanOrEqual(44);
    expect(Math.abs(control.width - control.height)).toBeLessThanOrEqual(2);
    expect(control.radius).toBeGreaterThanOrEqual(Math.min(control.width, control.height) / 2 - 1);
    expect(control.centerX - layout.dog.centerX).toBeCloseTo(x * ring.width / 2, 0);
    expect(control.centerY - layout.dog.centerY).toBeCloseTo(y * ring.height / 2, 0);
    // The camera fit check verifies the rendered dog stays within 90% of its transparent canvas.
    const distance = Math.hypot(control.centerX - layout.dog.centerX, control.centerY - layout.dog.centerY);
    expect(distance - control.width / 2, id + " leaves central breathing space").toBeGreaterThan(Math.min(layout.dog.width, layout.dog.height) * .45 + 2);
  }
});

test("control tooltip exposes name and status, Escape dismisses it, and selection updates the inspector", async ({ page }) => {
  const graph = await openOverview(page, seedTwin);
  const requirements = graph.locator('[data-node="requirements"]');
  const descriptionIds = (await requirements.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
  expect(descriptionIds.length, "pending status should have an accessible description").toBeGreaterThan(0);
  for (const id of descriptionIds) {
    const description = page.locator("[id=" + JSON.stringify(id) + "]");
    await expect(description).toContainText(/待处理|来源/);
    await expect(requirements).toHaveAccessibleDescription(/待处理|来源/);
  }

  await requirements.hover();
  const tooltip = page.locator('[role="tooltip"]:visible');
  await expect(tooltip).toHaveCount(1);
  await expect(tooltip).toContainText("产品适配");
  await expect(tooltip).toContainText(/待处理|来源/);
  const tipBounds = (await tooltip.boundingBox())!;
  await page.mouse.move(tipBounds.x + tipBounds.width / 2, tipBounds.y + tipBounds.height / 2, { steps: 5 });
  await expect(tooltip).toHaveCount(1);
  await page.screenshot({ path: "/tmp/twin-moons-hover-desktop.png", fullPage: true });

  await page.mouse.move(1, 1);
  await expect(page.locator('[role="tooltip"]:visible')).toHaveCount(0);
  await requirements.focus();
  await expect(page.locator('[role="tooltip"]:visible')).toHaveCount(1);
  await graph.locator('[data-node="risks"]').hover();
  await expect(page.locator('[role="tooltip"]:visible')).toContainText("风险");
  await page.mouse.move(1, 1);
  await expect(page.locator('[role="tooltip"]:visible')).toContainText("产品适配");
  await graph.locator('[data-node="risks"]').hover();
  await page.keyboard.press("Shift+Tab");
  await page.waitForTimeout(250);
  await expect(page.locator('[role="tooltip"]:visible')).toContainText("风险");
  await page.keyboard.press("Escape");
  await expect(page.locator('[role="tooltip"]:visible')).toHaveCount(0);

  const risks = graph.locator('[data-node="risks"]');
  await risks.click();
  await expect(risks).toHaveAttribute("aria-pressed", "true");
  await expect(requirements).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("#twin-inspector").getByRole("heading", { name: "风险", exact: true })).toBeVisible();
});

test("only pending counts get a glowing badge", async ({ page }) => {
  const graph = await openOverview(page, seedTwin);
  const expectedPending = {
    requirements: 1,
    risks: 2,
    compliance: 1,
  };

  for (const [id, count] of Object.entries(expectedPending)) {
    const control = graph.locator('[data-node="' + id + '"]');
    await expect(control.locator("[data-node-count]")).toHaveText(String(count));
    await expect(control.locator("[data-node-count][data-pending=true]")).toHaveCount(1);
  }
  const evidence = graph.locator('[data-node="evidence"]');
  await expect(evidence.locator("[data-node-count]")).toHaveText(/^\d+$/);
  await expect(evidence.locator("[data-node-count][data-pending=true]")).toHaveCount(0);
  const pending = graph.locator("[data-node-count][data-pending=true]");
  await expect(pending).toHaveCount(3);
  await expect(graph.locator("[data-warning-dot]")).toHaveCount(0);
  const neutralBackground = await evidence.locator("[data-node-count]").evaluate(element => getComputedStyle(element).backgroundImage);
  for (const badge of await pending.all()) {
    expect(await badge.evaluate(element => getComputedStyle(element).backgroundImage)).not.toBe(neutralBackground);
  }
});

test("mobile tap selects a control without scrolling or overflowing the viewport", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
  const page = await context.newPage();
  try {
  const graph = await openOverview(page, seedTwin);
  const initialScroll = await page.evaluate(() => window.scrollY);
  const risks = graph.locator('[data-node="risks"]');

  await risks.tap();
  await expect(risks).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#twin-inspector")).toBeVisible();
  const tooltip = page.locator('[role="tooltip"]:visible');
  await expect(tooltip).toHaveCount(1);
  await expect(tooltip).toContainText("风险");

  const layout = await readLayout(graph);
  const tooltipBox = await tooltip.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
    };
  });
  for (const control of Object.values(layout.controls)) {
    expect(control.left).toBeGreaterThanOrEqual(0);
    expect(control.right).toBeLessThanOrEqual(390);
    expect(control.top).toBeGreaterThanOrEqual(0);
    expect(control.bottom).toBeLessThanOrEqual(844);
    // The camera fit check verifies the rendered dog stays within 90% of its transparent canvas.
    const distance = Math.hypot(control.centerX - layout.dog.centerX, control.centerY - layout.dog.centerY);
    expect(distance - control.width / 2).toBeGreaterThan(Math.min(layout.dog.width, layout.dog.height) * .45 + 2);
  }
  expect(tooltipBox.left).toBeGreaterThanOrEqual(0);
  expect(tooltipBox.right).toBeLessThanOrEqual(390);
  expect(tooltipBox.top).toBeGreaterThanOrEqual(0);
  expect(tooltipBox.bottom).toBeLessThanOrEqual(844);
  expect(overlap({
    ...tooltipBox,
    width: tooltipBox.right - tooltipBox.left,
    height: tooltipBox.bottom - tooltipBox.top,
    centerX: 0,
    centerY: 0,
    radius: 0,
  }, layout.dog)).toBe(false);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(await page.evaluate(() => window.scrollY)).toBe(initialScroll);
  await page.screenshot({ path: "/tmp/twin-moons-mobile.png", fullPage: true });
  await graph.locator("[data-twin-dog]").tap();
  await expect(page.locator('[role="tooltip"]:visible')).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("moons orbit slowly with upright controls, continue through hover and focus, and respect reduced motion", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const graph = await openOverview(page, deliveryTwin);
  const sample = () => graph.evaluate((root) => {
    const dog = root.querySelector("[data-twin-dog]")!.getBoundingClientRect();
    const moon = root.querySelector('[data-node="requirements"]')!.getBoundingClientRect();
    return { time: performance.now(), x: moon.x + moon.width / 2 - dog.x - dog.width / 2,
      y: moon.y + moon.height / 2 - dog.y - dog.height / 2, width: moon.width };
  });
  const before = await sample();
  await page.waitForTimeout(1200);
  const after = await sample();
  const a = Math.atan2(before.y, before.x), b = Math.atan2(after.y, after.x);
  const speed = Math.abs(Math.atan2(Math.sin(b-a), Math.cos(b-a))) * 1000 / (after.time - before.time);
  expect(speed).toBeGreaterThan(.012);
  expect(speed).toBeLessThan(.07);
  expect(Math.abs(after.width - before.width)).toBeLessThan(1);
  expect(await graph.locator("[data-dog-ripple]").count()).toBeGreaterThanOrEqual(2);
  expect(await graph.locator("[data-dog-ripple]").evaluateAll(rings => rings.some(r => Number(getComputedStyle(r).opacity) > .01))).toBe(true);

  await graph.locator("[data-orbit-stage]").hover();
  const paused = await sample();
  await page.waitForTimeout(350);
  const held = await sample();
  expect(Math.hypot(held.x-paused.x, held.y-paused.y)).toBeGreaterThan(1);
  const requirements = graph.locator('[data-node="requirements"]');
  await requirements.focus();
  await page.mouse.move(1, 1);
  const focused = await sample();
  const tipBefore = (await page.getByRole("tooltip").boundingBox())!;
  await page.waitForTimeout(350);
  const focusHeld = await sample();
  expect(Math.hypot(focusHeld.x-focused.x, focusHeld.y-focused.y)).toBeGreaterThan(1);
  const tipAfter = (await page.getByRole("tooltip").boundingBox())!;
  expect(Math.hypot(tipAfter.x-tipBefore.x, tipAfter.y-tipBefore.y)).toBeGreaterThan(.5);
  await page.screenshot({ path: "/tmp/twin-orbit-continuous-page.png", fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole("button", { name: "查看交易方资料", exact: true }).focus();
  const resumed = await sample();
  await page.waitForTimeout(600);
  const moving = await sample();
  expect(Math.hypot(moving.x-resumed.x, moving.y-resumed.y)).toBeGreaterThan(1);

  await page.emulateMedia({ reducedMotion: "reduce" });
  const reduced = await sample();
  await page.waitForTimeout(350);
  const still = await sample();
  expect(Math.hypot(still.x-reduced.x, still.y-reduced.y)).toBeLessThan(.3);
  expect(await graph.locator("[data-dog-ripple]").evaluateAll(rings => rings.every(r => getComputedStyle(r).animationName === "none"))).toBe(true);
});
