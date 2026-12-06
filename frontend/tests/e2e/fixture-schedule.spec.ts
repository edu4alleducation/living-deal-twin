import { expect, test, type Page } from "@playwright/test";

type Session = { csrf_token: string; user: { id: string } };
type Slot = { label: string; start: string; end: string };

test("schedule links to its ongoing delivery Twin", async ({ page }) => {
  const schedule = await (await page.request.get("/api/v1/delivery/schedule")).json() as Schedule;
  const orderSlot = schedule.orders.find(order => order.deal_id === "10000000-0000-4000-8000-000000000002")?.assignment?.slot;
  expect(orderSlot).toBeTruthy();
  const scheduledAt = new Date(orderSlot!.start);
  const day = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit" }).format(scheduledAt);
  await page.clock.setFixedTime(scheduledAt);
  await page.goto('/schedule');
  await page.getByRole('button', { name: new RegExp(`${day}.*1 项验收`) }).click();
  const order = page.locator('dialog a[href="/twins/10000000-0000-4000-8000-000000000002?view=delivery"]');
  await expect(order).toBeVisible();
  await order.click();
  await expect(page.getByRole('heading', { name: 'P100 工业泵 · 德国交付订单', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: '交付安排', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '交付', exact: true })).toHaveAttribute('aria-current', 'step');
  await page.getByRole('button', { name: '核验与证据', exact: true }).click();
  await expect(page.getByRole('group', { name: '商机分身关联图' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '交付安排', exact: true })).not.toBeVisible();
});
type Schedule = {
  slots: Slot[];
  orders: Array<{
    deal_id: string;
    revision: number;
    assignment: { slot: Slot } | null;
    recovery_windows?: Array<{ slot: Slot; assignment?: unknown; occupied_by?: string | null }>;
    record: {
      inputs: Record<string, unknown> | null;
      disruption?: { buyer?: unknown; reported: unknown } | null;
      reschedules?: unknown[];
    };
  }>;
};

async function fixtureHeaders(page: Page) {
  const sessionResponse = await page.request.get("/api/v1/session");
  expect(sessionResponse.ok()).toBeTruthy();
  const session = await sessionResponse.json() as Session;
  return { "X-CSRF-Token": session.csrf_token, "Idempotency-Key": crypto.randomUUID() };
}

