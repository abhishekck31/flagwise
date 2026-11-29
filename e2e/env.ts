import fs from "node:fs";
import path from "node:path";

/**
 * Reads key=value pairs from gitignored env files (flagsmith.env, apps/demo-store/.env.local)
 * without mutating process.env or logging values. Explicit process.env variables win.
 */
export function loadLocalEnv(): Record<string, string> {
  const result: Record<string, string> = {};
  const candidates = [
    path.resolve(process.cwd(), "flagsmith.env"),
    path.resolve(process.cwd(), "apps", "demo-store", ".env.local"),
  ];

  for (const filePath of candidates) {
    if (!fs.existsSync(filePath)) continue;
    const raw = fs.readFileSync(filePath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      const val = trimmed.slice(eq + 1).trim();
      if (key && !(key in result)) {
        result[key] = val;
      }
    }
  }

  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) {
      result[k] = v;
    }
  }

  return result;
}
