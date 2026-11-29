# Flagwise Check GitHub Action

Runs `flaglens check` against your Flagsmith instance, annotates missing/typo'd flag keys on the PR diff, and on `pull_request` events posts or updates a single **"Flagwise Flag Report"** comment (matched by the hidden `<!-- flaglens-report -->` marker).

## Required Permissions

To post and update the PR comment using `GITHUB_TOKEN`, grant `pull-requests: write` in your workflow:

```yaml
permissions:
  contents: read
  pull-requests: write
```

## Example Workflow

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

| Input | Required | Default | Description |
|---|---|---|---|
| `api-key` | yes | — | Flagsmith Organisation API key (store in GitHub Secrets). |
| `api-url` | no | `http://localhost:8000/api/v1/` | Flagsmith API base URL. |
| `dashboard-url` | no | `""` | Optional Flagsmith dashboard base URL for flag links. |
| `project` | no | `""` | Flagsmith project ID (defaults to `.vscode/settings.json` or first project). |
| `path` | no | `.` | Folder to scan. |
| `fail-on-missing` | no | `"true"` | Exit 1 when missing flag keys are found. |
| `comment-on-pr` | no | `"true"` | Post or update the `<!-- flaglens-report -->` PR comment. |
| `github-token` | no | `${{ github.token }}` | Token used to post/update PR comments (needs `pull-requests: write`). |

## Outputs

| Output | Description |
|---|---|
| `missing-count` | Number of unknown flag keys found. |
| `report-file` | Path to the missing-flags Markdown file. |
| `pr-report-file` | Path to the full `Flagwise Flag Report` Markdown file. |
| `json-file` | Path to the JSON check result. |
