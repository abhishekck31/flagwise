// Flagwise entry point. VS Code calls `activate` once, shortly after startup.

import * as vscode from "vscode";
import { FlagCodeLensProvider, type ToggleTarget } from "./flagCodeLens.ts";
import { FlagHoverProvider } from "./flagHover.ts";
import { UnknownFlagDiagnostics, UnknownFlagQuickFixes } from "./unknownFlags.ts";
import { DEFAULT_EXCLUDE_GLOBS } from "./codeReferences.ts";
import { formatSummary, scanAndPush } from "./pushReferences.ts";
import { FlagHealthProvider, type HealthNode } from "./flagHealthView.ts";
import { openDashboard, openDemoFile, startLocalFlagsmith, type StackDeps } from "./localStackCommand.ts";
import { REMOVE_FLAG_KIND, REMOVE_FLAG_LANGUAGES, RemoveFlagActionProvider, removeFlagCommand } from "./removeFlagAction.ts";

/** "Flagwise" panel in the Output view: holds the full push report. */
const output = vscode.window.createOutputChannel("Flagwise");
import { FlagStore } from "./flagStore.ts";
import { FlagsmithClient, normaliseApiUrl, type Environment, type Feature } from "./flagsmithClient.ts";
import { FlagTreeProvider, type FlagTreeNode } from "./flagTree.ts";
import { editFlagValue, parseFlagValueInput, toggleFlag } from "./toggle.ts";

/** Name under which the Organisation API key lives in VS Code's SecretStorage (OS keychain). */
const API_KEY_SECRET = "flaglens.organisationApiKey";

/** Everything that shows Flagsmith data and must be refreshed together. */
interface Views {
  tree: FlagTreeProvider;
  treeView: vscode.TreeView<FlagTreeNode>;
  store: FlagStore;
}

function getConfiguredApiUrl(): string {
  return vscode.workspace.getConfiguration("flaglens").get<string>("apiUrl", "http://localhost:8000/api/v1/");
}

/** Returns a client built from the saved URL and key, or undefined if not connected yet. */
async function getClient(context: vscode.ExtensionContext): Promise<FlagsmithClient | undefined> {
  const apiKey = await context.secrets.get(API_KEY_SECRET);
  return apiKey ? new FlagsmithClient(getConfiguredApiUrl(), apiKey) : undefined;
}

/**
 * Re-reads everything from Flagsmith: the `flaglens.connected` context key (which picks
 * between the welcome screen and the tree), the organisation name in the panel header,
 * the tree, and the CodeLens snapshot.
 */
async function reloadAll(context: vscode.ExtensionContext, views: Views): Promise<void> {
  const client = await getClient(context);
  await vscode.commands.executeCommand("setContext", "flaglens.connected", client !== undefined);

  views.tree.refresh();
  const storeLoaded = views.store.reload();

  try {
    const organisations = client ? await client.listOrganisations() : [];
    views.treeView.description = organisations.map((o) => o.name).join(", ") || undefined;
  } catch {
    views.treeView.description = undefined; // the tree itself shows the connection error
  }
  await storeLoaded;
}

/**
 * "Flagwise: Connect to Flagsmith": asks for the API URL and Organisation API key,
 * proves they work by listing organisations and projects, and only then saves them.
 */
