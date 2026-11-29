# Flagwise GitHub Action

Composite action backing Flagwise CI checks, PR reports, and automated flag cleanup. Runs directly via Node 24's TypeScript type-stripping with no build step.

## Modes

### `mode: check` (default)

Scans git-tracked files and exits `1` if any code references flag keys missing from Flagsmith (typos or deleted flags), printing `Did you mean ...?` suggestions, GitHub annotations, and a Markdown summary. Exit codes:

- `0`: all referenced flags exist in Flagsmith
- `1`: missing flag keys found (suppressed if `fail-on-missing: "false"`)
- `2`: configuration or API error

### `mode: cleanup`

Finds flags that are eligible for safe removal and referenced in code, applies the `"Remove flag (keep enabled path)"` AST codemod (`TS`/`JS`), runs `verify-command` after each flag removal (reverting any flag that breaks verification), and opens or updates **one** PR containing `<!-- flaglens-cleanup -->` when `dry-run: "false"`.

A flag is eligible only when **all** are true:

1. Enabled in every environment of the project (reuses Flag Health).
2. Zero segment overrides, zero identity overrides (with complete identity override count), and not multivariate.
3. Not a dependency of or dependent on another flag.
4. Not archived (`is_archived` flags referenced in code are reported separately under **Archive candidates**), and not tagged `permanent` or `kill-switch`.
5. Every code reference is cleanly handled by the AST codemod (unsupported calls skip the flag with a file/line reason).

This mode is strictly **read-only against Flagsmith**.

On `pull_request` events, `mode: check` posts or updates one **"Flagwise Flag Report"** comment, matched by the hidden `<!-- flaglens-report -->` marker. Set `comment-on-pr: "false"` to disable it.

## Permissions

- `mode: check`: `contents: read` (plus `pull-requests: write` to post the report comment).
- `mode: cleanup` with `dry-run: "true"`: `contents: read`.
- `mode: cleanup` with `dry-run: "false"`:
  ```yaml
  permissions:
    contents: write # push cleanup branch flaglens/cleanup-<date>
    pull-requests: write # create/update the single cleanup PR via GITHUB_TOKEN
  ```

For PR report comments, grant:

```yaml
permissions:
  contents: read
  pull-requests: write
```

Example workflow:

```yaml
name: Flagwise PR Check

on:
  pull_request:

permissions:
  contents: read
  pull-requests: write

jobs:
  flaglens-check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0 # lets git diff compare against PR base commit

      - uses: abhishekck31/flagwise/.github/actions/flaglens-check@main
        with:
          api-url: https://flagsmith.example.com/api/v1/
          api-key: ${{ secrets.FLAGSMITH_ORG_API_KEY }}
```

## Inputs

| Input | Default | Description |
|---|---|---|
| `api-key` | *(required)* | Flagsmith Organisation API key (pass via `secrets`). |
| `api-url` | `http://localhost:8000/api/v1/` | Flagsmith API v1 base URL reachable from the runner. |
| `dashboard-url` | `""` | Override Flagsmith dashboard base URL for flag links. |
| `project` | `""` | Flagsmith project ID (falls back to `.vscode/settings.json` `flaglens.projectId`, else first project). |
| `path` | `.` | Repository subfolder to scan. |
| `fail-on-missing` | `"true"` | Exit `1` on missing keys (`mode: check`). |
| `comment-on-pr` | `"true"` | Post or update the `<!-- flaglens-report -->` PR comment. |
| `mode` | `"check"` | `"check"` or `"cleanup"`. |
| `dry-run` | `"true"` | Report/summary only when `"true"`; commit, push, and open/update PR when `"false"` (`mode: cleanup`). |
| `verify-command` | `""` | Shell command run after each flag removal (defaults to `npx tsc --noEmit` or `npm run typecheck`). |
| `github-token` | `${{ github.token }}` | Token for PR comments or cleanup PRs (`pull-requests: write`; cleanup also requires `contents: write`). |

## Outputs

| Output | Description |
|---|---|
| `missing-count` | Missing flag keys found (`mode: check`). |
| `removed-count` | Flags cleanly removed and verified (`mode: cleanup`). |
| `pr-number` | Cleanup PR number created or updated (`mode: cleanup`, `dry-run: "false"`). |
| `pr-url` | Cleanup PR URL (`mode: cleanup`, `dry-run: "false"`). |
| `report-file` | Path to the generated Markdown report. |
| `pr-report-file` | Path to the full `Flagwise Flag Report` Markdown file. |
| `json-file` | Path to the JSON report. |
