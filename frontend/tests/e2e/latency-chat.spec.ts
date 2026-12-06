import { expect, test } from "@playwright/test";

test("pending replies poll once per second, preserve an unchanged feed, and show completion", async ({ page }) => {
  const deal = "10000000-0000-4000-8000-000000000001";
  const thread = "00000000-0000-4000-8000-000000000789";
  const question = { position: 1, role: "user", channel: "web", content: "测试待办", details: {}, pending: true, created_at: "2026-12-06T00:00:00Z" };
  const pending = { id: thread, deal_id: deal, items: [question], next_cursor: null };
  let polls = 0;
  let revisionRequests = 0;
  const validators: Array<string | undefined> = [];
  await page.route("**/api/v1/chat/conversations", route => route.fulfill({ json: pending }));
  await page.route(`**/api/v1/deals/${deal}/revision`, route => {
    revisionRequests++;
    return route.fulfill({ json: { revision: 1 } });
  });
  await page.route(`**/api/v1/chat/conversations/${thread}`, route => {
    polls++;
    validators.push(route.request().headers()["if-none-match"]);
    if (polls === 2) return route.fulfill({ status: 304, headers: { ETag: '"pending"', "X-Deal-Revision": "1" } });
    return route.fulfill({ headers: { ETag: polls === 1 ? '"pending"' : '"complete"', "X-Deal-Revision": "1" },
      json: polls === 1 ? pending : { ...pending, items: [{ ...question, pending: false },
        { ...question, position: 2, role: "assistant", pending: false, content: "已完成测试待办" }] } });
  });
  await page.goto(`/?deal=${deal}`);
  await expect(page.getByRole("article").filter({ hasText: "已完成测试待办" })).toBeVisible({ timeout: 7_000 });
  expect(polls).toBe(3);
  expect(validators).toEqual([undefined, '"pending"', '"pending"']);
  expect(revisionRequests).toBe(0);
});