async function connect(context: vscode.ExtensionContext, views: Views): Promise<void> {
  const apiUrl = await vscode.window.showInputBox({
    title: "Flagwise: Flagsmith API URL",
    prompt: "Your self-hosted Flagsmith API, e.g. http://localhost:8000/api/v1/",
    value: getConfiguredApiUrl(),
    ignoreFocusOut: true,
  });
  if (apiUrl === undefined) return; // user pressed Escape

  const apiKey = await vscode.window.showInputBox({
    title: "Flagwise: Organisation API key",
    prompt: "Dashboard → Organisation Settings → API Keys. Stored in your OS keychain, never in settings.",
    password: true,
    ignoreFocusOut: true,
    validateInput: (value) => (value.trim() ? undefined : "The key can't be empty"),
  });
  if (apiKey === undefined) return;

  const client = new FlagsmithClient(apiUrl, apiKey.trim());

  try {
    const { organisations, projects } = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: "Flagwise: connecting to Flagsmith..." },
      async () => ({
        organisations: await client.listOrganisations(),
        projects: await client.listProjects(),
      }),
    );

    // Save only after the key has been proven to work.
    await context.secrets.store(API_KEY_SECRET, apiKey.trim());
    await vscode.workspace
      .getConfiguration("flaglens")
      .update("apiUrl", normaliseApiUrl(apiUrl) + "/", vscode.ConfigurationTarget.Global);
    await reloadAll(context, views);

    const orgNames = organisations.map((o) => o.name).join(", ") || "none";
    vscode.window.showInformationMessage(
      `Flagwise connected to ${normaliseApiUrl(apiUrl)}. Organisation: ${orgNames}. Projects: ${projects.length}.`,
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    vscode.window.showErrorMessage(`Flagwise could not connect. ${message}`);
  }
}

async function disconnect(context: vscode.ExtensionContext, views: Views): Promise<void> {
  await context.secrets.delete(API_KEY_SECRET);
  await reloadAll(context, views);
  vscode.window.showInformationMessage("Flagwise: API key removed from this machine.");
}

/** Shows a blocking (modal) warning; true only if the user clicked the confirm button. */
async function confirmModal(question: string, detail: string, confirmLabel: string): Promise<boolean> {
  const choice = await vscode.window.showWarningMessage(question, { modal: true, detail }, confirmLabel);
  return choice === confirmLabel;
}

/**
 * "Toggle flag": called from the tree (with the clicked row) or from a CodeLens
 * (with a {environmentId, featureName} target looked up in the store).
 */
async function runToggle(context: vscode.ExtensionContext, views: Views, arg: FlagTreeNode | ToggleTarget) {
  const client = await getClient(context);
  if (!client) {
    vscode.window.showErrorMessage("Flagwise: connect to Flagsmith first.");
    return;
  }

  let target: { environment: Environment; feature: Feature } | undefined;
  if ("kind" in arg) {
    if (arg.kind === "flag") target = { environment: arg.environment, feature: arg.feature };
  } else {
    target = views.store.find(arg.environmentId, arg.featureName);
  }
  if (!target) {
    vscode.window.showErrorMessage("Flagwise: that flag is no longer loaded. Refresh and try again.");
    return;
  }

  const { environment, feature } = target;
  try {
    const outcome = await toggleFlag(client, environment, feature, confirmModal);
    if (outcome.kind === "refused") {
      vscode.window.showErrorMessage(`Flagwise: ${outcome.reason}`);
    } else if (outcome.kind === "toggled") {
      vscode.window.showInformationMessage(
        `Flagwise: "${feature.name}" is now ${outcome.enabled ? "ON" : "OFF"} in ${environment.name}.`,
      );
    }
    // "cancelled": the user said no in the dialog, so say nothing.
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    vscode.window.showErrorMessage(`Flagwise could not toggle "${feature.name}". ${message}`);
  }
  // Refresh even after an error: the flag may have been changed elsewhere.
  await reloadAll(context, views);
}

