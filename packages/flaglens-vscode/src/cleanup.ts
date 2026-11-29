// Cleanup bot logic: eligibility checks, dry-run/apply AST codemod using removeFlag.ts,
// verification, and PR markdown rendering. No `vscode` import and strictly read-only on Flagsmith.

import { exec } from "node:child_process";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { isFullyRolledOut, sharedValue } from "./flagHealth.ts";
import { findFlagReferences } from "./flagScanner.ts";
import type { Environment, Feature, FlagsmithClient, Tag } from "./flagsmithClient.ts";
import { dashboardBaseUrl, dashboardFeatureUrl, isProductionName } from "./format.ts";
import { isSupportedFile, removeFlag } from "./removeFlag.ts";
import { readTrackedFiles, type ScannedFile } from "./repoFiles.ts";

const execAsync = promisify(exec);

export const CLEANUP_PR_MARKER = "<!-- flaglens-cleanup -->";

export interface CleanupRemovedFlag {
  name: string;
  statesPerEnv: Array<{ environment: string; state: string }>;
  filesChanged: string[];
  linesRemoved: number;
  dashboardUrl: string;
}

export interface CleanupSkippedFlag {
  name: string;
  reason: string;
  dashboardUrl: string;
}

export interface CleanupArchiveCandidate {
  name: string;
  references: number;
  dashboardUrl: string;
}

export interface CleanupCandidate {
  name: string;
  featureId: number;
  statesPerEnv: Array<{ environment: string; state: string }>;
  dashboardUrl: string;
  edits: Array<{ path: string; before: string; after: string; linesRemoved: number }>;
}

export interface CleanupEvaluation {
  projectName: string;
  projectId: number;
  filesScanned: number;
  dryRun: boolean;
  removable: CleanupCandidate[];
  removed: CleanupRemovedFlag[];
  skipped: CleanupSkippedFlag[];
  archiveCandidates: CleanupArchiveCandidate[];
}

export interface EvaluateCleanupInput {
  projectId: number;
  projectName: string;
  environments: readonly Environment[];
  featuresByEnvironment: ReadonlyMap<number, readonly Feature[]>;
  tags: readonly Tag[];
  dependenciesByFlag: ReadonlyMap<string, boolean>;
  files: readonly ScannedFile[];
  dashboardBase: string;
}

const PROTECTED_TAG_NAME = /permanent|kill[-_\s]?switch/i;

function pickDashboardUrl(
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
    if (feature) return dashboardFeatureUrl(dashboardBase, projectId, env.api_key, feature.id);
  }
  return `${dashboardBase}/project/${projectId}`;
}

function countLinesRemoved(before: string, after: string): number {
  const b = before.split(/\r?\n/).length;
  const a = after.split(/\r?\n/).length;
  return Math.max(0, b - a);
}

/**
 * Evaluates all flags in the project for cleanup eligibility without touching disk or Flagsmith.
 */
