import { expect, test } from "@playwright/test";

test("settings persists responsibilities and descriptions, and keeps member controls on Team", async ({ page }) => {
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "工作区设置", exact: true })).toBeVisible();
  for (const href of ["/settings/team", "/settings/responsibilities", "/settings/connections", "/settings/rules", "/settings/workspace"]) {
    await expect(page.locator(`nav[aria-label="工作区设置分区"] a[href="${href}"]`)).toBeVisible();
  }

  await page.locator('a[href="/settings/rules"]').click();
  await expect(page).toHaveURL(/\/settings\/rules$/);
  await expect(page.locator("h1")).toHaveText("规则");
  const escalationHours = page.getByLabel("核验升级时限（小时）");
  await expect(escalationHours).toHaveValue("24");
  await escalationHours.fill("48");
  await page.getByRole("checkbox", { name: /报价前要求核对负面新闻/ }).check();
  const session = await (await page.request.get("/api/v1/session")).json() as { csrf_token: string };
  const currentSettings = await (await page.request.get("/api/v1/workspace/onboarding")).json() as { settings: Record<string, unknown> };
  const ownerLabels = { ...(currentSettings.settings.owner_labels as Record<string, string>), bd: "客户拓展" };
  const changedLabels = { ...currentSettings.settings, owner_labels: ownerLabels };
  const changed = await page.request.put("/api/v1/workspace/onboarding/settings", {
    headers: { "X-CSRF-Token": session.csrf_token, "Idempotency-Key": "settings-owner-label-race" },
    data: changedLabels,
  });
  expect(changed.ok()).toBeTruthy();
  await page.getByRole("button", { name: "保存规则设置", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("已保存");

  await page.getByRole("link", { name: "返回设置", exact: true }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await page.locator('a[href="/settings/responsibilities"]').click();
  await expect(page).toHaveURL(/\/settings\/responsibilities$/);
  await expect(page.locator("h1")).toHaveText("职责与分工");
  await expect(page.getByText("流程规则", { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("业务发展职责名称")).toHaveValue("客户拓展");
  await page.getByRole("button", { name: "添加协作事项", exact: true }).click();
  await page.getByLabel("额外职责名称-1").fill("物流协作");
  await page.getByLabel("额外职责说明-1").fill("维护运输与到货信息。");
  await page.getByRole("button", { name: "保存职责设置", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("已保存");

  await page.reload();
  await expect(page.getByLabel("业务发展职责名称")).toHaveValue("客户拓展");
  await expect(page.getByLabel("额外职责名称-1")).toHaveValue("物流协作");
  await expect(page.getByLabel("额外职责说明-1")).toHaveValue("维护运输与到货信息。");

  await page.goto("/settings/team");
  await expect(page.locator("h1")).toHaveText("团队与成员");
  const description = page.getByLabel(/的业务职责说明/).first();
  await description.fill("");
  await page.getByRole("button", { name: "保存成员说明", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("已保存");
  await page.reload();
  await expect(page.getByLabel(/的业务职责说明/).first()).toHaveValue("");

  await page.goto("/settings/connections");
  await expect(page.getByRole("heading", { name: "连接", exact: true })).toBeVisible();
  await expect(page.getByText("海外业务协作群", { exact: true })).toBeVisible();
  await expect(page.getByText("授权新成员", { exact: true })).toHaveCount(0);
});

test("non-owner sessions cannot edit responsibilities", async ({ page }) => {
  await page.goto("/settings/team");
  const session = await (await page.request.get("/api/v1/session")).json() as { csrf_token: string; user: { id: string } };
  const members = await (await page.request.get("/api/v1/members")).json() as { items: Array<{ id: string; user_id: string; revision: number }> };
  const current = members.items.find((member) => member.user_id === session.user.id);
  expect(current).toBeTruthy();
  const headers = { "X-CSRF-Token": session.csrf_token, "Idempotency-Key": "settings-permission-test" };
  const backup = await page.request.post("/api/v1/members", { headers, data: { feishu_open_id: "ou_settings_backup_owner", role: "owner" } });
  expect(backup.ok()).toBeTruthy();
  const demoted = await page.request.patch(`/api/v1/members/${current!.id}`, { headers: { ...headers, "Idempotency-Key": "settings-permission-demote" }, data: { base_revision: current!.revision, role: "editor" } });
  expect(demoted.ok()).toBeTruthy();

  await page.goto("/settings/responsibilities");
  await expect(page.getByText(/当前账号没有查看职责与分工的权限/)).toBeVisible();
  await expect(page.getByLabel("业务发展职责名称")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "保存职责设置", exact: true })).toHaveCount(0);
  await page.goto("/settings/rules");
  await expect(page.getByText(/当前账号没有查看核验规则的权限/)).toBeVisible();
  await expect(page.getByLabel("核验升级时限（小时）")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "保存规则设置", exact: true })).toHaveCount(0);
});
