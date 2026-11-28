import { expect, test, type Page } from "@playwright/test";

async function mockCollections(page: Page) {
  for (const collection of ["deals", "companies"]) {
    await page.route(new RegExp(`/api/v1/${collection}(?:\\?.*)?$`), async route => {
      const url = new URL(route.request().url());
      const seedUrl = new URL(url);
      seedUrl.searchParams.delete("cursor");
      seedUrl.searchParams.delete("q");
      const response = await route.fetch({ url: seedUrl.href });
      const body = await response.json();
      const base = body.items[0];
      const filtered = url.searchParams.has("q");
      const second = url.searchParams.get("cursor") === "scroll-page-two";
      const count = filtered ? 3 : second ? 7 : 10;
      const items = Array.from({ length: count }, (_, i) => collection === "deals" ? {
        ...base,
        id: `10000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
        title: `滚动商机 ${second ? "二" : "一"} ${i + 1} · 工业设备采购与验收合作`,
      } : {
        ...base,
        id: `00000000-0000-4000-8000-${String(i + 11).padStart(12, "0")}`,
        legal_name: `滚动公司 ${second ? "二" : "一"} ${i + 1}`,
        description: "工业设备与国际供应链合作。",
      });
      await route.fulfill({ response, json: { ...body, items, total: filtered ? 3 : 17, next_cursor: filtered || second ? null : "scroll-page-two" } });
    });
  }
  await page.route("**/api/v1/compliance/library/search?*", async route => {
    const url = new URL(route.request().url());
    const pageIndex = Number(url.searchParams.get("page") ?? 1);
    const filtered = url.searchParams.has("q");
    const count = filtered ? 3 : pageIndex === 1 ? 10 : 7;
    await route.fulfill({ json: { total: filtered ? 3 : 17, page: pageIndex, page_size: 10,
      items: Array.from({ length: count }, (_, i) => ({
        id: `scroll-doc-${pageIndex}-${i}`,
        title: `合规文件 ${pageIndex}-${i + 1} · 产品合规要求与供应商证据`, description: "需要核对的产品资料。",
        countries: ["DE"], document_type: "uploaded_pdf",
        twins: [], products: [], companies: [], sources: [], reference: null, in_workspace: true,
      })),
    } });
  });
}

for (const width of [1366, 390]) {
  test(`collection titles and searches stay visible while lists scroll at ${width}px`, async ({ page }, testInfo) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mockCollections(page);
    for (const collection of [
      { name: "twins", path: "/twins", title: "商机分身", search: "搜索机会", marker: "data-twin-list-scroll" },
      { name: "companies", path: "/companies", title: "业务伙伴", search: "搜索公司", marker: "data-company-list-scroll" },
      { name: "compliance", path: "/compliance", title: "合规资料库", search: "搜索合规资料", marker: "data-compliance-list-scroll" },
    ]) {
      await page.goto(collection.path, { waitUntil: "domcontentloaded" });
      const heading = page.getByRole("heading", { name: collection.title, exact: true });
      await expect(heading).toBeVisible();
      if (width === 390 && collection.name === "twins") {
        const launcher = page.getByRole("complementary", { name: "工作区导航" }).getByRole("button", { name: "问商机分身" });
        await launcher.click();
        const chat = page.getByRole("dialog", { name: "商机分身聊天" });
        await chat.getByRole("button", { name: "关闭聊天" }).click();
        await expect(launcher).toBeFocused();
      }
      const search = page.getByRole(collection.name === "compliance" ? "searchbox" : "textbox", { name: collection.search, exact: true });
      if (collection.name !== "compliance") {
        await expect(page.getByRole("heading", { name: "我的商机分身", exact: true })).toHaveCount(0);
      }
      await expect(page.getByText("显示 1–10 条，共 17 条", { exact: true })).toBeVisible();
      if (collection.name === "compliance") {
        await page.locator('section[aria-label="合规资料库"]').scrollIntoViewIfNeeded();
      }
      const footerName = collection.name === "twins" ? "商机列表分页" : collection.name === "companies" ? "公司列表分页" : "合规资料分页";
      const footer = page.getByRole("navigation", { name: footerName, exact: true });
      await expect(footer).toBeInViewport({ ratio: 1 });
      const scroll = page.locator(`[${collection.marker}]`);
      await expect.poll(() => scroll.evaluate(element => element.scrollHeight - element.clientHeight)).toBeGreaterThan(0);
      const before = { heading: (await heading.boundingBox())!, search: (await search.boundingBox())!, y: await page.evaluate(() => scrollY) };
      await scroll.hover();
      await page.mouse.wheel(0, 450);
      await expect.poll(() => scroll.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
      expect(Math.abs((await heading.boundingBox())!.y - before.heading.y)).toBeLessThan(1);
      expect(Math.abs((await search.boundingBox())!.y - before.search.y)).toBeLessThan(1);
      expect(await page.evaluate(() => scrollY)).toBe(before.y);
      await expect(heading).toBeInViewport();
      await expect(search).toBeInViewport();
      await expect(footer).toBeInViewport({ ratio: 1 });
      await page.screenshot({ path: testInfo.outputPath(`collection-scroll-${collection.name}-${width}.png`) });
      await scroll.focus();
      await page.keyboard.press("End");
      await expect.poll(() => scroll.evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThan(2);
      expect(await page.evaluate(() => scrollY)).toBe(before.y);
      await footer.getByRole("button", { name: "下一页", exact: true }).click();
      await expect(page.getByText("第 2 页，共 2 页", { exact: true })).toBeVisible();
      await expect.poll(() => scroll.evaluate(element => element.scrollTop)).toBeLessThanOrEqual(2);
      await search.fill("筛选");
      await expect(page.getByText("显示 1–3 条，共 3 条", { exact: true })).toBeVisible();
      await expect.poll(() => scroll.evaluate(element => element.scrollTop)).toBeLessThanOrEqual(2);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);

      await search.clear();
      await expect(page.getByText("显示 1–10 条，共 17 条", { exact: true })).toBeVisible();
      await scroll.hover();
      await scroll.focus();
      await page.keyboard.press("End");
      await expect.poll(() => scroll.evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThan(2);
      const documentTop = await page.evaluate(() => scrollY);
      await page.mouse.wheel(0, 800);
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      expect(await page.evaluate(() => scrollY)).toBe(documentTop);
    }
  });
}
