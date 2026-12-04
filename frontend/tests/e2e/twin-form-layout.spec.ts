import { expect, test } from "@playwright/test";

test("buyer confirmation fields have breathing room and preserve their submission", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const twinId = "10000000-0000-4000-8000-000000000001";
  const delivery = { revision: 3, phase: "awaiting_buyer", blockers: [], record: {} };
  await page.route(`**/api/v1/deals/${twinId}/delivery`, route => route.fulfill({ json: delivery }));
  let decision: Record<string, unknown> | undefined;
  await page.route(`**/api/v1/deals/${twinId}/delivery/decision`, async route => {
    decision = route.request().postDataJSON();
    await route.fulfill({ json: delivery });
  });
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto(`/twins/${twinId}?view=delivery`, { waitUntil: "domcontentloaded" });
  const section = page.getByRole("region", { name: "等待买方确认", exact: true });
  await expect(section).toBeVisible();
  const input = section.getByRole("textbox", { name: "买方回复或沟通记录（选填）" });
  const confirm = section.getByRole("button", { name: "确认买方已接受", exact: true });
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const inputBounds = (await input.boundingBox())!;
    const buttonBounds = (await confirm.boundingBox())!;
    expect(buttonBounds.y - inputBounds.y - inputBounds.height).toBeGreaterThanOrEqual(16);
    expect(buttonBounds.height).toBeGreaterThanOrEqual(width > 640 ? 36 : 44);
    expect(buttonBounds.height).toBeLessThanOrEqual(width > 640 ? 44 : 49);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await section.screenshot({ path: `/tmp/twin-buyer-form-${width}.png` });
  }
  await input.fill("买方邮件已确认接受报价。");
  await confirm.click();
  await expect.poll(() => decision).toMatchObject({ base_revision: 3, decision: "confirm_buyer", reason: "买方邮件已确认接受报价。" });
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/twins/10000000-0000-4000-8000-000000000002?view=delivery");
  const heading = page.getByRole("heading", { name: "验收与交付安排", exact: true });
  await expect(heading).toBeVisible();
  const header = page.locator("header").filter({ has: heading });
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 844 });
    expect((await header.boundingBox())!.height).toBeLessThan(100);
    expect(await heading.evaluate(element => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(18);
    await header.screenshot({ path: `/tmp/twin-timeline-header-${width}.png` });
  }
});
