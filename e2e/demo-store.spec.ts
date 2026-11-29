import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { loadLocalEnv } from "./env";

interface SdkFlag {
  feature?: { name?: string };
  enabled?: boolean;
  feature_state_value?: string | number | boolean | null;
}

test("demo store renders live Flagsmith flags without console errors", async ({ page, request }) => {
  const env = loadLocalEnv();
  const envKey = env.NEXT_PUBLIC_FLAGSMITH_ENV_KEY;
  const apiUrl = (env.NEXT_PUBLIC_FLAGSMITH_API_URL ?? "http://localhost:8000/api/v1/").replace(/\/+$/, "");

  test.skip(!envKey, "Missing NEXT_PUBLIC_FLAGSMITH_ENV_KEY in env or apps/demo-store/.env.local.");

  const flagsRes = await request.get(`${apiUrl}/flags/`, {
    headers: { "X-Environment-Key": envKey! },
  });
  expect(flagsRes.ok()).toBe(true);
  const flags = (await flagsRes.json()) as SdkFlag[];

  const ctaFlag = flags.find((f) => f.feature?.name === "checkout_cta_variant");
  const expressFlag = flags.find((f) => f.feature?.name === "enable_express_checkout");
  expect(ctaFlag).toBeDefined();
  expect(expressFlag).toBeDefined();

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => {
    pageErrors.push(err.message);
  });

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Upgrade Your Workspace" })).toBeVisible();

  const ctaButton = page.getByRole("main").getByRole("button");
  await expect(ctaButton).toBeEnabled({ timeout: 15_000 });

  // FlagsmithProvider.tsx intentionally uses the typo "checkout_cta_varient" for the demo,
  // so it falls back to "Continue to Checkout" until fixed live; verify accordingly without editing it.
  const providerSrc = fs.readFileSync(
    path.resolve(process.cwd(), "apps", "demo-store", "src", "components", "FlagsmithProvider.tsx"),
    "utf8",
  );
  const hasIntentionalTypo = providerSrc.includes('"checkout_cta_varient"');
  const rawValue = ctaFlag?.feature_state_value;
  const expectedCtaText =
    hasIntentionalTypo || !ctaFlag?.enabled || typeof rawValue !== "string" || !rawValue || rawValue === "control"
      ? "Continue to Checkout"
      : rawValue;

  await expect(ctaButton).toHaveText(expectedCtaText);

  const expressBanner = page.getByText("Express 1-Click Pay Enabled");
  if (expressFlag?.enabled) {
    await expect(expressBanner).toBeVisible();
  } else {
    await expect(expressBanner).toBeHidden();
  }

  expect(consoleErrors, `Console errors: ${consoleErrors.join("; ")}`).toEqual([]);
  expect(pageErrors, `Page errors: ${pageErrors.join("; ")}`).toEqual([]);
});
