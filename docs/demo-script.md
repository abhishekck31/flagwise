# Flagwise — 2:45 Demo Video Script (Word-for-Word)

> **Before hitting Record:**
> 1. Flagsmith (`http://localhost:8000`) → `Production` → confirm `enable_express_checkout` is **OFF** and `Development` shows `checkout_cta_variant` with the **orange `0`**.
> 2. Demo Store (`http://localhost:3000`) → confirm CTA button reads `"Continue to Checkout"`.
> 3. Editor (`apps/demo-store/src/components/FlagsmithProvider.tsx`) → zoom in (`Ctrl+=` twice) so every line, CodeLens, and hover card is crisp.

---

### `0:00–0:20` — The Problem (Start on the Hook)
**On screen:** Split or quick cut between `http://localhost:8000` (Development → Features, showing `checkout_cta_variant` with orange **`0`**) and `http://localhost:3000` (CTA button reading `"Continue to Checkout"`).

**Say:**
> "Look at our self-hosted Flagsmith dashboard. `checkout_cta_variant` is enabled with `'Complete Order Now ->'`, yet Flagsmith shows an orange **0 references** badge — it thinks this flag is dead code. Meanwhile, our Next.js checkout button is stuck on the fallback text `'Continue to Checkout'`. Flagsmith and our editor are out of sync — so I built **Flagwise**, a VS Code extension and CI tool for self-hosted Flagsmith."

---

### `0:20–0:50` — Self-Hosted Stack & Connecting Safely
**On screen:** Terminal showing `docker compose ps` (`2.295.2` on `localhost:8000`), then switch to VS Code / Antigravity → click **Flagwise** activity-bar icon → show the **Flags** sidebar (`ShipFast Labs / FlagLens` → `Development` / `Production`).

**Say:**
> "Flagwise is built specifically around self-hosted Flagsmith. You can spin up the pinned Flagsmith 2.295.2 Docker stack right from the Command Palette with `Start local Flagsmith`, and connect using an Organisation API key stored safely in your OS keychain — never in settings or git."

---

### `0:50–1:25` — CodeLens, Hover Cards, Edit Value & Production Guard
**On screen:** Open `apps/demo-store/src/components/FlagsmithProvider.tsx`. Show CodeLens (`Development: ● on | Production: ○ off`) and hover over `"enable_express_checkout"`. In the Flagwise sidebar (`Development`), click the pencil icon (**Edit flag value**) on `checkout_cta_variant`. Then click **Toggle** on `Production` to trigger the modal warning (click Cancel).

**Say:**
> "Right inside the editor, Flagwise renders live CodeLens and hover cards with every environment's state, value, and dashboard deep-links. You can toggle boolean flags or edit remote-config values straight from the sidebar — and Flagwise always re-reads live state, blocks v2-versioned environments cleanly, and requires a modal confirmation before touching Production."

---

### `1:25–2:10` — The Winning Loop (Typo → Quick Fix → Push → Orange `0` to `1` → App Updates)
**On screen:** Hover over the yellow squiggle on `checkout_cta_varient` → press `Ctrl+.` → select **`Did you mean "checkout_cta_variant"?`** → Save (`Ctrl+S`) → click **Push code references** (☁ icon in the Flags sidebar). Switch to `localhost:8000` and refresh (orange **`0`** becomes **`1`**!). Switch to `localhost:3000` and reload (button changes to **`"Complete Order Now ->"`**!).

**Say:**
> "Now here's why that orange 0 happened. Flagwise immediately flagged `checkout_cta_varient` in my code with an inline warning and a Levenshtein quick-fix: *Did you mean `checkout_cta_variant`?* One keystroke fixes it, and clicking **Push code references** scans git-tracked files — catching `getValue` and `useFlags` calls too — and syncs back to self-hosted Flagsmith. Refresh the dashboard: the orange **0** flips to **1**. Reload our Next.js store: the live CTA updates to `'Complete Order Now ->'`."

---

### `2:10–2:35` — Flag Health, Dead-Flag Cleanup & `flaglens check` CI
**On screen:** Expand **Flag Health** in the Flagwise sidebar (`Unused` with Archive icon, `Missing in Flagsmith` jump-to-line, `Fully rolled out` with **Remove flag** wand). Show terminal running `npm run check` (or show PR #1 on GitHub where `flaglens check` failed on the typo and passed after fixing it).

**Say:**
> "Beyond editing, **Flag Health** surfaces unused flags you can archive in one click, typos that jump straight to the line, and fully rolled-out flags with safe TypeScript AST cleanup (`Remove flag`). And for teams, `flaglens check` runs the exact same matcher in GitHub Actions — failing PRs before broken flag keys ever merge."

---

### `2:35–2:45` — Reuse & Close
**On screen:** Show [open-vsx.org/extension/Togglewars/flaglens](https://open-vsx.org/extension/Togglewars/flaglens), GitHub Release `v0.3.1`, [Flagsmith/ci#12](https://github.com/Flagsmith/ci/issues/12), and the 3-command quickstart in `README.md`.

**Say:**
> "Flagwise is live on Open VSX and GitHub Releases, documented in an upstream `Flagsmith/ci` issue, and reproducible in three commands (`npm run up`, `npm run seed`, `npm run demo`). Thanks for watching!"