test("fixture schedule and workflow settings persist validated edits", async ({ page }) => {
  const primaryDealId = "10000000-0000-4000-8000-000000000001";
  const primaryBefore = await page.request.get(`/api/v1/deals/${primaryDealId}`);
  expect(primaryBefore.ok()).toBeTruthy();
  const primaryRevision = (await primaryBefore.json() as { revision: number }).revision;
  const primaryDelivery = await page.request.get(`/api/v1/deals/${primaryDealId}/delivery`);
  expect(primaryDelivery.ok()).toBeTruthy();
  expect(await primaryDelivery.json()).toEqual(expect.objectContaining({
    phase: "review",
    record: expect.objectContaining({ order: null, inputs: null }),
  }));
  const initialResponse = await page.request.get("/api/v1/delivery/schedule");
  expect(initialResponse.ok()).toBeTruthy();
  expect(initialResponse.headers()["x-data-source"]).toBe("fixtures");
  const initial = await initialResponse.json() as Schedule;
  expect(initial.slots.length).toBeGreaterThanOrEqual(3);
  expect(initial.orders).toHaveLength(1);
  const order = initial.orders[0];
  expect(order.deal_id).not.toBe(primaryDealId);
  expect(order.deal_id).toBe("10000000-0000-4000-8000-000000000002");
  const deliveryTwin = await page.request.get(`/api/v1/deals/${order.deal_id}`);
  expect(deliveryTwin.ok()).toBeTruthy();
  const deliveryTwinBody = await deliveryTwin.json() as { title: string; commercial_stage: string; status: string; findings: unknown[]; requirements: unknown[] };
  expect(deliveryTwinBody).toEqual(expect.objectContaining({
    title: "P100 工业泵 · 德国交付订单",
    commercial_stage: "won",
    status: "active",
    findings: [],
    requirements: [],
  }));
  const dealList = await (await page.request.get("/api/v1/deals?limit=10")).json() as { items: Array<{ id: string }> };
  expect(dealList.items.map(item => item.id)).toEqual(expect.arrayContaining([primaryDealId, order.deal_id]));
  expect(order.assignment?.slot.start).toBeTruthy();
  expect(order.record.inputs).toEqual(expect.objectContaining({ test_minutes: expect.any(Number) }));

  const deliveryResponse = await page.request.get(`/api/v1/deals/${order.deal_id}/delivery`);
  expect(deliveryResponse.ok()).toBeTruthy();
  const delivery = await deliveryResponse.json() as { phase: string; revision: number };
  expect(delivery.phase).toBe("ongoing");
  expect(delivery.revision).toBe(order.revision);

  const planHeaders = await fixtureHeaders(page);
  const nextInputs = { ...order.record.inputs, due_at: "2026-12-03T17:00:00+08:00" };
  const planResponse = await page.request.put(`/api/v1/deals/${order.deal_id}/delivery`, {
    headers: planHeaders,
    data: { base_revision: delivery.revision, inputs: nextInputs },
  });
  expect(planResponse.ok()).toBeTruthy();
  const planned = await planResponse.json() as { revision: number; record: { inputs: Record<string, unknown> } };
  expect(planned.revision).toBe(delivery.revision + 1);
  expect(planned.record.inputs.due_at).toBe(nextInputs.due_at);
  const primaryAfterPlan = await page.request.get(`/api/v1/deals/${primaryDealId}`);
  expect((await primaryAfterPlan.json() as { revision: number }).revision).toBe(primaryRevision);
  const deliveryActivity = await (await page.request.get(`/api/v1/deals/${order.deal_id}/activity`)).json() as { items: Array<{ revision: number }> };
  expect(deliveryActivity.items[0]?.revision).toBe(planned.revision);

  const persistedDelivery = await (await page.request.get(`/api/v1/deals/${order.deal_id}/delivery`)).json() as typeof planned;
  expect(persistedDelivery.revision).toBe(planned.revision);
  expect(persistedDelivery.record.inputs.due_at).toBe(nextInputs.due_at);
  const stalePlanResponse = await page.request.put(`/api/v1/deals/${order.deal_id}/delivery`, {
    headers: await fixtureHeaders(page),
    data: { base_revision: delivery.revision, inputs: nextInputs },
  });
  expect(stalePlanResponse.status()).toBe(409);

  const editedSlots = initial.slots.map((slot, index) => index === initial.slots.length - 1
    ? { ...slot, label: `${slot.label} · 已调整` }
    : slot);
  const calendarResponse = await page.request.put("/api/v1/delivery/calendar", {
    headers: await fixtureHeaders(page),
    data: { slots: editedSlots, previous_slots: initial.slots },
  });
  expect(calendarResponse.ok()).toBeTruthy();
  const calendar = await calendarResponse.json() as Schedule;
  expect(calendar.slots.at(-1)?.label).toContain("已调整");
  const persistedCalendar = await (await page.request.get("/api/v1/delivery/schedule")).json() as Schedule;
  expect(persistedCalendar.slots).toEqual(calendar.slots);
  expect(persistedCalendar.orders[0].revision).toBe(planned.revision);
  const staleCalendarResponse = await page.request.put("/api/v1/delivery/calendar", {
    headers: await fixtureHeaders(page),
    data: { slots: initial.slots, previous_slots: initial.slots },
  });
  expect(staleCalendarResponse.status()).toBe(409);

  const current = persistedCalendar.orders[0].assignment!.slot;
  const buyerResponse = await page.request.post(`/api/v1/deals/${order.deal_id}/delivery/recovery`, {
    headers: await fixtureHeaders(page),
    data: { base_revision: planned.revision, decision: "buyer", current_start: current.start },
  });
  expect(buyerResponse.ok()).toBeTruthy();
  const recovered = await buyerResponse.json() as Schedule;
  expect(recovered.orders[0].record.disruption?.buyer).toBeTruthy();
  expect(recovered.orders[0].revision).toBe(planned.revision + 1);
  const recoveredDelivery = await (await page.request.get(`/api/v1/deals/${order.deal_id}/delivery`)).json() as {
    revision: number;
    record: { disruption?: { buyer?: unknown } | null };
  };
  expect(recoveredDelivery.revision).toBe(planned.revision + 1);
  expect(recoveredDelivery.record.disruption?.buyer).toBeTruthy();

  const onboardingResponse = await page.request.get("/api/v1/workspace/onboarding");
  expect(onboardingResponse.ok()).toBeTruthy();
  const onboarding = await onboardingResponse.json() as { settings: { owners: Record<string, string>; escalation_hours: number } };
  const ownerId = Object.values(onboarding.settings.owners)[0];
  const settings = {
    ...onboarding.settings,
    escalation_hours: 36,
    require_adverse_news: true,
    owner_labels: { bd: "客户拓展" },
    member_descriptions: { [ownerId]: "负责本地样例工作区的交付协调。" },
    additional_responsibilities: [{ key: "logistics", label: "物流", description: "维护运输与到货信息。", owner_id: ownerId }],
  };
  const settingsResponse = await page.request.put("/api/v1/workspace/onboarding/settings", {
    headers: await fixtureHeaders(page), data: settings,
  });
  expect(settingsResponse.ok()).toBeTruthy();
  const savedSettings = await settingsResponse.json() as { settings: typeof settings };
  expect(savedSettings.settings).toEqual(settings);
  const persistedSettings = await (await page.request.get("/api/v1/workspace/onboarding")).json() as typeof savedSettings;
  expect(persistedSettings.settings).toEqual(settings);
  const duplicateResponsibilityResponse = await page.request.put("/api/v1/workspace/onboarding/settings", {
    headers: await fixtureHeaders(page),
    data: {
      ...settings,
      additional_responsibilities: [
        { key: "Logistics", label: "物流", description: "维护运输与到货信息。", owner_id: ownerId },
        { key: " logistics ", label: "物流二", description: "重复键应被拒绝。", owner_id: null },
      ],
    },
  });
  expect(duplicateResponsibilityResponse.status()).toBe(422);
});

