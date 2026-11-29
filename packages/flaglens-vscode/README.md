# Flagwise for self-hosted Flagsmith

> Find dead feature flags, remove them safely, and prove it in Flagsmith.

*Formerly FlagLens; technical identifiers remain `flaglens`.*

See, toggle and track your [Flagsmith](https://flagsmith.com) feature flags without leaving VS Code. Built for **self-hosted** Flagsmith (default API `http://localhost:8000/api/v1/`).

## Features

- **Flags sidebar:** project → environment → flag, showing on/off, value and code-reference count. Production-like environments are marked ⚠.
- **CodeLens on flag names:** `Development: ● on | ⚠ Production: ○ off` above every line that mentions a flag. Click to toggle.
- **Safe toggling & value editing:** toggle `on/off` or edit remote-config values from the sidebar (`Edit flag value`). Environments whose name contains "prod" need a confirmation in a modal dialog, and environments using v2 feature versioning are refused with an explanation.
- **Hover cards:** state and value in every environment, reference count, and a link to the flag in the dashboard.
- **Typo detection:** keys passed to `hasFeature`, `isFeatureEnabled`, `getValue`, `getFeatureValue`, `getFlag` and `useFlags([...])` that don't exist in Flagsmith are underlined. Quick fixes: **Did you mean …?** and **Create flag in Flagsmith** (created off everywhere).
- **Flag Health view:** three groups for the open folder. **Unused** lists flags no tracked file mentions (with an inline **Archive** action). **Missing in Flagsmith** lists SDK-call keys with no matching flag; click one to jump to the line. **Fully rolled out** lists flags that are on in every environment, with an inline **Remove flag** action. It updates after connect, refresh, toggle, edit, push and file save.
- **Remove flag (keep enabled path):** a refactoring (lightbulb / `Ctrl+.`) on flags that are on in every environment, in TS/JS/TSX files. It rewrites only `if (hasFeature("x")) {A} else {B}` → `A`, `hasFeature("x") ? A : B` → `A`, and `const v = getValue("x")` → the literal value (only when every environment has the same value). Changes open in the Refactor Preview first; anything else is listed as `manual cleanup needed: file:line`. Afterwards it offers to archive the flag in Flagsmith, behind a confirmation dialog.
- **Push code references:** scans every tracked file and uploads `file:line` references to Flagsmith, so the dashboard shows where each flag is used.

## Getting started

The **Get started with Flagwise** walkthrough (Welcome page → Walkthroughs) covers these steps. In the Flagwise repo, **Flagwise: Start local Flagsmith** runs `docker compose up -d` in a terminal, waits for the health check, then offers to seed demo data or open the dashboard. If Flagsmith is already running it asks first, and it never stops or restarts it.

1. Run self-hosted Flagsmith. The [project README](https://github.com/abhishekck31/flaglens#readme) has a 3-command quickstart.
2. In the dashboard, create an **Organisation API key**: Organisation Settings → API Keys.
3. Click the Flagwise icon in the activity bar, then **Connect to Flagsmith**. Accept or edit the API URL and paste the key. The key is stored in your OS keychain (VS Code SecretStorage), never in settings.

## Settings

| Setting | Default | What it does |
|---|---|---|
| `flaglens.apiUrl` | `http://localhost:8000/api/v1/` | Your Flagsmith API |
| `flaglens.projectId` | `0` (first project) | Project used for CodeLens, hovers, warnings and push |
| `flaglens.dashboardUrl` | empty (API URL without `/api/v1`) | Dashboard base for hover links |
| `flaglens.callPatterns` | `hasFeature`, `getValue`, … | Functions whose first argument is a flag key |
| `flaglens.exclude` | build output, tests, docs, `stack/**`, `scripts/**`, `**/seed*` | Files that don't count as code references |

## Requirements

VS Code 1.90+, git (for pushing code references), and a Flagsmith instance you can reach. Code references need the repository's `origin` remote to be on GitHub, the only provider Flagsmith accepts.
