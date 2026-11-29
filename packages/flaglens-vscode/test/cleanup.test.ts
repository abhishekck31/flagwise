import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
  CLEANUP_PR_MARKER,
  evaluateCleanup,
  formatCleanupReportMarkdown,
  runCleanup,
} from "../src/cleanup.ts";
import {
  buildCleanupPrTitle,
  findOpenCleanupPr,
  resolveCleanupHeadBranch,
  upsertCleanupPr,
} from "../src/cleanupPr.ts";
import { DEFAULT_EXCLUDE_GLOBS } from "../src/codeReferences.ts";
import { FlagsmithClient, type Environment, type Feature, type Tag } from "../src/flagsmithClient.ts";

const devEnv: Environment = {
  id: 1,
  name: "Development",
  api_key: "dev-key",
  project: 1,
  use_v2_feature_versioning: false,
};

const prodEnv: Environment = {
  id: 2,
  name: "Production",
  api_key: "prod-key",
  project: 1,
  use_v2_feature_versioning: false,
};

function makeFeature(id: number, name: string, enabled: boolean, extra: Partial<Feature> = {}): Feature {
  return {
    id,
    name,
    type: "STANDARD",
    description: null,
    environment_feature_state: { id: id * 10, enabled, feature_state_value: null },
    code_references_counts: [],
    is_archived: false,
    multivariate_options: [],
    num_segment_overrides: 0,
    num_identity_overrides: 0,
    is_num_identity_overrides_complete: true,
    tags: [],
    ...extra,
  };
}