export function evaluateCleanup(input: EvaluateCleanupInput): Omit<CleanupEvaluation, "dryRun" | "removed"> {
  const tagById = new Map(input.tags.map((t) => [t.id, t]));
  const allFlagNames = new Set<string>();
  const featureMetaByName = new Map<string, Feature[]>();

  for (const env of input.environments) {
    for (const feature of input.featuresByEnvironment.get(env.id) ?? []) {
      allFlagNames.add(feature.name);
      const list = featureMetaByName.get(feature.name) ?? [];
      list.push(feature);
      featureMetaByName.set(feature.name, list);
    }
  }

  // Map flag -> files referencing it
  const refsByFlag = new Map<string, Array<{ file: ScannedFile; count: number }>>();
  for (const file of input.files) {
    const counts = new Map<string, number>();
    for (const ref of findFlagReferences(file.text, allFlagNames)) {
      counts.set(ref.name, (counts.get(ref.name) ?? 0) + 1);
    }
    for (const [name, count] of counts) {
      const list = refsByFlag.get(name) ?? [];
      list.push({ file, count });
      refsByFlag.set(name, list);
    }
  }

  const removable: CleanupCandidate[] = [];
  const skipped: CleanupSkippedFlag[] = [];
  const archiveCandidates: CleanupArchiveCandidate[] = [];

  for (const name of [...allFlagNames].sort()) {
    const metas = featureMetaByName.get(name) ?? [];
    const firstMeta = metas[0];
    if (!firstMeta) continue;

    const dashboardUrl = pickDashboardUrl(
      input.dashboardBase,
      input.projectId,
      name,
      input.environments,
      input.featuresByEnvironment,
    );
    const fileRefs = refsByFlag.get(name) ?? [];
    const totalRefs = fileRefs.reduce((sum, r) => sum + r.count, 0);

    // Archived flags go into archiveCandidates, never the codemod.
    if (metas.some((m) => m.is_archived === true)) {
      archiveCandidates.push({ name, references: totalRefs, dashboardUrl });
      continue;
    }

    // Only consider flags actually referenced in code for code removal.
    if (totalRefs === 0) continue;

    // 1. Must be enabled in every environment (reuses Flag Health rule).
    if (!isFullyRolledOut(name, input.environments, input.featuresByEnvironment)) {
      const offEnvs = input.environments
        .filter((e) => {
          const f = input.featuresByEnvironment.get(e.id)?.find((x) => x.name === name);
          return f?.environment_feature_state?.enabled !== true;
        })
        .map((e) => e.name);
      skipped.push({
        name,
        reason: `not enabled in all environments (off/missing in: ${offEnvs.join(", ")})`,
        dashboardUrl,
      });
      continue;
    }

    // 2. No multivariate variants.
    if (metas.some((m) => m.type === "MULTIVARIATE" || (m.multivariate_options?.length ?? 0) > 0)) {
      skipped.push({ name, reason: "multivariate flag", dashboardUrl });
      continue;
    }

    // 3. No segment overrides.
    if (metas.some((m) => (m.num_segment_overrides ?? 0) > 0)) {
      skipped.push({ name, reason: "has segment overrides", dashboardUrl });
      continue;
    }

    // 4. No identity overrides.
    if (metas.some((m) => (m.num_identity_overrides ?? 0) > 0 || m.is_num_identity_overrides_complete === false)) {
      skipped.push({ name, reason: "has identity overrides", dashboardUrl });
      continue;
    }

    // 5. Not a dependency of / dependent on another flag.
    if (input.dependenciesByFlag.get(name) === true) {
      skipped.push({ name, reason: "has flag dependencies", dashboardUrl });
      continue;
    }

    // 6. Not tagged permanent or kill-switch.
    const protectedTag = metas
      .flatMap((m) => m.tags ?? [])
      .map((id) => tagById.get(id))
      .find((t) => t && (t.is_permanent === true || PROTECTED_TAG_NAME.test(t.label)));
    if (protectedTag) {
      skipped.push({ name, reason: `protected by tag "${protectedTag.label}"`, dashboardUrl });
      continue;
    }

    // 7. Codemod must handle EVERY reference cleanly.
    const literalValue = sharedValue(name, input.environments, input.featuresByEnvironment);
    const edits: CleanupCandidate["edits"] = [];
    let codemodError: string | undefined;

    for (const { file } of fileRefs) {
      if (!isSupportedFile(file.path)) {
        codemodError = `${file.path}: unsupported file type for AST codemod`;
        break;
      }
      const res = removeFlag(file.path, file.text, name, literalValue);
      if (res.manual.length > 0) {
        const first = res.manual[0]!;
        codemodError = `${file.path}:${first.line + 1}: ${first.reason}`;
        break;
      }
      if (res.rewrites > 0 && res.text !== file.text) {
        edits.push({
          path: file.path,
          before: file.text,
          after: res.text,
          linesRemoved: countLinesRemoved(file.text, res.text),
        });
      }
    }

    if (codemodError) {
      skipped.push({ name, reason: codemodError, dashboardUrl });
      continue;
    }
    if (edits.length === 0) {
      skipped.push({ name, reason: "no supported AST shapes to rewrite", dashboardUrl });
      continue;
    }

    const statesPerEnv = input.environments.map((env) => {
      const f = input.featuresByEnvironment.get(env.id)?.find((x) => x.name === name);
      const st = f?.environment_feature_state;
      const val =
        st && st.feature_state_value !== null && st.feature_state_value !== ""
          ? ` (${JSON.stringify(st.feature_state_value)})`
          : "";
      return { environment: env.name, state: `${st?.enabled ? "on" : "off"}${val}` };
    });

    removable.push({
      name,
      featureId: firstMeta.id,
      statesPerEnv,
      dashboardUrl,
      edits,
    });
  }

  return {
    projectName: input.projectName,
    projectId: input.projectId,
    filesScanned: input.files.length,
    removable,
    skipped,
    archiveCandidates,
  };
}

