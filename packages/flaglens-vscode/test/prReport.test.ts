import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { runCheck } from "../src/check.ts";
import { DEFAULT_EXCLUDE_GLOBS } from "../src/codeReferences.ts";
import { DEFAULT_CALL_PATTERNS } from "../src/flagScanner.ts";
import { FlagsmithClient, type Environment, type Feature } from "../src/flagsmithClient.ts";
import { buildPrReport, formatPrReportMarkdown, PR_REPORT_MARKER, runPrReport } from "../src/prReport.ts";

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

function makeFeature(id: number, name: string, enabled: boolean, isArchived = false): Feature {
  return {
    id,
    name,
    type: "STANDARD",
    description: null,
    environment_feature_state: { id: id * 10, enabled, feature_state_value: null },
    code_references_counts: [],
    is_archived: isArchived,
  };
}

describe("buildPrReport and formatPrReportMarkdown", () => {
  it("renders unknown flags, off-in-prod PR changes, fully rolled out cleanup candidates, and dashboard links", () => {
    const featuresByEnv = new Map<number, Feature[]>([
      [
        devEnv.id,
        [
          makeFeature(1, "checkout_cta_variant", true),
          makeFeature(2, "enable_express_checkout", true),
          makeFeature(3, "unused_rolled_out", true),
          makeFeature(4, "off_in_untouched_file", true),
          makeFeature(5, "archived_rolled_out", true, true),
        ],
      ],
      [
        prodEnv.id,
        [
          makeFeature(1, "checkout_cta_variant", true),
          makeFeature(2, "enable_express_checkout", false),
          makeFeature(3, "unused_rolled_out", true),
          makeFeature(4, "off_in_untouched_file", false),
          makeFeature(5, "archived_rolled_out", true, true),
        ],
      ],
    ]);

    const files = [
      {
        path: "src/checkout.tsx",
        text: [
          'const cta = flagsmith.getValue("checkout_cta_varient");',
          'const fast = flagsmith.hasFeature("enable_express_checkout");',
          'const realCta = flagsmith.getValue("checkout_cta_variant");',
          'const archived = flagsmith.hasFeature("archived_rolled_out");',
        ].join("\n"),
      },
      {
        path: "src/other.ts",
        text: 'flagsmith.hasFeature("off_in_untouched_file");\n',
      },
    ];

    const report = buildPrReport({
      projectId: 1,
      projectName: "FlagLens",
      environments: [devEnv, prodEnv],
      featuresByEnvironment: featuresByEnv,
      files,
      callPatterns: DEFAULT_CALL_PATTERNS,
      unknownFlags: [
        {
          key: "checkout_cta_varient",
          file: "src/checkout.tsx",
          line: 1,
          column: 32,
          suggestion: "checkout_cta_variant",
        },
      ],
      changedFiles: ["src/checkout.tsx"],
      dashboardBase: "http://localhost:8000",
    });

    assert.equal(report.unknownFlags.length, 1);
    assert.deepEqual(report.offInProduction, [
      {
        name: "enable_express_checkout",
        environmentName: "Production",
        file: "src/checkout.tsx",
        line: 2,
        dashboardUrl: "http://localhost:8000/project/1/environment/prod-key/features?feature=2",
      },
    ]);
    assert.deepEqual(report.fullyRolledOut, [
      {
        name: "checkout_cta_variant",
        environmentCount: 2,
        dashboardUrl: "http://localhost:8000/project/1/environment/prod-key/features?feature=1",
      },
    ]);

    const md = formatPrReportMarkdown(report);
    assert.ok(md.startsWith(PR_REPORT_MARKER));
    assert.match(md, /### Flagwise Flag Report/);
    assert.match(md, /`checkout_cta_varient` \| `checkout_cta_variant`/);
    assert.match(md, /`enable_express_checkout` \| Production \| `src\/checkout\.tsx:2` \| \[View flag\]\(http:\/\/localhost:8000\/project\/1\/environment\/prod-key\/features\?feature=2\)/);
    assert.match(md, /`checkout_cta_variant` \| on in all 2 environments \| \[View flag\]\(http:\/\/localhost:8000\/project\/1\/environment\/prod-key\/features\?feature=1\)/);
    assert.doesNotMatch(md, /off_in_untouched_file/);
    assert.doesNotMatch(md, /unused_rolled_out/);
    assert.doesNotMatch(md, /archived_rolled_out/);
  });

  it("renders a short healthy message when there is nothing to report", () => {
    const featuresByEnv = new Map<number, Feature[]>([
      [devEnv.id, [makeFeature(1, "feature_a", true)]],
      [prodEnv.id, [makeFeature(1, "feature_a", false)]],
    ]);

    const report = buildPrReport({
      projectId: 1,
      projectName: "FlagLens",
      environments: [devEnv, prodEnv],
      featuresByEnvironment: featuresByEnv,
      files: [{ path: "src/other.ts", text: 'flagsmith.hasFeature("feature_a");\n' }],
      callPatterns: DEFAULT_CALL_PATTERNS,
      unknownFlags: [],
      changedFiles: ["src/clean.ts"],
      dashboardBase: "http://localhost:8000",
    });

    const md = formatPrReportMarkdown(report);
    assert.ok(md.startsWith(PR_REPORT_MARKER));
    assert.match(md, /All flags look healthy/);
    assert.match(md, /http:\/\/localhost:8000\/project\/1/);
    assert.doesNotMatch(md, /#### Unknown flags/);
    assert.doesNotMatch(md, /#### Off in Production/);
    assert.doesNotMatch(md, /#### Fully rolled out/);
  });
});

describe("runPrReport", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "flaglens-pr-report-"));
  after(() => rmSync(dir, { recursive: true, force: true }));

  it("reuses FlagsmithClient and repo scanning end-to-end without network", async () => {
    mkdirSync(path.join(dir, "src"), { recursive: true });
    writeFileSync(
      path.join(dir, "src", "app.ts"),
      'flagsmith.hasFeature("enable_express_checkout");\nflagsmith.getValue("checkout_cta_varient");\n',
    );
    execFileSync("git", ["init", "-q"], { cwd: dir });
    execFileSync("git", ["add", "."], { cwd: dir });

    const BASE = "http://localhost:8000/api/v1";
    const fetchFn = (async (input: string | URL | Request) => {
      const url = String(input);
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
      if (url === `${BASE}/projects/`) return json([{ id: 1, name: "FlagLens", organisation: 1 }]);
      if (url === `${BASE}/environments/?project=1`) return json({ next: null, results: [devEnv, prodEnv] });
      if (url === `${BASE}/projects/1/features/?environment=1`) {
        return json({
          next: null,
          results: [makeFeature(1, "checkout_cta_variant", true), makeFeature(2, "enable_express_checkout", true)],
        });
      }
      if (url === `${BASE}/projects/1/features/?environment=2`) {
        return json({
          next: null,
          results: [makeFeature(1, "checkout_cta_variant", true), makeFeature(2, "enable_express_checkout", false)],
        });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const client = new FlagsmithClient(BASE, "k", fetchFn);
    const checkResult = await runCheck({
      client,
      cwd: dir,
      excludeGlobs: DEFAULT_EXCLUDE_GLOBS,
      callPatterns: DEFAULT_CALL_PATTERNS,
    });
    assert.equal(checkResult.findings.length, 1);

    const report = await runPrReport({
      client,
      cwd: dir,
      excludeGlobs: DEFAULT_EXCLUDE_GLOBS,
      callPatterns: DEFAULT_CALL_PATTERNS,
      changedFiles: ["src/app.ts"],
      apiUrl: BASE,
      checkResult,
    });

    assert.equal(report.unknownFlags.length, 1);
    assert.equal(report.offInProduction.length, 1);
    assert.equal(report.offInProduction[0]?.name, "enable_express_checkout");
  });
});