describe("evaluateCleanup eligibility rules & PR markdown rendering", () => {
  it("keeps only fully-eligible flags and records clear skip reasons & archive candidates", () => {
    const tags: Tag[] = [
      { id: 10, label: "permanent", is_permanent: true },
      { id: 11, label: "kill-switch", is_permanent: false },
    ];

    const devFeatures: Feature[] = [
      makeFeature(1, "clean_flag", true),
      makeFeature(2, "off_in_prod", true),
      makeFeature(3, "mv_flag", true, { type: "MULTIVARIATE", multivariate_options: [{ id: 1 }] }),
      makeFeature(4, "seg_flag", true, { num_segment_overrides: 1 }),
      makeFeature(5, "id_flag", true, { num_identity_overrides: 2 }),
      makeFeature(6, "dep_flag", true),
      makeFeature(7, "perm_tag_flag", true, { tags: [10] }),
      makeFeature(8, "kill_tag_flag", true, { tags: [11] }),
      makeFeature(9, "unsupported_shape", true),
      makeFeature(10, "archived_flag", true, { is_archived: true }),
    ];

    const prodFeatures: Feature[] = devFeatures.map((f) =>
      f.name === "off_in_prod" ? makeFeature(f.id, f.name, false) : f,
    );

    const files = [
      {
        path: "src/app.ts",
        text: [
          'if (flagsmith.hasFeature("clean_flag")) {',
          "  runNew();",
          "} else {",
          "  runOld();",
          "}",
          'flagsmith.hasFeature("off_in_prod");',
          'flagsmith.getValue("mv_flag");',
          'flagsmith.hasFeature("seg_flag");',
          'flagsmith.hasFeature("id_flag");',
          'flagsmith.hasFeature("dep_flag");',
          'flagsmith.hasFeature("perm_tag_flag");',
          'flagsmith.hasFeature("kill_tag_flag");',
          'const enabled = flagsmith.hasFeature("unsupported_shape");',
          'flagsmith.hasFeature("archived_flag");',
        ].join("\n"),
      },
    ];

    const res = evaluateCleanup({
      projectId: 1,
      projectName: "FlagLens",
      environments: [devEnv, prodEnv],
      featuresByEnvironment: new Map([
        [devEnv.id, devFeatures],
        [prodEnv.id, prodFeatures],
      ]),
      tags,
      dependenciesByFlag: new Map([["dep_flag", true]]),
      files,
      dashboardBase: "http://localhost:8000",
    });

    assert.deepEqual(
      res.removable.map((r) => r.name),
      ["clean_flag"],
    );
    assert.deepEqual(
      res.archiveCandidates.map((a) => ({ name: a.name, references: a.references })),
      [{ name: "archived_flag", references: 1 }],
    );

    const skipByName = new Map(res.skipped.map((s) => [s.name, s.reason]));
    assert.match(skipByName.get("off_in_prod") ?? "", /not enabled in all environments/);
    assert.match(skipByName.get("mv_flag") ?? "", /multivariate/);
    assert.match(skipByName.get("seg_flag") ?? "", /segment overrides/);
    assert.match(skipByName.get("id_flag") ?? "", /identity overrides/);
    assert.match(skipByName.get("dep_flag") ?? "", /dependencies/);
    assert.match(skipByName.get("perm_tag_flag") ?? "", /permanent/);
    assert.match(skipByName.get("kill_tag_flag") ?? "", /kill-switch/);
    assert.match(skipByName.get("unsupported_shape") ?? "", /not the whole condition/);

    const md = formatCleanupReportMarkdown({
      ...res,
      dryRun: false,
      removed: [
        {
          name: "clean_flag",
          statesPerEnv: [
            { environment: "Development", state: "on" },
            { environment: "Production", state: "on" },
          ],
          filesChanged: ["src/app.ts"],
          linesRemoved: 3,
          dashboardUrl: "http://localhost:8000/project/1/environment/prod-key/features?feature=1",
        },
      ],
    });

    assert.ok(md.startsWith(CLEANUP_PR_MARKER));
    assert.match(md, /#### Removed flags/);
    assert.match(md, /`clean_flag` \| Development: on, Production: on \| `src\/app\.ts` \| 3 \| \[View flag\]/);
    assert.match(md, /#### Skipped flags/);
    assert.match(md, /#### Archive candidates/);
    assert.match(md, /`archived_flag` \| 1 \| \[View flag\]/);
  });
});

describe("runCleanup codemod + verification on temp repo", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "flaglens-cleanup-"));
  after(() => rmSync(dir, { recursive: true, force: true }));

  it("keeps verified removals and reverts flags whose removal fails verification", async () => {
    mkdirSync(path.join(dir, "src"), { recursive: true });
    writeFileSync(
      path.join(dir, "src", "good.ts"),
      [
        "declare const flagsmith: { hasFeature(k: string): boolean };",
        "function runNew() {}",
        "function runOld() {}",
        'if (flagsmith.hasFeature("good_flag")) {',
        "  runNew();",
        "} else {",
        "  runOld();",
        "}",
        "",
      ].join("\n"),
    );
    writeFileSync(
      path.join(dir, "src", "broken.ts"),
      [
        "declare const flagsmith: { hasFeature(k: string): boolean };",
        'if (flagsmith.hasFeature("bad_verify_flag")) {',
        "  // missingSymbol(); causes check script to fail when uncommented/exposed",
        "  __BAD_FLAG_REMOVED__();",
        "}",
        "",
      ].join("\n"),
    );
    execFileSync("git", ["init", "-q"], { cwd: dir });
    execFileSync("git", ["add", "."], { cwd: dir });

    const BASE = "http://localhost:8000/api/v1";
    const devFeatures = [makeFeature(1, "good_flag", true), makeFeature(2, "bad_verify_flag", true)];
    const prodFeatures = [makeFeature(1, "good_flag", true), makeFeature(2, "bad_verify_flag", true)];

    const fetchFn = (async (input: string | URL | Request) => {
      const url = String(input);
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
      if (url === `${BASE}/projects/`) return json([{ id: 1, name: "FlagLens", organisation: 1 }]);
      if (url === `${BASE}/projects/1/tags/`) return json({ next: null, results: [] });
      if (url === `${BASE}/environments/?project=1`) return json({ next: null, results: [devEnv, prodEnv] });
      if (url === `${BASE}/projects/1/features/?environment=1`) return json({ next: null, results: devFeatures });
      if (url === `${BASE}/projects/1/features/?environment=2`) return json({ next: null, results: prodFeatures });
      if (url.includes("/dependencies/") || url.includes("/dependents/")) return json({ results: [] });
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    // Fails verification if __BAD_FLAG_REMOVED__ appears outside an if block (i.e. at top-level start of line)
    const verifyCmd = `node -e "const fs=require('fs'); const s=fs.readFileSync('src/broken.ts','utf8'); if(/^__BAD_FLAG_REMOVED__/m.test(s)) process.exit(1);"`;

    const result = await runCleanup({
      client: new FlagsmithClient(BASE, "k", fetchFn),
      cwd: dir,
      excludeGlobs: DEFAULT_EXCLUDE_GLOBS,
      apiUrl: BASE,
      dryRun: false,
      verifyCommand: verifyCmd,
    });

    assert.deepEqual(
      result.removed.map((r) => r.name),
      ["good_flag"],
    );
    assert.equal(result.skipped.length, 1);
    assert.equal(result.skipped[0]?.name, "bad_verify_flag");
    assert.match(result.skipped[0]?.reason ?? "", /verification failed/);

    const goodAfter = readFileSync(path.join(dir, "src", "good.ts"), "utf8");
    assert.doesNotMatch(goodAfter, /good_flag/);
    assert.match(goodAfter, /runNew\(\);/);

    const brokenAfter = readFileSync(path.join(dir, "src", "broken.ts"), "utf8");
    assert.match(brokenAfter, /bad_verify_flag/); // reverted cleanly
  });
});

describe("cleanupPr helpers and PR upsert", () => {
  it("finds an existing open PR containing the cleanup marker for the target base branch", () => {
    const match = findOpenCleanupPr(
      [
        {
          number: 10,
          html_url: "https://github.com/org/repo/pull/10",
          body: `${CLEANUP_PR_MARKER}\nReport`,
          state: "closed",
          head: { ref: "flaglens/cleanup-2026-11-20" },
          base: { ref: "main" },
        },
        {
          number: 11,
          html_url: "https://github.com/org/repo/pull/11",
          body: `${CLEANUP_PR_MARKER}\nReport`,
          state: "open",
          head: { ref: "flaglens/cleanup-2026-11-28" },
          base: { ref: "develop" },
        },
        {
          number: 12,
          html_url: "https://github.com/org/repo/pull/12",
          body: `${CLEANUP_PR_MARKER}\nReport`,
          state: "open",
          head: { ref: "flaglens/cleanup-2026-11-29" },
          base: { ref: "main" },
        },
      ],
      "main",
    );
    assert.deepEqual(match, {
      number: 12,
      url: "https://github.com/org/repo/pull/12",
      headRef: "flaglens/cleanup-2026-11-29",
    });
    assert.equal(resolveCleanupHeadBranch(match, "flaglens/cleanup-2026-11-30"), "flaglens/cleanup-2026-11-29");
    assert.equal(resolveCleanupHeadBranch(undefined, "flaglens/cleanup-2026-11-30"), "flaglens/cleanup-2026-11-30");
    assert.equal(buildCleanupPrTitle(1, "2026-11-29"), "chore(flags): remove 1 rolled-out flag (2026-11-29)");
    assert.equal(buildCleanupPrTitle(3, "2026-11-29"), "chore(flags): remove 3 rolled-out flags (2026-11-29)");
  });

  it("creates a new PR when no open cleanup PR exists", async () => {
    const calls: Array<{ method: string; url: string; body?: unknown }> = [];
    const fetchFn = (async (url: string | URL, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const parsedBody = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, url: String(url), body: parsedBody });
      if (method === "GET") {
        return new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(
        JSON.stringify({
          number: 42,
          html_url: "https://github.com/org/repo/pull/42",
          body: parsedBody.body,
          state: "open",
          head: { ref: parsedBody.head },
          base: { ref: parsedBody.base },
        }),
        { status: 201, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const result = await upsertCleanupPr({
      repository: "org/repo",
      baseBranch: "main",
      headBranch: "flaglens/cleanup-2026-11-29",
      title: "chore(flags): remove 1 rolled-out flag (2026-11-29)",
      body: `${CLEANUP_PR_MARKER}\nhello`,
      token: "ghp_secret",
      apiUrl: "https://api.github.com",
      fetchImpl: fetchFn,
    });

    assert.deepEqual(result, {
      action: "created",
      number: 42,
      url: "https://github.com/org/repo/pull/42",
      headRef: "flaglens/cleanup-2026-11-29",
    });
    assert.equal(calls.length, 2);
    assert.equal(calls[1]?.method, "POST");
  });

  it("updates an existing open cleanup PR instead of opening a duplicate", async () => {
    const calls: Array<{ method: string; url: string; body?: unknown }> = [];
    const fetchFn = (async (url: string | URL, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const parsedBody = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, url: String(url), body: parsedBody });
      if (method === "GET") {
        return new Response(
          JSON.stringify([
            {
              number: 15,
              html_url: "https://github.com/org/repo/pull/15",
              body: `${CLEANUP_PR_MARKER}\nold report`,
              state: "open",
              head: { ref: "flaglens/cleanup-2026-11-28" },
              base: { ref: "main" },
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          number: 15,
          html_url: "https://github.com/org/repo/pull/15",
          body: parsedBody.body,
          state: "open",
          head: { ref: "flaglens/cleanup-2026-11-28" },
          base: { ref: "main" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const result = await upsertCleanupPr({
      repository: "org/repo",
      baseBranch: "main",
      headBranch: "flaglens/cleanup-2026-11-29",
      title: "chore(flags): remove 2 rolled-out flags (2026-11-29)",
      body: `${CLEANUP_PR_MARKER}\nnew report`,
      token: "ghp_secret",
      apiUrl: "https://api.github.com",
      fetchImpl: fetchFn,
    });

    assert.deepEqual(result, {
      action: "updated",
      number: 15,
      url: "https://github.com/org/repo/pull/15",
      headRef: "flaglens/cleanup-2026-11-28",
    });
    assert.equal(calls.length, 2);
    assert.equal(calls[1]?.method, "PATCH");
    assert.match(calls[1]?.url ?? "", /\/pulls\/15$/);
  });
});
