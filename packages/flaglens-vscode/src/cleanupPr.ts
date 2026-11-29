// GitHub PR helper for `mode: cleanup`. Finds an existing open PR marked with
// `<!-- flaglens-cleanup -->` so repeated runs update one PR instead of opening duplicates.
// Pure helpers are exported for unit tests; never logs tokens.

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { CLEANUP_PR_MARKER } from "./cleanup.ts";

export interface GitHubPullSummary {
  number: number;
  html_url: string;
  body: string | null;
  state: string;
  head: { ref: string };
  base: { ref: string };
}

export interface OpenCleanupPr {
  number: number;
  url: string;
  headRef: string;
}

export interface UpsertCleanupPrOptions {
  repository: string;
  baseBranch: string;
  headBranch: string;
  title: string;
  body: string;
  token: string;
  apiUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface UpsertCleanupPrResult {
  action: "created" | "updated";
  number: number;
  url: string;
  headRef: string;
}

/** Finds the first open PR targeting `baseBranch` whose body includes `<!-- flaglens-cleanup -->`. */
export function findOpenCleanupPr(
  prs: readonly GitHubPullSummary[],
  baseBranch?: string,
): OpenCleanupPr | undefined {
  for (const pr of prs) {
    if (pr.state !== "open") continue;
    if (baseBranch && pr.base.ref !== baseBranch) continue;
    if (pr.body?.includes(CLEANUP_PR_MARKER)) {
      return { number: pr.number, url: pr.html_url, headRef: pr.head.ref };
    }
  }
  return undefined;
}

/** Builds a consistent PR title for automated flag cleanup PRs. */
export function buildCleanupPrTitle(removedCount: number, dateStr: string): string {
  const noun = removedCount === 1 ? "flag" : "flags";
  return `chore(flags): remove ${removedCount} rolled-out ${noun} (${dateStr})`;
}

/** Reuses an existing open cleanup PR's head branch so updates overwrite cleanly without duplicate PRs. */
export function resolveCleanupHeadBranch(
  existingPr: Pick<OpenCleanupPr, "headRef"> | undefined,
  defaultHeadBranch: string,
): string {
  return existingPr ? existingPr.headRef : defaultHeadBranch;
}

function githubHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "Content-Type": "application/json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "flaglens-cleanup-bot",
  };
}

async function githubRequest<T>(
  fetchImpl: typeof fetch,
  url: string,
  token: string,
  init?: RequestInit,
): Promise<T> {
  const res = await fetchImpl(url, {
    ...init,
    headers: { ...githubHeaders(token), ...(init?.headers as Record<string, string> | undefined) },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    // Never include request headers or tokens in thrown errors.
    throw new Error(`GitHub API ${init?.method ?? "GET"} ${new URL(url).pathname} failed (${res.status}): ${text.slice(0, 300)}`);
  }
  return (await res.json()) as T;
}

export async function listOpenCleanupPr(options: {
  repository: string;
  baseBranch: string;
  token: string;
  apiUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<OpenCleanupPr | undefined> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const apiUrl = (options.apiUrl ?? "https://api.github.com").replace(/\/+$/, "");
  const query = new URLSearchParams({
    state: "open",
    base: options.baseBranch,
    per_page: "100",
  });
  const prs = await githubRequest<GitHubPullSummary[]>(
    fetchImpl,
    `${apiUrl}/repos/${options.repository}/pulls?${query.toString()}`,
    options.token,
  );
  return findOpenCleanupPr(prs, options.baseBranch);
}

/** Creates a cleanup PR, or updates an existing open PR marked with `<!-- flaglens-cleanup -->`. */
export async function upsertCleanupPr(options: UpsertCleanupPrOptions): Promise<UpsertCleanupPrResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const apiUrl = (options.apiUrl ?? "https://api.github.com").replace(/\/+$/, "");
  const existing = await listOpenCleanupPr({
    repository: options.repository,
    baseBranch: options.baseBranch,
    token: options.token,
    apiUrl,
    fetchImpl,
  });

  if (existing) {
    const updated = await githubRequest<GitHubPullSummary>(
      fetchImpl,
      `${apiUrl}/repos/${options.repository}/pulls/${existing.number}`,
      options.token,
      {
        method: "PATCH",
        body: JSON.stringify({ title: options.title, body: options.body }),
      },
    );
    return {
      action: "updated",
      number: updated.number,
      url: updated.html_url,
      headRef: updated.head.ref,
    };
  }

  const created = await githubRequest<GitHubPullSummary>(
    fetchImpl,
    `${apiUrl}/repos/${options.repository}/pulls`,
    options.token,
    {
      method: "POST",
      body: JSON.stringify({
        title: options.title,
        body: options.body,
        head: options.headBranch,
        base: options.baseBranch,
      }),
    },
  );
  return {
    action: "created",
    number: created.number,
    url: created.html_url,
    headRef: created.head.ref,
  };
}

async function runCli(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      repo: { type: "string" },
      base: { type: "string" },
      head: { type: "string" },
      title: { type: "string" },
      "body-file": { type: "string" },
      "api-url": { type: "string" },
    },
  });
  const sub = positionals[0];
  const token = process.env.GITHUB_TOKEN;
  const repository = values.repo ?? process.env.GITHUB_REPOSITORY;
  const baseBranch = values.base;
  const apiUrl = values["api-url"] ?? process.env.GITHUB_API_URL ?? "https://api.github.com";

  if (!token || !repository || !baseBranch || (sub !== "find" && sub !== "upsert")) {
    console.error("Usage: cleanupPr.ts <find|upsert> --repo owner/name --base branch [--head branch --title t --body-file f]");
    return 2;
  }

  if (sub === "find") {
    const found = await listOpenCleanupPr({ repository, baseBranch, token, apiUrl });
    console.log(JSON.stringify(found ?? null));
    return 0;
  }

  if (!values.head || !values.title || !values["body-file"]) {
    console.error("upsert requires --head, --title, and --body-file.");
    return 2;
  }
  const body = await readFile(values["body-file"], "utf8");
  const result = await upsertCleanupPr({
    repository,
    baseBranch,
    headBranch: values.head,
    title: values.title,
    body,
    token,
    apiUrl,
  });
  console.log(JSON.stringify(result));
  return 0;
}

const isEntrypoint = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isEntrypoint) {
  runCli()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 2;
    });
}