test("delivery Twin edits persist independently and archived orders leave the schedule", async ({ page }) => {
  const primaryDealId = "10000000-0000-4000-8000-000000000001";
  const schedule = await (await page.request.get("/api/v1/delivery/schedule")).json() as Schedule;
  const deliveryDealId = schedule.orders[0].deal_id;
  const primary = await (await page.request.get(`/api/v1/deals/${primaryDealId}`)).json() as { revision: number };
  const delivery = await (await page.request.get(`/api/v1/deals/${deliveryDealId}`)).json() as { title: string; revision: number; status: string };
  const editedTitle = `${delivery.title} · 已确认`;
  const saved = await page.request.patch(`/api/v1/deals/${deliveryDealId}`, {
    headers: await fixtureHeaders(page),
    data: { base_revision: delivery.revision, title: editedTitle },
  });
  expect(saved.ok()).toBeTruthy();
  const savedDeal = await saved.json() as { title: string; revision: number };
  expect(savedDeal.title).toBe(editedTitle);
  expect(savedDeal.revision).toBe(delivery.revision + 1);
  const noop = await page.request.patch(`/api/v1/deals/${deliveryDealId}`, {
    headers: await fixtureHeaders(page),
    data: { base_revision: savedDeal.revision, title: editedTitle },
  });
  expect(noop.ok()).toBeTruthy();
  expect((await noop.json() as { revision: number }).revision).toBe(savedDeal.revision);
  const activity = await (await page.request.get(`/api/v1/deals/${deliveryDealId}/activity`)).json() as { items: Array<{ revision: number }> };
  expect(activity.items[0]?.revision).toBe(savedDeal.revision);
  const stale = await page.request.patch(`/api/v1/deals/${deliveryDealId}`, {
    headers: await fixtureHeaders(page),
    data: { base_revision: delivery.revision, title: "过期编辑" },
  });
  expect(stale.status()).toBe(409);
  const primaryAfterEdit = await (await page.request.get(`/api/v1/deals/${primaryDealId}`)).json() as { revision: number };
  expect(primaryAfterEdit.revision).toBe(primary.revision);

  const archived = await page.request.patch(`/api/v1/deals/${deliveryDealId}`, {
    headers: await fixtureHeaders(page),
    data: { base_revision: savedDeal.revision, status: "archived" },
  });
  expect(archived.ok()).toBeTruthy();
  const archivedSchedule = await (await page.request.get("/api/v1/delivery/schedule")).json() as Schedule;
  expect(archivedSchedule.orders).toEqual([]);
  const archivedList = await (await page.request.get("/api/v1/deals?status=archived")).json() as { items: Array<{ id: string }> };
  expect(archivedList.items.map(item => item.id)).toContain(deliveryDealId);
});
