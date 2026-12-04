import { expect, type Page } from "@playwright/test";

export async function signInWithFixturePassword(page: Page, destination: string) {
  await page.getByLabel("工作邮箱").fill("browser-test@example.test");
  await page.getByLabel("密码", { exact: true }).fill("browser-fixture");
  const login = page.waitForResponse(response => new URL(response.url()).pathname === "/api/v1/auth/password");
  await page.getByRole("button", { name: "登录知球" }).click();
  const response = await login;
  expect(response.headers()["x-data-source"]).toBe("fixtures");
  expect(response.ok()).toBe(true);
  await expect(page).toHaveURL(destination);
}
