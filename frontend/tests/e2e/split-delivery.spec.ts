import { expect, test } from "@playwright/test";

test("shared calendar links to each delivery release and edits only the selected release", async ({ page }) => {
  await page.route("**/api/v1/**", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), "x-data-source": "backend" } });
  });
  await page.clock.setFixedTime(new Date("2026-12-08T08:00:00+08:00"));
  const initial = await (await page.request.get("/api/v1/delivery/schedule")).json();
  const base = initial.orders[0];
  const dealId = base.deal_id;
  const slots = [8, 15].map(day => ({
    label: "验收台",
    start: `2026-12-${String(day).padStart(2, "0")}T09:00:00+08:00`,
    end: `2026-12-${String(day).padStart(2, "0")}T11:00:00+08:00`,
  }));
  const firstInputs = { ...base.record.inputs, test_minutes: 60 };
  let secondInputs = { ...base.record.inputs, test_minutes: 90 };
  let revision = base.revision;
  const schedule = () => ({
    ...initial, slots: [], available_slots: [],
    working_hours: { timezone: "America/Los_Angeles", weekdays: [0, 1, 2, 3, 4], starts_at: "09:00", ends_at: "19:00" },
    orders: slots.map((slot, index) => ({
      ...base, revision, title: `${base.title} · 第 ${index + 1} 批`,
      release_number: index + 1, release_items: { "HL-C90": 3 },
      assignment: { ...base.assignment, slot, test_end: slot.end },
      record: { ...base.record, inputs: index === 0 ? firstInputs : secondInputs },
    })),
  });
  await page.route("**/api/v1/delivery/schedule", route => route.fulfill({ json: schedule() }));
  await page.route("**/delivery/preview", route => {
    expect(route.request().postDataJSON()).toMatchObject({ release_number: 2, inputs: { test_minutes: 45 } });
    return route.fulfill({ json: schedule() });
  });
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}/delivery`, route => {
    if (route.request().method() === "PUT") {
      const edit = route.request().postDataJSON();
      expect(edit.release_number).toBe(2);
      expect(edit.inputs.test_minutes).toBe(45);
      secondInputs = edit.inputs;
      revision += 1;
    }
    return route.fulfill({ json: {
      revision, phase: "ongoing", blockers: [], record: base.record,
    } });
  });

  await page.goto("/schedule");
  const firstDay = page.getByRole("button", { name: /12\/07.*1 项验收/ });
  const secondDay = page.getByRole("button", { name: /12\/14.*1 项验收/ });
  await expect(page.getByText("America/Los_Angeles", { exact: true })).toBeVisible();
  await expect(firstDay).toBeVisible();
  await firstDay.click();
  await expect(page.getByRole("dialog").getByRole("link", { name: /第 1 批/ }))
    .toHaveAttribute("href", `/twins/${dealId}?view=delivery&release=1`);
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await secondDay.click();
  await page.getByRole("dialog").getByRole("link", { name: /第 2 批/ }).click();
  const releases = page.getByRole("group", { name: "交付批次" });
  await expect(releases.getByRole("button", { name: /第 2 批/ })).toHaveAttribute("aria-pressed", "true");
  const timeline = page.getByRole("region", { name: "交付进度" });
  const modal = page.getByRole("dialog", { name: "编辑验收安排" });
  const duration = modal.getByLabel("验收时长");
  const openEdit = () => timeline.getByRole("button", { name: "编辑", exact: true }).click();
  await openEdit();
  await expect(duration).toHaveValue("90");
  await duration.fill("45");
  await modal.getByRole("button", { name: "预览修订安排" }).click();
  await modal.getByRole("button", { name: "确认修改" }).click();
  await expect(modal).toBeHidden();
  await releases.getByRole("button", { name: /第 1 批/ }).click();
  await openEdit();
  await expect(duration).toHaveValue("60");
  await page.keyboard.press("Escape");
  await releases.getByRole("button", { name: /第 2 批/ }).click();
  await openEdit();
  await expect(duration).toHaveValue("45");
});
