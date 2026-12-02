import { expect, test } from "@playwright/test";

// Existing local preview fixtures cover both layouts without changing shared data.
for (const scenario of ["single", "branches"] as const) {
  test(`${scenario} timeline keeps connected markers and the approved continuation geometry`, async ({ page }, testInfo) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/dev/timeline-preview?scenario=${scenario}`);
    const timeline = page.getByRole("list", { name: "时间日志", exact: true });
    await expect(timeline).toBeVisible();
    const branches = timeline.getByRole("list", { name: "备选行动", exact: true });
    if (scenario === "single") {
      await expect(branches).toHaveCount(0);
      await expect(timeline.getByRole("region", { name: "下一步", exact: true })).toBeVisible();
    } else {
      await expect(branches.getByRole("button")).toHaveCount(3);
      for (const title of ["视频验收", "改期现场验收", "委托现场代表"]) {
        await expect(branches.getByRole("button", { name: title, exact: true })).toBeVisible();
      }
      await expect(timeline.getByRole("region", { name: "下一步", exact: true })).toHaveCount(0);
    }

    for (const viewport of [{ width: 1466, height: 826 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      const edges = page.locator("path[data-progress-edge]");
      await expect(edges.first()).toHaveAttribute("d", /^M /);
      await expect.poll(async () => page.locator("svg:has(path[data-progress-edge])").evaluate(svg => {
        const root = svg.parentElement!;
        return [...svg.querySelectorAll<SVGPathElement>("path[data-progress-edge]")].every(edge => {
          const startMarker = root.querySelector(`[data-progress-id="${edge.dataset.from}"] [data-progress-dot]`);
          const endMarker = root.querySelector(`[data-progress-id="${edge.dataset.to}"] [data-progress-dot]`);
          if (!startMarker || !endMarker || !edge.getAttribute("d")) return false;
          const matrix = edge.getScreenCTM();
          if (!matrix) return false;
          return [[0, startMarker], [edge.getTotalLength(), endMarker]].every(([length, marker]) => {
            const point = edge.getPointAtLength(length as number);
            const screen = new DOMPoint(point.x, point.y).matrixTransform(matrix);
            const bounds = (marker as Element).getBoundingClientRect();
            return Math.abs(screen.x - bounds.x - bounds.width / 2) <= 1
              && Math.abs(screen.y - bounds.y - bounds.height / 2) <= 1;
          });
        });
      })).toBe(true);

      const forks = page.locator('path[data-progress-edge][data-branch="true"]');
      await expect(forks).toHaveCount(scenario === "branches" ? 3 : 0);
      for (const edge of await edges.all()) {
        const recorded = await edge.getAttribute("data-recorded") === "true";
        await expect(edge).toHaveCSS("stroke-dasharray", recorded ? "none" : "4px, 4px");
        const geometry = await edge.getAttribute("d");
        expect(geometry).not.toMatch(/[CQAS]/);
        if (await edge.getAttribute("data-branch")) expect(geometry).toMatch(/^M .* V .* H .* V /);
        else expect(geometry).toMatch(/^M .* L /);
      }
      // Stages remain luminous; unresolved stages use a distinct amber marker.
      const stageMarker = timeline.locator('[data-path="actual"] [data-progress-dot]').first();
      await expect(stageMarker).not.toHaveCSS("box-shadow", "none");
      if (scenario === "branches") {
        const issueMarker = timeline.locator('[data-tone="issue"] > [data-progress-dot]').first();
        await expect(issueMarker).not.toHaveCSS("background-color", await stageMarker.evaluate(element => getComputedStyle(element).backgroundColor));
        await expect(issueMarker).not.toHaveCSS("box-shadow", "none");
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await expect(page.getByRole("navigation", { name: "商机详情" })).toBeInViewport();
      await expect(page.getByText("完整时间日志", { exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: /去查看报价资料|打开相关页面/ })).toHaveCount(0);
      await page.screenshot({ path: testInfo.outputPath(`${scenario}-${viewport.width}.png`) });
    }
  });
}