/** "Edit flag value": lets developers update remote-config values from the sidebar. */
async function runEditValue(context: vscode.ExtensionContext, views: Views, arg: FlagTreeNode | ToggleTarget) {
  const client = await getClient(context);
  if (!client) {
    vscode.window.showErrorMessage("Flagwise: connect to Flagsmith first.");
    return;
  }

  let target: { environment: Environment; feature: Feature } | undefined;
  if ("kind" in arg) {
    if (arg.kind === "flag") target = { environment: arg.environment, feature: arg.feature };
  } else {
    target = views.store.find(arg.environmentId, arg.featureName);
  }
  if (!target) {
    vscode.window.showErrorMessage("Flagwise: that flag is no longer loaded. Refresh and try again.");
    return;
  }

  const { environment, feature } = target;
  try {
    const outcome = await editFlagValue(
      client,
      environment,
      feature,
      async (currentValue) => {
        const raw = await vscode.window.showInputBox({
          title: `Edit "${feature.name}" in ${environment.name}`,
          prompt: "Enter new value (leave blank for null if unset).",
          value: currentValue === null ? "" : String(currentValue),
          ignoreFocusOut: true,
          validateInput: (val) => {
            const parsed = parseFlagValueInput(val, currentValue);
            return parsed.ok ? undefined : parsed.error;
          },
        });
        if (raw === undefined) return undefined;
        const parsed = parseFlagValueInput(raw, currentValue);
        return parsed.ok ? parsed.value : undefined;
      },
      confirmModal,
    );

    if (outcome.kind === "refused") {
      vscode.window.showErrorMessage(`Flagwise: ${outcome.reason}`);
    } else if (outcome.kind === "updated") {
      vscode.window.showInformationMessage(
        `Flagwise: "${feature.name}" value in ${environment.name} is now ${JSON.stringify(outcome.value)}.`,
      );
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    vscode.window.showErrorMessage(`Flagwise could not update value for "${feature.name}". ${message}`);
  }
  await reloadAll(context, views);
}

/** "Archive unused flag": archives an unreferenced flag directly from Flag Health. */
async function archiveUnusedFlag(context: vscode.ExtensionContext, views: Views, node: HealthNode): Promise<void> {
  if (node.kind !== "unused") return;
  const client = await getClient(context);
  const snapshot = views.store.current;
  if (!client || !snapshot) {
    vscode.window.showErrorMessage("Flagwise: connect to Flagsmith first.");
    return;
  }

  let featureId: number | undefined;
  for (const features of snapshot.featuresByEnvironment.values()) {
    const match = features.find((f) => f.name === node.name);
    if (match) {
      featureId = match.id;
      break;
    }
  }
  if (featureId === undefined) {
    vscode.window.showErrorMessage(`Flagwise: "${node.name}" is no longer loaded. Refresh and try again.`);
    return;
  }

  const confirmed = await confirmModal(
    `Archive "${node.name}" in Flagsmith?`,
    `No tracked file in this folder references "${node.name}". Archiving marks it archived across all environments.`,
    "Archive flag",
  );
  if (!confirmed) return;

  try {
    await client.archiveFeature(snapshot.project.id, featureId);
    vscode.window.showInformationMessage(`Flagwise: archived "${node.name}" in ${snapshot.project.name}.`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    vscode.window.showErrorMessage(`Flagwise could not archive "${node.name}". ${message}`);
  }
  await reloadAll(context, views);
}

/** Quick fix "Create flag 'x' in Flagsmith": creates it (off everywhere) in the CodeLens project. */
async function createFlag(context: vscode.ExtensionContext, views: Views, name: string): Promise<void> {
  const client = await getClient(context);
  const project = views.store.current?.project;
  if (!client || !project) {
    vscode.window.showErrorMessage("Flagwise: connect to Flagsmith first.");
    return;
  }
  try {
    await client.createFeature(project.id, name);
    vscode.window.showInformationMessage(`Flagwise: created "${name}" in ${project.name}, off in every environment.`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    vscode.window.showErrorMessage(`Flagwise could not create "${name}". ${message}`);
  }
  await reloadAll(context, views); // clears the warning once the flag exists
}

/** "Flagwise: Push code references": scan the repo and upload to Flagsmith. */
async function pushReferences(context: vscode.ExtensionContext, views: Views): Promise<void> {
  const client = await getClient(context);
  const snapshot = views.store.current;
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!client || !snapshot) {
    vscode.window.showErrorMessage("Flagwise: connect to Flagsmith first.");
    return;
  }
  if (!folder) {
    vscode.window.showErrorMessage("Flagwise: open a folder inside a git repository first.");
    return;
  }

  try {
    const outcome = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: "Flagwise: scanning and pushing code references..." },
      () =>
        scanAndPush({
          client,
          projectId: snapshot.project.id,
          flagNames: views.store.flagNames(),
          cwd: folder.uri.fsPath,
          excludeGlobs: vscode.workspace
            .getConfiguration("flaglens")
            .get<string[]>("exclude", DEFAULT_EXCLUDE_GLOBS),
          confirmRisk: (warning) => confirmModal("Push code references anyway?", warning, "Push anyway"),
        }),
    );

    if (outcome.kind === "refused") {
      vscode.window.showErrorMessage(`Flagwise: ${outcome.reason}`);
      return;
    }
    if (outcome.kind === "cancelled") return;

    output.clear();
    output.appendLine(formatSummary(outcome, snapshot.project.name));
    const { summary } = outcome;
    const zero = summary.unreferenced.length ? ` Flags with 0 refs: ${summary.unreferenced.join(", ")}.` : "";
    const choice = await vscode.window.showInformationMessage(
      `Flagwise: pushed ${summary.totalReferences} references across ${summary.byFlag.size} flags.${zero}`,
      "Show details",
    );
    if (choice) output.show();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    vscode.window.showErrorMessage(`Flagwise could not push code references. ${message}`);
  } finally {
    // New counts for the tree, hover cards and CodeLens.
    await reloadAll(context, views);
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const tree = new FlagTreeProvider(() => getClient(context));
  const treeView = vscode.window.createTreeView("flaglens.flags", { treeDataProvider: tree });
  const store = new FlagStore(() => getClient(context));
  const views: Views = { tree, treeView, store };
  // Flag Health rescans on every store reload, so toggle/push/refresh/create all update it.
  const health = new FlagHealthProvider(store);
  const stackDeps: StackDeps = { getApiUrl: getConfiguredApiUrl, getApiKey: async () => context.secrets.get(API_KEY_SECRET) };

  context.subscriptions.push(
    treeView,
    health,
    vscode.window.createTreeView("flaglens.health", { treeDataProvider: health }),
    vscode.commands.registerCommand("flaglens.scanHealth", () => health.scan()),
    vscode.commands.registerCommand("flaglens.startLocalFlagsmith", () => startLocalFlagsmith(stackDeps)),
    vscode.commands.registerCommand("flaglens.openDashboard", () => openDashboard(stackDeps)),
    vscode.commands.registerCommand("flaglens.openDemoFile", () => openDemoFile()),
    vscode.languages.registerCodeActionsProvider(REMOVE_FLAG_LANGUAGES, new RemoveFlagActionProvider(store), {
      providedCodeActionKinds: [REMOVE_FLAG_KIND],
    }),
    vscode.commands.registerCommand("flaglens.removeFlag", (arg: string | HealthNode) => {
      const name = typeof arg === "string" ? arg : arg.kind === "rolledOut" ? arg.name : undefined;
      if (name) return removeFlagCommand(name, store, () => getClient(context), output);
      return undefined;
    }),
    vscode.commands.registerCommand("flaglens.archiveUnusedFlag", (node: HealthNode) =>
      archiveUnusedFlag(context, views, node),
    ),
    vscode.languages.registerCodeLensProvider({ scheme: "file" }, new FlagCodeLensProvider(store)),
    vscode.languages.registerHoverProvider({ scheme: "file" }, new FlagHoverProvider(store)),
    new UnknownFlagDiagnostics(store),
    vscode.languages.registerCodeActionsProvider(
      { scheme: "file" },
      new UnknownFlagQuickFixes(store),
      UnknownFlagQuickFixes.metadata,
    ),
    vscode.commands.registerCommand("flaglens.createFlag", (name: string) => createFlag(context, views, name)),
    vscode.commands.registerCommand("flaglens.pushCodeReferences", () => pushReferences(context, views)),
    output,
    vscode.commands.registerCommand("flaglens.connect", () => connect(context, views)),
    vscode.commands.registerCommand("flaglens.disconnect", () => disconnect(context, views)),
    vscode.commands.registerCommand("flaglens.refresh", () => reloadAll(context, views)),
    vscode.commands.registerCommand("flaglens.toggleFlag", (arg: FlagTreeNode | ToggleTarget) =>
      runToggle(context, views, arg),
    ),
    vscode.commands.registerCommand("flaglens.editValue", (arg: FlagTreeNode | ToggleTarget) =>
      runEditValue(context, views, arg),
    ),
    // If the URL or project setting is edited by hand, reload from the new source.
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("flaglens")) void reloadAll(context, views);
    }),
  );

  void reloadAll(context, views);
}

export function deactivate(): void {
  // Nothing to clean up: everything registered above is disposed via context.subscriptions.
}
