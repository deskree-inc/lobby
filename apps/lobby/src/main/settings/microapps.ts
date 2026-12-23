// The settings view's calls for microapps, importing, drafts and the lobby command (stage 3 Task 63). Each is
// registered for the settings caller alone, with the view's own check. Every argument's type is checked before a
// service or the folder dialog is asked, and a service that throws reaches the page as Lobby's words, never with a
// Node error, its code or a path. The folder dialog is opened by the main process, through chooseFolder.
import { isAbsolute } from "node:path";
import {
  SETTINGS_APPROVE_IMPORT, SETTINGS_CHECK_FOR_UPDATE, SETTINGS_CHOOSE_ARTIFACT, SETTINGS_CHOOSE_FOLDER_FOR, SETTINGS_CHOOSE_FOLDER_TO_IMPORT,
  SETTINGS_DISCARD_IMPORT, SETTINGS_FORGET_ALWAYS_RUN, SETTINGS_IMPORT_ARTIFACT_LINK, SETTINGS_STOP_ARTIFACT_LINK, SETTINGS_IMPORT_DROPPED_ARTIFACT, SETTINGS_IMPORT_DROPPED_FOLDER, SETTINGS_IMPORT_GIT,
  SETTINGS_INSTALL_LAUNCHER, SETTINGS_LAUNCHER_STATUS, SETTINGS_MICROAPPS, SETTINGS_REMOVE_LAUNCHER,
  SETTINGS_REMOVE_MICROAPP, SETTINGS_SET_CAP, SETTINGS_SET_PERMISSION, SETTINGS_STAGE_DRAFT, SETTINGS_START_DRAFT, SETTINGS_UPDATE_ALL, SETTINGS_UPDATE_ALL_STATE, SETTINGS_USAGE,
} from "../../shared/ipc";
import { handleFor, type CallerCheck } from "../host/callers";
import type { Launcher } from "../launcher";
import type { Drafts } from "../microapps/drafts";
import type { PermissionKey } from "../microapps/manifest";
import type { MicroappSettings } from "../microapps/settings";

// Fixed words: none names an argument, a path or an error.
const NOT_VALID = "That call was not given what it needs.";
const FAILED = "Lobby could not do that. Try again.";

const isString = (value: unknown): value is string => typeof value === "string";
const isStrings = (value: unknown): value is string[] => Array.isArray(value) && value.every(isString);

function valid(ok: boolean): void {
  if (!ok) throw new Error(NOT_VALID);
}

// A service or the dialog, asked: anything it throws becomes Lobby's words.
async function ask<T>(fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch {
    throw new Error(FAILED);
  }
}

// A refusal of a call whose page gets nothing back rejects with the service's own fixed words.
function done(answer: { ok: true } | { ok: false; reason: string }): void {
  if (!answer.ok) throw new Error(answer.reason);
}

