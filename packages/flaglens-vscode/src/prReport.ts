// Builds and formats the "FlagLens Flag Report" markdown for pull request comments.
// Pure logic + Flagsmith read-only queries, no `vscode` import.

import type { CheckFinding, CheckResult } from "./check.ts";
import { computeHealth } from "./flagHealth.ts";
import { findFlagReferences } from "./flagScanner.ts";
import type { Environment, Feature, FlagsmithClient } from "./flagsmithClient.ts";
import { dashboardBaseUrl, dashboardFeatureUrl, isProductionName } from "./format.ts";
import { readTrackedFiles, type ScannedFile } from "./repoFiles.ts";

export const PR_REPORT_MARKER = "<!-- flaglens-report -->";

export interface OffInProdEntry {
  name: string;
  environmentName: string;
  file: string;
  line: number;
  dashboardUrl: string;
}

export interface RolledOutEntry {
  name: string;
  environmentCount: number;
  dashboardUrl: string;
}

export interface PrFlagReport {
  project: string;
  flagCount: number;
  filesScanned: number;
  dashboardProjectUrl: string;
  unknownFlags: CheckFinding[];
  offInProduction: OffInProdEntry[];
  fullyRolledOut: RolledOutEntry[];
}

export interface BuildPrReportInput {
  projectId: number;
  projectName: string;
  environments: readonly Environment[];
  featuresByEnvironment: ReadonlyMap<number, readonly Feature[]>;
  files: readonly ScannedFile[];
  callPatterns: readonly string[];
  unknownFlags: readonly CheckFinding[];
  changedFiles: readonly string[];
  dashboardBase: string;
}

function normalizePath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "");
}

function pickDashboardLink(
  dashboardBase: string,
  projectId: number,
  flagName: string,
  environments: readonly Environment[],
  featuresByEnvironment: ReadonlyMap<number, readonly Feature[]>,
): string {
  const ordered = [
    ...environments.filter((e) => isProductionName(e.name)),
    ...environments.filter((e) => !isProductionName(e.name)),
  ];
  for (const env of ordered) {
    const feature = featuresByEnvironment.get(env.id)?.find((f) => f.name === flagName);
    if (feature) {
      return dashboardFeatureUrl(dashboardBase, projectId, env.api_key, feature.id);
    }
  }
  return `${dashboardBase}/project/${projectId}`;
}

export function buildPrReport(input: BuildPrReportInput): PrFlagReport {
  const flagNames = new Set<string>();
  for (const features of input.featuresByEnvironment.values()) {
    for (const f of features) flagNames.add(f.name);
  }

  const changedSet = new Set(input.changedFiles.map(normalizePath).filter(Boolean));
  const prodEnvs = input.environments.filter((e) => isProductionName(e.name));
  const offInProduction: OffInProdEntry[] = [];
  const seenOff = new Set<string>();

  if (changedSet.size > 0 && prodEnvs.length > 0) {
    const changedScanned = input.files.filter((f) => changedSet.has(normalizePath(f.path)));
    for (const file of changedScanned) {
      for (const ref of findFlagReferences(file.text, flagNames)) {
        for (const env of prodEnvs) {
          const dedupKey = `${env.id}:${ref.name}`;
          if (seenOff.has(dedupKey)) continue;
          const feature = input.featuresByEnvironment.get(env.id)?.find((f) => f.name === ref.name);
          if (!feature || feature.is_archived === true) continue;
          if (feature.environment_feature_state?.enabled === false) {
            seenOff.add(dedupKey);
            offInProduction.push({
              name: ref.name,
              environmentName: env.name,
              file: file.path,
              line: ref.line + 1,
              dashboardUrl: dashboardFeatureUrl(input.dashboardBase, input.projectId, env.api_key, feature.id),
            });
          }
        }
      }
    }
  }
  offInProduction.sort((a, b) => a.name.localeCompare(b.name) || a.environmentName.localeCompare(b.environmentName));

  const health = computeHealth({
    environments: input.environments,
    featuresByEnvironment: input.featuresByEnvironment,
    files: input.files,
    callPatterns: input.callPatterns,
  });
  const unusedSet = new Set(health.unused);
  const fullyRolledOut: RolledOutEntry[] = health.fullyRolledOut
    .filter((name) => !unusedSet.has(name))
    .map((name) => ({
      name,
      environmentCount: input.environments.length,
      dashboardUrl: pickDashboardLink(
        input.dashboardBase,
        input.projectId,
        name,
        input.environments,
        input.featuresByEnvironment,
      ),
    }));

  return {
    project: input.projectName,
    flagCount: flagNames.size,
    filesScanned: input.files.length,
    dashboardProjectUrl: `${input.dashboardBase}/project/${input.projectId}`,
    unknownFlags: [...input.unknownFlags],
    offInProduction,
    fullyRolledOut,
  };
}

