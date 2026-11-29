import { expect, test } from "@playwright/test";
import { loadLocalEnv } from "./env";

const env = loadLocalEnv();
const email = env.FLAGSMITH_ADMIN_EMAIL || env.FLAGSMITH_EMAIL;
const password = env.FLAGSMITH_ADMIN_PASSWORD || env.FLAGSMITH_PASSWORD;

test.skip(
  !email || !password,
  "Set FLAGSMITH_ADMIN_EMAIL and FLAGSMITH_ADMIN_PASSWORD in env or flagsmith.env to verify dashboard login.",
);

test("Flagsmith dashboard shows code reference count of 1 for enable_express_checkout", async ({ page }) => {
  const base = (env.FLAGSMITH_API_URL ?? "http://localhost:8000")
    .replace(/\/api\/v1\/?$/, "")
    .replace(/\/+$/, "");

  await page.goto(`${base}/login`);
  await page.getByRole("textbox", { name: /email/i }).fill(email!);
  await page.getByLabel(/password/i).fill(password!);
  await page.getByRole("button", { name: /log in|sign in/i }).click();

  await page.getByRole("link", { name: /Flagwise|FlagLens/i }).first().click();
  await expect(page.getByText("enable_express_checkout")).toBeVisible();

  const featureRow = page.getByRole("row", { name: /enable_express_checkout/i });
  await expect(featureRow).toContainText(/\b1\b/);
});
