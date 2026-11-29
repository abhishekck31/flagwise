import { spawnSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { loadLocalEnv } from "./env";

test("npm run check exits 1 on intentional typo with Did you mean suggestion", () => {
  const env = loadLocalEnv();
  const apiKey =
    env.FLAGLENS_API_KEY ||
    env.FLAGSMITH_API_KEY_localhost_8000 ||
    env.FLAGSMITH_API_KEY;
  const baseUrl = (env.FLAGSMITH_API_URL ?? "http://localhost:8000").replace(/\/+$/, "");
  const apiUrl = baseUrl.endsWith("/api/v1") ? `${baseUrl}/` : `${baseUrl}/api/v1/`;

  test.skip(!apiKey, "Set FLAGLENS_API_KEY or FLAGSMITH_API_KEY_localhost_8000 in flagsmith.env to run CLI check.");

  const result =
    process.platform === "win32"
      ? spawnSync("cmd.exe", ["/c", "npm", "run", "check"], {
          cwd: process.cwd(),
          encoding: "utf8",
          env: {
            ...process.env,
            FLAGLENS_API_KEY: apiKey,
            FLAGLENS_API_URL: apiUrl,
          },
        })
      : spawnSync("npm", ["run", "check"], {
          cwd: process.cwd(),
          encoding: "utf8",
          env: {
            ...process.env,
            FLAGLENS_API_KEY: apiKey,
            FLAGLENS_API_URL: apiUrl,
          },
        });

  expect(result.status, `stderr: ${result.stderr}`).toBe(1);
  expect(result.stdout).toContain('Did you mean "checkout_cta_variant"?');
});