export function formatPrReportMarkdown(report: PrFlagReport): string {
  const lines = [PR_REPORT_MARKER, "### FlagLens Flag Report"];

  const hasIssues =
    report.unknownFlags.length > 0 ||
    report.offInProduction.length > 0 ||
    report.fullyRolledOut.length > 0;

  if (!hasIssues) {
    lines.push(
      "",
      `All flags look healthy in Flagsmith project **[${report.project}](${report.dashboardProjectUrl})**.`,
      "",
      `<sub>${report.flagCount} flags, ${report.filesScanned} files scanned.</sub>`,
    );
    return lines.join("\n");
  }

  if (report.unknownFlags.length > 0) {
    lines.push(
      "",
      "#### Unknown flags",
      "",
      "| Location | Key | Did you mean | Dashboard |",
      "|---|---|---|---|",
      ...report.unknownFlags.map(
        (f) =>
          `| \`${f.file}:${f.line}\` | \`${f.key}\` | ${f.suggestion ? `\`${f.suggestion}\`` : "–"} | [Open project](${report.dashboardProjectUrl}) |`,
      ),
    );
  }

  if (report.offInProduction.length > 0) {
    lines.push(
      "",
      "#### Off in Production (referenced in PR changes)",
      "",
      "| Flag | Environment | Referenced at | Dashboard |",
      "|---|---|---|---|",
      ...report.offInProduction.map(
        (f) =>
          `| \`${f.name}\` | ${f.environmentName} | \`${f.file}:${f.line}\` | [View flag](${f.dashboardUrl}) |`,
      ),
    );
  }

  if (report.fullyRolledOut.length > 0) {
    lines.push(
      "",
      "#### Fully rolled out (cleanup candidates)",
      "",
      "| Flag | Status | Dashboard |",
      "|---|---|---|",
      ...report.fullyRolledOut.map(
        (f) =>
          `| \`${f.name}\` | on in all ${f.environmentCount} environments | [View flag](${f.dashboardUrl}) |`,
      ),
    );
  }

  lines.push("", `<sub>${report.flagCount} flags, ${report.filesScanned} files scanned.</sub>`);
  return lines.join("\n");
}

export interface RunPrReportOptions {
  client: FlagsmithClient;
  projectId?: number;
  cwd: string;
  excludeGlobs: readonly string[];
  callPatterns: readonly string[];
  changedFiles: readonly string[];
  apiUrl: string;
  dashboardUrl?: string;
  checkResult: CheckResult;
}

export async function runPrReport(options: RunPrReportOptions): Promise<PrFlagReport> {
  const projects = await options.client.listProjects();
  const project = options.projectId ? projects.find((p) => p.id === options.projectId) : projects[0];
  if (!project) {
    throw new Error(options.projectId ? `Project ${options.projectId} not found.` : "No projects in Flagsmith.");
  }

  const environments = await options.client.listEnvironments(project.id);
  const envFeatures = await Promise.all(
    environments.map(async (env) => [env.id, await options.client.listFeatures(project.id, env.id)] as const),
  );
  const featuresByEnvironment = new Map<number, readonly Feature[]>(envFeatures);
  const { files } = await readTrackedFiles(options.cwd, options.excludeGlobs);

  return buildPrReport({
    projectId: project.id,
    projectName: project.name,
    environments,
    featuresByEnvironment,
    files,
    callPatterns: options.callPatterns,
    unknownFlags: options.checkResult.findings,
    changedFiles: options.changedFiles,
    dashboardBase: dashboardBaseUrl(options.apiUrl, options.dashboardUrl ?? ""),
  });
}