export function registerMicroappChannels(deps: {
  check: CallerCheck; microapps: MicroappSettings; drafts: Pick<Drafts, "start" | "stage">; launcher: Launcher;
  chooseFolder: () => Promise<string | null>;
  chooseArtifact: () => Promise<string | null>;                       // the system's dialog, for one .html file
  stopArtifactLink: () => void;                                       // ends the wait for Claude Code to save a page
  usage: () => unknown;
  // Brings the task view up over settings, where the drafting task's writes are asked.
  openTasks: () => void;
}): string[] {
  const { check, microapps, drafts, launcher, chooseFolder, chooseArtifact, stopArtifactLink, usage, openTasks } = deps;
  const channels: string[] = [];
  const handle = (channel: string, fn: (...args: unknown[]) => unknown) => {
    handleFor("settings", channel, check, (_caller, ...args) => fn(...args));
    channels.push(channel);
  };

  handle(SETTINGS_MICROAPPS, () => ask(() => microapps.list()));
  // What each running microapp is using, read only when a microapp's page asks. Nothing here acts on a number.
  handle(SETTINGS_USAGE, () => ask(usage));
  handle(SETTINGS_SET_PERMISSION, async (id, key, on) => {
    valid(isString(id) && isString(key) && typeof on === "boolean");
    done(await ask(() => microapps.setPermission(id as string, key as PermissionKey, on as boolean)));
  });
  handle(SETTINGS_SET_CAP, async (id, cap) => {
    valid(isString(id) && (typeof cap === "number" || cap === null));
    done(await ask(() => microapps.setCap(id as string, cap as number | null)));
  });
  handle(SETTINGS_CHOOSE_FOLDER_FOR, async (id, index) => {
    valid(isString(id) && Number.isInteger(index) && (index as number) >= 0);
    const path = await ask(() => chooseFolder());
    // Cancelled: nothing changes.
    if (path === null) return;
    done(await ask(() => microapps.chooseFolder(id as string, index as number, path)));
  });
  handle(SETTINGS_FORGET_ALWAYS_RUN, async (id, argv) => {
    valid(isString(id) && isStrings(argv));
    await ask(() => microapps.forgetAlwaysRun(id as string, argv as string[]));
  });
  handle(SETTINGS_CHOOSE_FOLDER_TO_IMPORT, async () => {
    const path = await ask(() => chooseFolder());
    return path === null ? null : ask(() => microapps.stageFolder(path));
  });
  handle(SETTINGS_IMPORT_DROPPED_FOLDER, (path) => {
    valid(isString(path) && path !== "" && isAbsolute(path));
    return ask(() => microapps.stageFolder(path as string));
  });
  // A Claude artifact's .html file (ADR 0087): chosen in the system's dialog, or dropped.
  handle(SETTINGS_CHOOSE_ARTIFACT, async () => {
    const path = await ask(() => chooseArtifact());
    return path === null ? null : ask(() => microapps.stageArtifact({ path }));
  });
  handle(SETTINGS_IMPORT_DROPPED_ARTIFACT, (path) => {
    valid(isString(path) && path !== "" && isAbsolute(path));
    return ask(() => microapps.stageArtifact({ path: path as string }));
  });
  // Its claude.ai link, pasted: a public one is downloaded. With claude, the person's own Claude Code saves
  // the page of one that is not, until the person stops waiting.
  handle(SETTINGS_STOP_ARTIFACT_LINK, () => ask(stopArtifactLink));
  handle(SETTINGS_IMPORT_ARTIFACT_LINK, (url, claude) => {
    valid(isString(url) && typeof claude === "boolean");
    return ask(() => microapps.stageArtifact({ url: url as string, claude: claude as boolean }));
  });
  handle(SETTINGS_IMPORT_GIT, (url, subfolder) => {
    valid(isString(url) && (subfolder === undefined || isString(subfolder)));
    return ask(() => microapps.stageGit(url as string, subfolder as string | undefined));
  });
  handle(SETTINGS_APPROVE_IMPORT, (token, on) => {
    valid(isString(token) && isStrings(on));
    return ask(() => microapps.approve(token as string, on as PermissionKey[]));
  });
  handle(SETTINGS_DISCARD_IMPORT, async (token) => {
    valid(isString(token));
    await ask(() => microapps.discard(token as string));
  });
  handle(SETTINGS_CHECK_FOR_UPDATE, (id) => {
    valid(isString(id));
    return ask(() => microapps.checkForUpdate(id as string));
  });
  // Update all takes no argument: main picks the apps, from the updates Community lists (ADR 0078).
  handle(SETTINGS_UPDATE_ALL, () => ask(() => microapps.updateAll()));
  handle(SETTINGS_UPDATE_ALL_STATE, () => ask(() => microapps.updateAllState()));
  handle(SETTINGS_REMOVE_MICROAPP, (id) => {
    valid(isString(id));
    return ask(() => microapps.remove(id as string));
  });
  // The page gets the draft's name, never its session. A started draft opens the task view; a refusal opens nothing.
  handle(SETTINGS_START_DRAFT, async (description) => {
    valid(isString(description));
    const answer = await ask(() => drafts.start(description as string));
    if (!answer.ok) return { ok: false, reason: answer.reason };
    openTasks();
    return { ok: true, draft: answer.draft };
  });
  handle(SETTINGS_STAGE_DRAFT, (draft) => {
    valid(isString(draft));
    return ask(() => drafts.stage(draft as string));
  });
  handle(SETTINGS_LAUNCHER_STATUS, () => ask(() => launcher.status()));
  handle(SETTINGS_INSTALL_LAUNCHER, () => ask(() => launcher.install()));
  handle(SETTINGS_REMOVE_LAUNCHER, () => ask(() => launcher.remove()));

  return channels;
}