export function formatCleanupReportMarkdown(evaluation: CleanupEvaluation): string {
  const lines = [CLEANUP_PR_MARKER, "### Flagwise Flag Cleanup Report"];
  const items = evaluation.dryRun
    ? evaluation.removable.map((r) => ({
        name: r.name,
        statesPerEnv: r.statesPerEnv,
        filesChanged: r.edits.map((e) => e.path),
        linesRemoved: r.edits.reduce((s, e) => s + e.linesRemoved, 0),
        dashboardUrl: r.dashboardUrl,
      }))
    : evaluation.removed;

  if (evaluation.dryRun) {
    lines.push("", `> **Dry run** — no files modified and no PR opened.`);
  }

  if (items.length === 0) {
    lines.push("", evaluation.dryRun ? "No flags are eligible for automated removal." : "No flags were removed.");
  } else {
    lines.push(
      "",
      `#### ${evaluation.dryRun ? "Removable flags (dry run)" : "Removed flags"}`,
      "",
      "| Flag | Environment states | Files | Lines removed | Dashboard |",
      "|---|---|---|---:|---|",
      ...items.map((f) => {
        const states = f.statesPerEnv.map((s) => `${s.environment}: ${s.state}`).join(", ");
        const files = f.filesChanged.map((p) => `\`${p}\``).join(", ");
        return `| \`${f.name}\` | ${states} | ${files} | ${f.linesRemoved} | [View flag](${f.dashboardUrl}) |`;
      }),
    );
  }

  if (evaluation.skipped.length > 0) {
    lines.push(
      "",
      "#### Skipped flags",
      "",
      "| Flag | Reason | Dashboard |",
      "|---|---|---|",
      ...evaluation.skipped.map(
        (s) => `| \`${s.name}\` | ${s.reason} | [View flag](${s.dashboardUrl}) |`,
      ),
    );
  }

  if (evaluation.archiveCandidates.length > 0) {
    lines.push(
      "",
      "#### Archive candidates (archived in Flagsmith)",
      "",
      "| Flag | Code references | Dashboard |",
      "|---|---:|---|",
      ...evaluation.archiveCandidates.map(
        (a) => `| \`${a.name}\` | ${a.references} | [View flag](${a.dashboardUrl}) |`,
      ),
    );
  }

  lines.push("", `<sub>Project: **${evaluation.projectName}** · ${evaluation.filesScanned} files scanned.</sub>`);
  return lines.join("\n");
}

export interface RunCleanupOptions {
  client: FlagsmithClient;
  projectId?: number;
  cwd: string;
  excludeGlobs: readonly string[];
  apiUrl: string;
  dashboardUrl?: string;
  dryRun: boolean;
  verifyCommand?: string;
}

export function defaultVerifyCommand(cwd: string): string {
  if (existsSync(path.join(cwd, "tsconfig.json"))) return "npx tsc --noEmit";
  if (existsSync(path.join(cwd, "package.json"))) return "npm run typecheck";
  return "npx tsc --noEmit";
}

