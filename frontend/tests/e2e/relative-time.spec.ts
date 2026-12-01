import { expect, test } from "@playwright/test";
import { exactUpdateLabel, relativeUpdateLabel } from "../../src/lib/relative-time";

const now = Date.parse("2026-11-27T00:00:00.000Z");

test("relative update labels use stable Chinese time tiers", () => {
  expect(relativeUpdateLabel("2026-11-26T23:59:30.000Z", now)).toBe("刚刚");
  expect(relativeUpdateLabel("2026-11-26T23:59:00.000Z", now)).toBe("1 分钟前");
  expect(relativeUpdateLabel("2026-11-26T23:00:01.000Z", now)).toBe("59 分钟前");
  expect(relativeUpdateLabel("2026-11-26T22:00:00.000Z", now)).toBe("2 小时前");
  expect(relativeUpdateLabel("2026-11-26T00:00:00.000Z", now)).toBe("1 天前");
});

test("relative update labels clamp future values and reject invalid dates", () => {
  expect(relativeUpdateLabel("2026-11-27T00:01:00.000Z", now)).toBe("刚刚");
  expect(relativeUpdateLabel("not-a-date", now)).toBe("—");
});

test("exact update labels include localized date, time, and timezone", () => {
  const label = exactUpdateLabel("2026-11-27T00:00:00.000Z");
  expect(label).toMatch(/2026.*11.*27/);
  expect(label).toContain("08:00:00");
  expect(label).toContain("GMT+8");
  expect(exactUpdateLabel("not-a-date")).toBeUndefined();
});
