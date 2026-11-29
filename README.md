# FlagLens

[![CI](https://github.com/abhishekck31/flaglens/actions/workflows/ci.yml/badge.svg)](https://github.com/abhishekck31/flaglens/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/abhishekck31/flaglens)](https://github.com/abhishekck31/flaglens/releases/latest)
[![Open VSX](https://img.shields.io/open-vsx/v/Togglewars/flaglens)](https://open-vsx.org/extension/Togglewars/flaglens)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

A VS Code extension for **self-hosted Flagsmith**: see your feature flags next to the code that uses them, toggle them without leaving the editor, and push code references back into Flagsmith. Works in VS Code, Cursor, Antigravity and other VS Code-based editors.

Built for the Toggle Wars hackathon (Track 03: Build on Open Source Flagsmith). The extension lives in [`packages/flaglens-vscode`](packages/flaglens-vscode).

## Architecture

```mermaid
flowchart LR
  IDE["VS Code / Cursor / Antigravity (FlagLens Extension)"] -->|"Org API Key (OS Keychain)"| API["Self-Hosted Flagsmith 2.295.2 (localhost:8000)"]
  IDE -->|"Scan Git-Tracked Files"| REPO["Your App Codebase (apps/demo-store)"]
  IDE -->|"Push Code References & Toggle / Edit Value"| API
  CI["GitHub Action (.github/actions/flaglens-check)"] -->|"Check Missing / Typo Flags on PR"| API
  APP["Next.js Demo Store (localhost:3000)"] -->|"SDK Key (Evaluate Flags)"| API
```

## How Flagsmith is Used

Flagsmith (`2.295.2`, self-hosted via [docker-compose.yml](docker-compose.yml)) is the live backend for every workflow in FlagLens:

| Feature | How Flagsmith Is Used |
| :--- | :--- |
| **Auth & Discovery** | Authenticates with an Organisation API key (stored in VS Code `SecretStorage`) against `/api/v1/organisations/`, `/projects/`, `/environments/`, and `/projects/<id>/features/?environment=<id>`. |
| **Live Toggles & Value Edits** | Re-reads live state via `/environments/<env_key>/featurestates/<id>/`, refuses `use_v2_feature_versioning: true` environments, requires modal confirmation on production, and writes `enabled` or `feature_state_value` (`/features/featurestates/<id>/`). |
| **Code References Sync** | Scans git-tracked files and uploads full scans to `POST /projects/<id>/code-references/`, keeping the dashboard's GitHub code-reference badges up to date (clearing stale refs on empty scans). |
| **Typo Diagnostics & Creation** | Flags SDK calls whose keys do not exist in Flagsmith, suggests closest matches (`Did you mean …?`), and creates missing flags via `POST /projects/<id>/features/` (`default_enabled: false`). |
| **Flag Lifecycle & Cleanup** | Computes **Flag Health** from live environment states + repo usage, archives **Unused** or cleaned-up flags via `PATCH /projects/<id>/features/<id>/` (`is_archived: true`), and blocks missing keys in PRs via `flaglens check`. |

See [docs/architecture-guide.md](docs/architecture-guide.md) for a module-by-module breakdown.

## What FlagLens gives you

- **Sidebar & CodeLens:** See every project, environment, flag value, and code-reference count right above your SDK calls (`hasFeature`, `getValue`, `useFlags`, etc.).
- **Safe toggling & value editing:** Flip flags or edit remote-config values from the sidebar or CodeLens with live state re-reads, v2-versioning protection, and a modal confirmation on production environments.
- **Typo diagnostics & quick fixes:** Unknown flag keys get inline warnings with **Did you mean …?** (Levenshtein ≤ 3) and **Create flag in Flagsmith** quick fixes.
- **Flag Health view:** Surfaces **Unused** (0 refs, 1-click **Archive**), **Missing in Flagsmith** (click to jump to the typo'd line), and **Fully rolled out** flags — plus safe TS/JS/TSX **Remove flag (keep enabled path)** refactoring with diff preview.
- **Code references & CI guardrails:** Push full repository scans to Flagsmith's Code References API (from VS Code or CLI), and catch missing flags in PRs with `flaglens check` and [`.github/actions/flaglens-check`](.github/actions/flaglens-check/action.yml).
- **1-click local stack:** **FlagLens: Start local Flagsmith** + a 4-step getting-started walkthrough.

## Quickstart

Prerequisites: Docker Desktop (running), Node.js 22+, git, and VS Code 1.90+ with the `code` command on your PATH
(VS Code: Command Palette → "Shell Command: Install 'code' command in PATH" if `code` isn't found).

1. **Clone and start self-hosted Flagsmith** (Postgres, API, task processor; image pinned to `2.295.2`):
   ```bash
   git clone https://github.com/abhishekck31/flaglens.git
   cd flaglens
   npm run up
   ```
   Wait for `Flagsmith ready at http://localhost:8000`. The first start pulls images and runs database migrations, so it can take a few minutes.

2. **Create your admin user and an Organisation API key.** Open http://localhost:8000 and sign up (the first user on a new instance is the admin).
   If the dashboard asks you to create an organisation, do so. Then go to Organisation Settings → API Keys → Create API Key, and copy the key.
   It must be an **Organisation** API key: environment (SDK) keys don't work for FlagLens or the seed script.

3. **Seed demo data.** Create the (git-ignored) config file:
   ```bash
   cp flagsmith.env.example flagsmith.env
   ```
   Open `flagsmith.env` and replace `your_organisation_api_key` with your key, so the line reads
   `FLAGSMITH_API_KEY_localhost_8000=<your key>`. Then run:
   ```bash
   npm run seed
   ```
   The seed creates a `Toggle Wars` project with `Development` and `Production` environments and two flags
   (`checkout_cta_variant`, `enable_express_checkout`), and writes `apps/demo-store/.env.local`.

4. **Install the extension** from [Open VSX](https://open-vsx.org/extension/Togglewars/flaglens) (search **`Togglewars.flaglens`** in Cursor, Antigravity, or VSCodium) or the [latest GitHub release](https://github.com/abhishekck31/flaglens/releases/latest):
   ```bash
   curl -LO https://github.com/abhishekck31/flaglens/releases/latest/download/flaglens-0.3.1.vsix
   code --install-extension flaglens-0.3.1.vsix
   ```
   On Windows PowerShell, type `curl.exe` instead of `curl`. Or download the file in your browser and use
   VS Code: Extensions view → `…` menu → Install from VSIX…

5. **Connect.** Open the cloned folder in VS Code (`code .`), click the **FlagLens** icon in the activity bar, then **Connect to Flagsmith**.
   Keep the default URL `http://localhost:8000/api/v1/` and paste the same Organisation API key.
   The Flags panel shows `Toggle Wars` → `Development` / `Production` with both flags.

6. **Optional: run the demo store,** the app whose flags FlagLens shows:
   ```bash
   npm --prefix apps/demo-store install
   npm run demo
   ```
   Open http://localhost:3000. Open `apps/demo-store/src/components/FlagsmithProvider.tsx` to see CodeLens, hover cards
   and the deliberate `checkout_cta_varient` typo warning.

### Build the extension yourself

```bash
npm --prefix packages/flaglens-vscode install
npm run package   # writes packages/flaglens-vscode/flaglens-<version>.vsix
```

### E2E tests

Run the Playwright suite (`e2e/` — demo store rendering, `npm run check` typo detection, and optional Flagsmith dashboard code-reference check when `FLAGSMITH_ADMIN_EMAIL` / `FLAGSMITH_ADMIN_PASSWORD` are set):

```bash
npm run test:e2e
```

## How FlagLens complements the official code-references scanner

Flagsmith ships an official scanner, the [`Flagsmith/ci`](https://github.com/Flagsmith/ci) GitHub Action. It keeps the dashboard's Code References up to date from CI on every push to `main`. FlagLens works alongside it, in the editor before you commit:

- **CI coverage vs. the editor before commit:** use the Action to keep references current for the whole team. Use FlagLens to see flag state and reference counts while you write the code.
- **Reading references:** FlagLens shows each flag's reference count (from the same API the Action writes to) in the sidebar and in hover cards.
- **Pushing references:** **FlagLens: Push code references to Flagsmith** (the ☁ button in the Flags panel) scans every tracked file in the repository and uploads the result to the same endpoint the Action uses. It matches any quoted string equal to a real flag name, so it also catches `getValue("…")` and `useFlags([…])`. It always uploads the full scan, even an empty one, so references to deleted code clear. Those two gaps in the Action are filed upstream at [Flagsmith/ci#12](https://github.com/Flagsmith/ci/issues/12) (see [`docs/upstream-issue.md`](docs/upstream-issue.md)).
  - It respects `.gitignore` (only tracked files are read) and skips files matching the `flaglens.exclude` globs. By default that is build output (`node_modules`, `dist`, `out`, `.next`), tests, Markdown, and setup code that is not real app usage (`stack/**`, `scripts/**`, `**/seed*`).
  - Before uploading, it warns if your commit isn't pushed yet (dashboard permalinks would 404) or you have uncommitted changes, and lets you continue anyway.
  - Afterwards it shows "N references across M flags", lists flags with 0 references, and writes the full list to the **FlagLens** Output panel.
  - Same thing from a terminal: `FLAGLENS_API_KEY=<key> npm --prefix packages/flaglens-vscode run push` (add `--allow-unpushed` to skip the safety stop).
  - Because it uses a plain "quoted name" match, a flag name quoted in a comment counts as a reference.
- **Where it shows up in Flagsmith:** the dashboard (checked on self-hosted 2.295.2) shows a code-reference badge next to each flag on the Features list. In the demo project, `enable_express_checkout` shows **1** and `checkout_cta_variant` shows an orange **0**. The 0 is real: the demo store's only use of that flag is the deliberate typo `checkout_cta_varient`, so the scan finds no reference to the real name. Fixing the typo and pushing references again turns it into 1.
  ![Flagsmith dashboard showing code-reference badges: checkout_cta_variant with orange 0 and enable_express_checkout with 1](docs/images/dashboard-code-reference-badges.jpg)

## Catch missing flags in CI: `flaglens check`

The same matcher as the editor's typo warnings, as a command line tool (no VS Code needed, Node 22.18+, no install):

```bash
FLAGLENS_API_KEY=<organisation key> npm run check            # text: file:line:col + "Did you mean"
FLAGLENS_API_KEY=<organisation key> npm run check -- --json  # machine-readable
```

It exits **1** if any `hasFeature` / `getValue` / `useFlags([...])` / … key doesn't exist in Flagsmith, **2** on a config or network error, **0** otherwise.
It scans git-tracked files and reads `flaglens.exclude`, `flaglens.callPatterns` and `flaglens.projectId` from `.vscode/settings.json`, so CI and the editor agree.

**GitHub Action & PR Flag Report:** [`.github/actions/flaglens-check`](.github/actions/flaglens-check/action.yml) (see [action docs](.github/actions/flaglens-check/README.md)) runs the check, annotates offending lines, and on `pull_request` events posts or updates one **"Flagwise Flag Report"** comment (matched by `<!-- flaglens-report -->`) covering:
- **Unknown flags** with `"Did you mean …?"` suggestions
- **Off in Production** flags referenced in files changed by the PR
- **Fully rolled out** flags still referenced in code (cleanup candidates)
- Direct Flagsmith **dashboard links** per flag (or `"All flags look healthy"` when clean)

Requires `permissions: pull-requests: write` so `GITHUB_TOKEN` can post/update the comment.
[`.github/workflows/flaglens-check.yml`](.github/workflows/flaglens-check.yml) is an example that starts a throwaway Flagsmith on the runner; against your own Flagsmith instance:

```yaml
permissions:
  contents: read
  pull-requests: write

jobs:
  flaglens-check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
      - uses: abhishekck31/flagwise/.github/actions/flaglens-check@main
        with:
          api-url: https://flagsmith.example.com/api/v1/
          api-key: ${{ secrets.FLAGSMITH_ORG_API_KEY }}
```

<!-- Screenshot placeholder: docs/images/pr-flag-report.png -->
![Flagwise Flag Report PR comment](docs/images/pr-flag-report.png)

Note: in this repo the demo store keeps its intentional typo, so the check fails on every PR to `main` by design.
Live proof in [PR #1](https://github.com/abhishekck31/flaglens/pull/1): [failing check on the typo](https://github.com/abhishekck31/flaglens/actions/runs/46024569377) → [passing check after fixing it](https://github.com/abhishekck31/flaglens/actions/runs/46024901000).

## Cleanup bot

Run the same [`.github/actions/flaglens-check`](.github/actions/flaglens-check/action.yml) action with `mode: cleanup` (or `node packages/flaglens-vscode/src/cli.ts cleanup` locally) to remove fully rolled-out flags using the `"Remove flag (keep enabled path)"` AST codemod and open **one** PR (`<!-- flaglens-cleanup -->`). It never modifies Flagsmith state.

A flag is eligible for automated removal only when **all** of the following hold:
- Enabled in every environment of the project
- Zero segment overrides, zero identity overrides (with complete count), and not multivariate
- Not a dependency of or dependent on another flag
- Not tagged `permanent` or `kill-switch`, and not archived (archived flags referenced in code are listed separately under **Archive candidates**)
- Every code reference is supported by the AST codemod (unsupported usages skip the flag with a reason)

`dry-run` defaults to `"true"` (report and step summary only, no file edits or PR). Setting `dry-run: "false"` creates `flaglens/cleanup-<date>`, verifies each flag removal individually with `verify-command` (defaulting to `npx tsc --noEmit` / `npm run typecheck`, reverting any flag whose removal fails verification), commits the passing changes, and opens or updates a single open cleanup PR.

[`.github/workflows/flaglens-cleanup.yml`](.github/workflows/flaglens-cleanup.yml) shows a scheduled + manual cleanup workflow (see [`.github/actions/flaglens-check/README.md`](.github/actions/flaglens-check/README.md) for all inputs and outputs):

```yaml
permissions:
  contents: write      # push branch flaglens/cleanup-<date>
  pull-requests: write # create or update the single cleanup PR

jobs:
  flaglens-cleanup:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: abhishekck31/flagwise/.github/actions/flaglens-check@main
        with:
          mode: cleanup
          dry-run: "false"
          api-url: https://flagsmith.example.com/api/v1/
          api-key: ${{ secrets.FLAGSMITH_ORG_API_KEY }}
          verify-command: npm run typecheck
          github-token: ${{ secrets.GITHUB_TOKEN }}
```

```bash
# Local CLI dry-run (default) and apply:
FLAGLENS_API_KEY=<organisation key> node packages/flaglens-vscode/src/cli.ts cleanup
FLAGLENS_API_KEY=<organisation key> node packages/flaglens-vscode/src/cli.ts cleanup --no-dry-run --verify-command "npm run typecheck"
```

## Examples across SDKs & cleanup

### 1. TypeScript / React / Python SDK detection

FlagLens matches `hasFeature`, `isFeatureEnabled`, `getValue`, `getFeatureValue`, `getFlag`, and `useFlags([...])` out of the box, and any custom function via `flaglens.callPatterns`:

```ts
// TypeScript / Next.js (apps/demo-store)
const cta = flagsmith.getValue("checkout_cta_variant");
const express = flagsmith.hasFeature("enable_express_checkout");

// React SDK
const flags = useFlags(["checkout_cta_variant", "enable_express_checkout"]);
```

For Python or Go SDKs, add the method name in `.vscode/settings.json` (shared between VS Code and `flaglens check` in CI):

```json
{
  "flaglens.callPatterns": ["hasFeature", "getValue", "useFlags", "is_feature_enabled"]
}
```

```python
# Python SDK — flagged if "new_billing_flow" is missing in Flagsmith
if flags.is_feature_enabled("new_billing_flow"):
    render_v2_billing()
```

### 2. Dead-flag cleanup (`Remove flag (keep enabled path)`)

When a flag is **ON in every environment** (shown under **Flag Health → Fully rolled out**), FlagLens uses the TypeScript compiler API to preview and rewrite the three safe shapes (leaving any non-trivial usage untouched and listing `file:line` for manual review):

```tsx
// 1) Branching statement: if (hasFeature("x")) { A } else { B } → A
if (flagsmith.hasFeature("enable_express_checkout")) {
  showExpressBadge();
} else {
  showStandardCheckout();
}
// Becomes:
showExpressBadge();

// 2) Ternary: hasFeature("x") ? A : B → A
const badge = flagsmith.hasFeature("enable_express_checkout") ? <ExpressBadge /> : null;
// Becomes:
const badge = <ExpressBadge />;

// 3) Constant literal inline (when all environments share the same literal)
const ctaLabel = flagsmith.getValue("checkout_cta_variant");
renderButton(ctaLabel);
// Becomes:
renderButton("Complete Order Now ->");
```

After applying the diff preview, FlagLens offers to archive the flag in Flagsmith (with confirmation).

## License

MIT