async function runVerify(command: string, cwd: string): Promise<{ ok: boolean; error?: string }> {
  try {
    await execAsync(command, { cwd, maxBuffer: 10 * 1024 * 1024 });
    return { ok: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message.split("\n")[0] : String(err);
    return { ok: false, error: msg };
  }
}

export async function runCleanup(options: RunCleanupOptions): Promise<CleanupEvaluation> {
  const projects = await options.client.listProjects();
  const project = options.projectId ? projects.find((p) => p.id === options.projectId) : projects[0];
  if (!project) {
    throw new Error(options.projectId ? `Project ${options.projectId} not found.` : "No projects in Flagsmith.");
  }

  const [environments, tags] = await Promise.all([
    options.client.listEnvironments(project.id),
    options.client.listTags(project.id).catch(() => [] as Tag[]),
  ]);

  const envFeatures = await Promise.all(
    environments.map(async (env) => [env.id, await options.client.listFeatures(project.id, env.id)] as const),
  );
  const featuresByEnvironment = new Map<number, readonly Feature[]>(envFeatures);

  const { root, files } = await readTrackedFiles(options.cwd, options.excludeGlobs);

  // Only query dependency endpoints for flags that are enabled in every environment and unarchived,
  // keeping read-only API calls minimal.
  const allNames = new Set<string>();
  const featureIdByName = new Map<string, number>();
  for (const features of featuresByEnvironment.values()) {
    for (const f of features) {
      allNames.add(f.name);
      if (!featureIdByName.has(f.name)) featureIdByName.set(f.name, f.id);
    }
  }

  const dependenciesByFlag = new Map<string, boolean>();
  for (const name of allNames) {
    if (!isFullyRolledOut(name, environments, featuresByEnvironment)) continue;
    const fid = featureIdByName.get(name);
    if (!fid) continue;
    let hasDep = false;
    for (const env of environments) {
      const [deps, dependents] = await Promise.all([
        options.client.listFeatureDependencies(env.api_key, fid),
        options.client.listFeatureDependents(env.api_key, fid),
      ]);
      if (deps.length > 0 || dependents.length > 0) {
        hasDep = true;
        break;
      }
    }
    dependenciesByFlag.set(name, hasDep);
  }

  const evaluated = evaluateCleanup({
    projectId: project.id,
    projectName: project.name,
    environments,
    featuresByEnvironment,
    tags,
    dependenciesByFlag,
    files,
    dashboardBase: dashboardBaseUrl(options.apiUrl, options.dashboardUrl ?? ""),
  });

  if (options.dryRun) {
    return { ...evaluated, dryRun: true, removed: [] };
  }

  const verifyCmd = options.verifyCommand?.trim() || defaultVerifyCommand(root);
  const removed: CleanupRemovedFlag[] = [];
  const skipped = [...evaluated.skipped];
  // Track latest file contents on disk so sequential flag removals build cleanly on each other.
  const currentDiskContent = new Map<string, string>(files.map((f) => [f.path, f.text]));

  for (const candidate of evaluated.removable) {
    const literalValue = sharedValue(candidate.name, environments, featuresByEnvironment);
    const touched: Array<{ path: string; prev: string; next: string; linesRemoved: number }> = [];
    let failedReason: string | undefined;

    for (const edit of candidate.edits) {
      const latest = currentDiskContent.get(edit.path) ?? edit.before;
      const res = removeFlag(edit.path, latest, candidate.name, literalValue);
      if (res.manual.length > 0) {
        failedReason = `${edit.path}:${res.manual[0]!.line + 1}: ${res.manual[0]!.reason}`;
        break;
      }
      if (res.rewrites > 0 && res.text !== latest) {
        touched.push({
          path: edit.path,
          prev: latest,
          next: res.text,
          linesRemoved: countLinesRemoved(latest, res.text),
        });
      }
    }

    if (failedReason || touched.length === 0) {
      skipped.push({
        name: candidate.name,
        reason: failedReason ?? "no rewrites after prior flag removals",
        dashboardUrl: candidate.dashboardUrl,
      });
      continue;
    }

    for (const t of touched) {
      await writeFile(path.join(root, t.path), t.next, "utf8");
    }

    const verified = await runVerify(verifyCmd, root);
    if (!verified.ok) {
      for (const t of touched) {
        await writeFile(path.join(root, t.path), t.prev, "utf8");
      }
      skipped.push({
        name: candidate.name,
        reason: `verification failed (${verifyCmd}): ${verified.error ?? "non-zero exit"}`,
        dashboardUrl: candidate.dashboardUrl,
      });
      continue;
    }

    for (const t of touched) {
      currentDiskContent.set(t.path, t.next);
    }
    removed.push({
      name: candidate.name,
      statesPerEnv: candidate.statesPerEnv,
      filesChanged: touched.map((t) => t.path),
      linesRemoved: touched.reduce((s, t) => s + t.linesRemoved, 0),
      dashboardUrl: candidate.dashboardUrl,
    });
  }

  return {
    ...evaluated,
    dryRun: false,
    removed,
    skipped,
  };
}
