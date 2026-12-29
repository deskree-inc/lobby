import { execFile, spawn } from "node:child_process";
import { randomBytes, X509Certificate } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { access, appendFile, chmod, mkdir, readFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { app, autoUpdater, BrowserWindow, clipboard, dialog, Menu, nativeImage, nativeTheme, net, Notification, protocol, session, shell, Tray, webContents, webFrameMain, type WebFrameMain } from "electron";
import { BOARD_CHANGED, BOARD_DOCS, BOARD_DOCS_COPY, BOARD_DOCS_TAB, BOARD_OPEN_DOCS, BOARD_COMMUNITY, BOARD_COMMUNITY_ADD, BOARD_COMMUNITY_HERE, BOARD_COMMUNITY_REQUEST, BOARD_COMMUNITY_TAB, BOARD_GO_HOME, BOARD_MAKING, BOARD_MAKING_ADD, BOARD_MAKING_AGENT, BOARD_MAKING_CHANGE, BOARD_MAKING_CHANGED, BOARD_MAKING_DELETE, BOARD_MAKING_FIX, BOARD_MAKING_RETRY, BOARD_MAKING_START, BOARD_MAKING_STOP, BOARD_MAKING_TRY, BOARD_OPEN_COMMUNITY, BOARD_MICROAPPS, BOARD_OPEN_SETTINGS, BOARD_RUN, BOARD_SURFACE, BOARD_SURFACE_MENU, BOARD_SHOW_HOME, BOARD_PREPARE_SETTINGS, BOARD_MOVE_TAB, BOARD_OPEN_BEHIND, BOARD_SPLIT_HOVER, BOARD_SPLIT_DROP, BOARD_SPLIT_RATIO, BOARD_SEPARATE, BOARD_HOME_MENU, BOARD_EDITING, BOARD_EDIT_LAYOUT, BOARD_CHROME, BOARD_FULL_SCREEN, BOARD_OPEN_UPDATE, BOARD_UPDATES, BOARD_UPDATES_CHANGED, BOARD_PANEL_WIDTH, BOARD_PANEL_WIDTH_CHANGED, LOBBY_EVENT, LOBBY_HOME_SHOWN, LOBBY_WAKE, LOBBY_TOOL_RUN } from "../shared/ipc";
import { loadHeld, loadLayout } from "./board/layout";
import { runCheckMode } from "./check-mode";
import { createCommands, type Commands, type Surfaces } from "./commands";
import { claudeCodeConnector } from "./connectors/claude-code";
import { claudeProgram, resolveProgram } from "./connectors/resolve-program";
import { createAgentConnector, type AgentConnector } from "./connector/agent";
import { BRIDGE_FILE, BRIDGE_PROGRAM_FILE } from "./connector/bridge";
import { claudeCodeAgentInstaller, codexAgentInstaller } from "./connector/installer";
import { mcpFileInstaller } from "./connector/mcp-file";
import { opencodeToolsInstaller } from "./connector/opencode-tools";
import { findGit } from "./microapps/find-git";
import { communityArchive, isCommunityRepo } from "./microapps/community-archive";
import { createGeneral } from "./general";
import { callsPerson } from "./glance/state";
import { createPanelWidth } from "./panel-width";
import { loginItemArgs, shortcutArgs, squirrelStep, updateExeOf } from "./squirrel";
import { createBackgroundPages } from "./host/background";
import { createEventBus } from "./host/events";
import { createNotifier, createWaker } from "./host/notify";
import { createVoice, VOICE_MODEL } from "./host/speak";
import { createSpeech, SPEECH_MODEL } from "./host/speech";
import { downloadChecked, startSpeechProcess } from "./host/speech-node";
import { createComponents, type ComponentId } from "./components/components";
import { copyProgram, mark as markFile, removeAll, sha256 as sha256Of, sizeOf, unpack } from "./components/components-node";
import { createPreviews } from "./host/preview";
import { callerCheck, handleFor } from "./host/callers";
import { createFrameIdentity, guardNavigation, type FrameIdentity } from "./host/frames";
import { createHostPages, handleHostCalls } from "./host/host-page";
import { isJson, startLibrary } from "./host/library";
import { installMediaHandlers } from "./host/media";
import { networkGuard } from "./host/network-guard";
import { renewOnDomains } from "./host/domains";
import { renewOnPeers } from "./host/peers";
import { clearPageStorage, handler, registerScheme, SCHEME } from "./host/scheme";
import { showFolder } from "./host/show-folder";
import { chooseFolder } from "./host/choose-folder";
import { openLink } from "./host/open-link";
import { AGENT_PAGES } from "../shared/task-failure";
import { createSurfaces, type SurfaceHost } from "./host/surfaces";
import { createAskWindow, type AskWindow, type PermissionAnswer } from "./host/ask-window";
import { directWords, wordsFor } from "./microapps/words";
import { isLocalPort, type Microapp, type PermissionName } from "./microapps/manifest";
import { askDetails, createDirectCommands, shown, testCommandAnswer, type CommandAnswer } from "./host/run-command";
import { frameToolRunner } from "./host/tool-runner";
import { createTransport } from "./host/transport";
import { processIds, usageByMicroapp } from "./host/usage";
import { forgetCommand, launcher } from "./launcher";
import { createMenuBar, type TraySeam } from "./menu-bar";
import { cancelOnFolderChange, cancelOnSwitchOff, createMicroappTasks } from "./microapps/agent";
import { loadAgentGate } from "./microapps/agent-gate";
import { createAppUpdates } from "./microapps/app-updates";
import { createCommunity } from "./microapps/catalog";
import { agentsHere, createHere, gitHere } from "./microapps/community-here";
import { TASK_HARNESSES } from "../shared/task-agents";
import { requestWithGuide } from "../shared/community-page";
import { docsMarkdown, type Docs } from "../shared/docs";
import { artifactFetch, artifactFolder, artifactSiteFolder, olderHandshake, PrivateArtifact, publicArtifact } from "./microapps/artifact";
import { savedByClaude } from "./microapps/artifact-save";
import { createDrafts } from "./microapps/drafts";
import { createMaker } from "./making/maker";
import { makingNews } from "./making/news";
import { createTrials } from "./making/trial";
import type { MakingNow } from "../shared/making";
import { loadFolderGrants, touchesOwn } from "./microapps/folders";
import { folderFiles } from "./microapps/folder-files";
import { fetchFromGit, systemGit, type GitHubLogin } from "./microapps/git";
import { loadGrants, type Grants } from "./microapps/grants";
import { createImporter, type Importer } from "./microapps/importer";
import { loadInstalled, reloadBoardOnChange } from "./microapps/installed";
import { siteOf, type MicroappRegistry } from "./microapps/registry";
import { createMicroappSettings, forgetOnRemove } from "./microapps/settings";
import { stateStore } from "./microapps/state";
import { createToolRegistry, type ToolRegistry, type ToolRunner } from "./microapps/tools";
import { recordOpen } from "./opens";
import { PermissionBroker } from "./permissions/broker";
import { startPermissionEndpoint } from "./permissions/mcp-endpoint";
import { createServers, serversAllowed, systemRun } from "./servers";
import { createApprovals, startDetails, testServerAnswer } from "./servers/approvals";
import { createProjects } from "./servers/projects";
import type { Launch } from "./servers/start";
import { startSessions } from "./sessions";
import { folderDigest } from "./sessions/digest";
import type { Invitation } from "./sessions/invitation";
import { joinFromPage } from "./sessions/join-box";
import { createLinks, linkIn, registerForLinks } from "./sessions/links";
import { LOBBY_MAX_MESSAGE_BYTES, MAX_TEXT_BYTES, openOnRelay } from "./sessions/relay-client";
import { createSessions } from "./sessions/service";
import { loadSessionSettings, MAIN_RELAY, testSessionSettings } from "./sessions/settings";
import { boundedSocket } from "./sessions/socket";
import { prepareJoin } from "./sessions/transfer";
import { createPrivacy } from "./settings/privacy";
import { appBundleOf, createUpdates, RELEASES_API_URL, RELEASES_URL, whyCannotUpdate } from "./updates";
import type { UpdateNotice } from "../shared/update-notice";
import { endSessionsOnRemove, registerBoardSessionChannels } from "./settings/sessions";
import { createSettingsView, type SettingsHost } from "./settings/view";
import { readShellEnv, withShellEnv } from "./shell-env";
import { createTaskService } from "./tasks/service";
import { taskChoices } from "./tasks/choices";
import { acpConnector } from "./connectors/acp";
import { acpChoices } from "./connectors/acp-choices";
import { antigravityAgent, codexAgent, codexProgram, cursorAgent, opencodeAgent } from "./connectors/acp-agents";
import { createTasksView, permissionFeed, type TasksHost } from "./tasks/view";
import { testHost } from "./test-host";
import { testInstall } from "./test-install";
import { testCommunityArchive, testNetwork } from "./test-network";
import { keepInBackground, quietCrashes, testQuiet } from "./test-quiet";
import { testSessions } from "./test-sessions";
import { testTools } from "./test-tools";
import { testTransport } from "./test-transport";
import { barFrom, loadWindowStyle, OVERLAY_BAR, overlayColors, titleBarFor, useToolbarWindowSafely, type BarChrome } from "./window-chrome";
import { createDeskHere } from "./desk/desk-node";
import { commandEnvNames } from "./platform";

const BOARD_URL = "lobby-app://board/";

// Each microapp's saved state is at most 5 MB (decision 27).
const STATE_MAX_BYTES = 5 * 1024 * 1024;

// A direct command's output is at most 1 MB and its run at most 10 minutes (decision 27).
const COMMAND_MAX_OUTPUT_BYTES = 1024 * 1024;
const COMMAND_MAX_TIMEOUT_MS = 10 * 60 * 1000;

// A microapp's agent starts are counted over an hour, and a cap the person sets is 1 to 100 (decision 2).
const AGENT_WINDOW_MS = 60 * 60 * 1000;
const AGENT_CAP_RANGE: [number, number] = [1, 100];
// At quit, how long the running tasks may take to end before Lobby quits without waiting for them.
const QUIT_WAIT_MS = 5_000;
// Where the Debian package puts Lobby, with a lobby command of its own in /usr/bin (scripts/package-other.mjs).
const DEB_PROGRAM = "/opt/Lobby/lobby";
// How long the login shell has to give its environment at start; most answer in well under a second.
const SHELL_ENV_TIMEOUT_MS = 4_000;

// A tool's result is at most 100 KB of text, and a tool call at most 30 s (decision 27).
const TOOL_RESULT_MAX_BYTES = 100 * 1024;
const TOOL_CALL_TIMEOUT_MS = 30_000;
// A tool whose manifest says it waits for the person may take up to an hour (ADR 0068).
const TOOL_WAIT_TIMEOUT_MS = 60 * 60_000;
// A closed microapp's page, loaded for a tool call, has 10 s to register a tool (decision 27).
const TOOL_REGISTER_TIMEOUT_MS = 10_000;
// How often Lobby looks for microapps that entered or left a shared session, to keep their page loaded (ADR 0068).
const SESSION_KEEP_POLL_MS = 2_000;
// A session's host.js has 10 s to load and run (stage 4 Task 89).
const HOST_LOAD_TIMEOUT_MS = 10_000;

// An imported folder is at most 2,000 files and 50 MB, and a git clone at most 120 s (decision 27).
const IMPORT_MAX_FILES = 2000;
const IMPORT_MAX_BYTES = 50 * 1024 * 1024;
const GIT_CLONE_TIMEOUT_MS = 120_000;

// A closed microapp's page and widget, loaded hidden by `lobby check --tools`, have 5 s to load and register their
// tools (decision 27), and are idle once 500 ms pass with no new name. Each keeps at most 100 names.
const CHECK_WAIT_MS = 5_000;
const CHECK_QUIET_MS = 500;
const CHECK_MAX_NAMES = 100;

// The end-to-end tests' quiet mode, in check mode too, never a packaged app's: no window of Lobby's takes focus. It is
// decided and applied first, at module load: before the early exits below (check mode's refusal, a second start that
// hands its link to the first), so a start that exits at once is quiet too, and before `ready`, so the app is an
// accessory before it opens anything.
const quiet = testQuiet(app.isPackaged, process.env);
quietCrashes(quiet);
// (check mode too, a packaged one's included: `lobby check --tools` puts no icon in the Dock while it runs)
keepInBackground(quiet || process.argv.includes("--lobby-check"), app);

// `--lobby-check <folder>` is check mode (src/main/check-mode.ts), chosen before all but quiet mode: no window, no
// endpoint, no config read, and never LOBBY_USER_DATA or the default profile. Its caller makes Chromium's profile
// folder, passes it with --user-data-dir, which Electron applies itself, and removes it; check mode deletes nothing.
// Without one inside the system temp folder it refuses at once, before Chromium has written anything.
const checkAt = process.argv.indexOf("--lobby-check");
const checking = checkAt !== -1;
if (checking && !isTempProfile(app.commandLine.getSwitchValue("user-data-dir"))) {
  process.stderr.write("lobby: check mode needs a --user-data-dir inside the system temp folder.\n");
  app.exit(1);
}

// A folder that exists inside the system temp folder, and is the profile Electron took from --user-data-dir.
function isTempProfile(dir: string): boolean {
  if (dir === "" || !isAbsolute(dir)) return false;
  try {
    return realpathSync(dir).startsWith(realpathSync(tmpdir()) + sep) && realpathSync(app.getPath("userData")) === realpathSync(dir);
  } catch {
    return false;
  }
}

// Tests and measurements keep the profile in a temp folder of their own.
if (!checking && process.env.LOBBY_USER_DATA) {
  app.setPath("userData", process.env.LOBBY_USER_DATA);
}

// Lobby put in place by its Windows installer (ADR 0079): Squirrel starts Lobby.exe with a --squirrel- switch when it
// installs, updates or removes it. Lobby then does only its part of that step and exits, before the single-instance
// lock, so it never stands in for a running Lobby. Update.exe goes on making the shortcuts after Lobby has exited.
const squirrel = !checking && app.isPackaged && process.platform === "win32" ? squirrelStep(process.argv) : undefined;
if (squirrel !== undefined) {
  const updateExe = updateExeOf(process.execPath, existsSync);
  // lobby: links open this version from now on; on removal they stop. Electron removes the link only when it names the
  // running Lobby.exe, which an older version may have written, so it is written once more first.
  if (squirrel.kind !== "quit") app.setAsDefaultProtocolClient("lobby");
  if (squirrel.kind === "uninstall") {
    app.removeAsDefaultProtocolClient("lobby");
    if (updateExe !== undefined) app.setLoginItemSettings({ openAtLogin: false, path: updateExe, args: loginItemArgs() });
    try {
      // The lobby command goes with the Lobby it runs (ADR 0100).
      if (updateExe !== undefined) forgetCommand(homedir(), dirname(updateExe));
    } catch {
      // It stays, and says Lobby is gone.
    }
  }
  if (updateExe !== undefined && squirrel.kind !== "quit") {
    try {
      spawn(updateExe, shortcutArgs(squirrel.kind), { detached: true, stdio: "ignore", windowsHide: true }).unref();
    } catch {
      // Lobby still installs and starts; only its shortcuts are missing.
    }
  }
  app.exit(0);
}

// Invitation links (stage 4 Task 108). Lobby runs as one instance, so a lobby: link opened while it runs reaches the
// running one. The lock is keyed on the profile, so it is asked for once LOBBY_USER_DATA is applied, and a second start
// hands its command line to the first and exits before it does any work. Check mode never asks and never takes a link.
// A link that comes before start has made the window is held, the command line's first, and taken in arrival order
// once it exists. A link only fills in the join step, and its text is never written anywhere.
// (a second start still runs the rest of this file while it exits, so what starts a program checks `first`)
const first = checking || (squirrel === undefined && app.requestSingleInstanceLock());
if (!first) app.exit(0);
let showWindow: () => void = () => undefined;
// Whether Keep in the menu bar is on, set once start() has read the general settings (Task 112).
let inMenuBar: () => boolean = () => false;
const links = createLinks({
  openJoinStep: () => {
    showWindow();
    settings?.open("join");
  },
});
let heldLinks: string[] | undefined = [];
const takeLink = (url: string) => {
  if (heldLinks) heldLinks.push(url);
  else links.take(url);
};
if (!checking) {
  const fromCommandLine = linkIn(process.argv);
  if (fromCommandLine !== undefined) heldLinks.push(fromCommandLine);
  app.on("open-url", (event, url) => {
    event.preventDefault();
    takeLink(url);
  });
  app.on("second-instance", (_event, argv) => {
    showWindow();
    const url = linkIn(argv);
    if (url !== undefined) takeLink(url);
  });
}

// macOS learns the lobby: scheme from the bundle and Linux from the .desktop file the .deb installs; on Windows a
// packaged Lobby tells the registry itself, for the person only, pointing at the Lobby.exe that runs now.
if (!checking && first && app.isPackaged && process.platform === "win32") app.setAsDefaultProtocolClient("lobby");

// The scheme's privileges can only be set before the app is ready.
registerScheme();

// The end-to-end tests' outside network, never a packaged app's: made-up names mapped to a local server, set
// before the app is ready as a Chromium switch must be, and its one certificate trusted once it is.
const testNet = checking ? undefined : testNetwork(app.isPackaged, process.env);
if (testNet) app.commandLine.appendSwitch("host-resolver-rules", testNet.hostRules);

// The end-to-end tests' stand-in for the command dialog, never a packaged app's.
const testAnswer = checking ? undefined : testCommandAnswer(app.isPackaged, process.env);
// The end-to-end tests' stand-in for the server-start dialog, never a packaged app's.
const testServer = checking ? undefined : testServerAnswer(app.isPackaged, process.env);
// The end-to-end tests' stand-in for the first-open dialog, and their relay on loopback, never a packaged app's.
const testSession = checking ? undefined : testSessionSettings(app.isPackaged, process.env);
const allowLoopback = testSession?.allowLoopback === true;

// Claude Code's own settings file, read to report the hook state. Tests always name a temp one.
function claudeSettingsPath(): string {
  if (process.env.LOBBY_CLAUDE_SETTINGS) return process.env.LOBBY_CLAUDE_SETTINGS;
  if (process.env.CLAUDE_CONFIG_DIR) return join(process.env.CLAUDE_CONFIG_DIR, "settings.json");
  return join(homedir(), ".claude", "settings.json");
}

// The environment the connector's installer runs `claude mcp` with. When the tests name a temp Claude Code settings
// file, Claude Code's config folder is a temp folder beside it, so no test can reach the person's MCP servers.
function agentEnv(): NodeJS.ProcessEnv {
  if (process.env.LOBBY_CLAUDE_SETTINGS) {
    return { ...process.env, CLAUDE_CONFIG_DIR: join(dirname(process.env.LOBBY_CLAUDE_SETTINGS), "lobby-test-claude-mcp") };
  }
  return process.env;
}

// Codex's user hook file (ADR 0075). Tests name a temp one, or a temp Claude Code file, beside which a folder that does
// not exist stands in, so a test that knows nothing of Codex never reads the real one.
function codexHooksPath(): string {
  if (process.env.LOBBY_CODEX_HOOKS) return process.env.LOBBY_CODEX_HOOKS;
  if (process.env.LOBBY_CLAUDE_SETTINGS) return join(dirname(process.env.LOBBY_CLAUDE_SETTINGS), "lobby-test-codex", "hooks.json");
  return join(process.env.CODEX_HOME || join(homedir(), ".codex"), "hooks.json");
}

// Cursor's, now Grok Build's, user hook file (ADR 0075). Tests stand in for it as for Codex's.
function cursorHooksPath(): string {
  if (process.env.LOBBY_CURSOR_HOOKS) return process.env.LOBBY_CURSOR_HOOKS;
  if (process.env.LOBBY_CLAUDE_SETTINGS) return join(dirname(process.env.LOBBY_CLAUDE_SETTINGS), "lobby-test-cursor", "hooks.json");
  return join(homedir(), ".cursor", "hooks.json");
}

// OpenCode's settings folder, where Lobby's plugin goes under plugins/ (ADR 0076). Tests stand in for it as for Codex's.
function opencodeConfigDir(): string {
  if (process.env.LOBBY_OPENCODE_CONFIG) return process.env.LOBBY_OPENCODE_CONFIG;
  if (process.env.LOBBY_CLAUDE_SETTINGS) return join(dirname(process.env.LOBBY_CLAUDE_SETTINGS), "lobby-test-opencode");
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "opencode");
}

// The environment the connector's installer runs `codex mcp` with. When the tests name a temp hook file, Codex's folder
// is the temp one beside it. Otherwise Codex finds its own: a CODEX_HOME that names a folder not made yet is an error to
// Codex, so none is set.
function codexEnv(): NodeJS.ProcessEnv {
  if (process.env.LOBBY_CODEX_HOOKS || process.env.LOBBY_CLAUDE_SETTINGS) return { ...process.env, CODEX_HOME: dirname(codexHooksPath()) };
  return process.env;
}

// Grok Build's MCP servers, beside its hook file (ADR 0084).
function cursorMcpPath(): string {
  return join(dirname(cursorHooksPath()), "mcp.json");
}

// The hook file Antigravity's agent app, its editor and agy share (ADR 0085). Tests stand in for it as for Codex's.
function antigravityHooksPath(): string {
  if (process.env.LOBBY_ANTIGRAVITY_HOOKS) return process.env.LOBBY_ANTIGRAVITY_HOOKS;
  return join(dirname(antigravityMcpPath()), "hooks.json");
}

// The file of MCP servers Antigravity's agent app, its editor and agy all read (ADR 0084). Tests stand in for it as for
// Codex's.
function antigravityMcpPath(): string {
  if (process.env.LOBBY_ANTIGRAVITY_MCP) return process.env.LOBBY_ANTIGRAVITY_MCP;
  if (process.env.LOBBY_CLAUDE_SETTINGS) return join(dirname(process.env.LOBBY_CLAUDE_SETTINGS), "lobby-test-antigravity", "mcp_config.json");
  return join(homedir(), ".gemini", "config", "mcp_config.json");
}

// Home on a new profile: the shipped calendar card (the day, the time, the date and the month), then Footprint's
// widget and Local servers' at 2 by 2 (the product owner, 2026-12-09, in place of the calendar and the session glance
// of 2026-12-07).
const FIRST_HOME = ["calendar", "footprint", { id: "local-servers", size: "large" as const }];

// A packaged app never reads microapps from a folder named in the environment.
function microappsDir(): string {
  if (!app.isPackaged && process.env.LOBBY_MICROAPPS_DIR) return process.env.LOBBY_MICROAPPS_DIR;
  return app.isPackaged ? join(process.resourcesPath, "microapps") : join(__dirname, "../../../../microapps");
}

function designDir(): string {
  return app.isPackaged ? join(process.resourcesPath, "design") : join(__dirname, "../../../../design");
}

// The template and the guide a new draft is made from (Task 62).
function templateDir(): string {
  return app.isPackaged ? join(process.resourcesPath, "templates", "microapp") : join(__dirname, "../../../../templates/microapp");
}

// The page the Docs tab opens on (ADR 0061), beside the guide it continues into.
function docsFile(): string {
  return join(dirname(guideFile()), "README.md");
}

function guideFile(): string {
  return app.isPackaged ? join(process.resourcesPath, "docs", "microapps", "guide.md") : join(__dirname, "../../../../docs/microapps/guide.md");
}

// Lobby's own resources, the menu bar icon among them (Task 112).
function resourcesDir(): string {
  return app.isPackaged ? process.resourcesPath : join(__dirname, "../../resources");
}

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// The window open now, if any; the board's calls and pushes go to its main frame only.
let current: { window: BrowserWindow; boardToken: string | undefined } | undefined;

// The settings view of the window open now, if any (Task 28b).
let settings: SettingsHost | undefined;
// The task view of the window open now, if any (Task 13).
let tasksView: TasksHost | undefined;

// Asks the person before a direct command runs, in Lobby's own dialog (ADR 0034, as amended by 0038 and by the
// product owner's decision of 2026-12-09, issue #281): Lobby's sentence, the microapp's purpose after "It says:", and,
// only when Always is offered, the program and each argument under "Show command"; never the folder. "Don't run" has
// the focus, and Escape or closing the dialog is "Don't run" too.
// "Always" is offered only when `noAlways` gives no reason.
let askInWindow: AskWindow | undefined;
async function askToRun(name: string, argv: string[], _cwd: string, noAlways: string | undefined, purpose?: string): Promise<CommandAnswer> {
  if (testAnswer) {
    // Nothing of the argv or the folder is written.
    if (testAnswer.askedFile) await appendFile(testAnswer.askedFile, "asked\n");
    return testAnswer.answer;
  }
  if (!askInWindow) return "dont-run";
  return askInWindow.command(askDetails(name, argv, noAlways, purpose));
}

// Asks the person before Lobby starts a launch.json entry it has no approval for, in the same dialog (issue #294):
// "<microapp> wants to start <entry> in <folder>.", with the program, each argument and each variable's name under
// "Show command". "Don't start" has the focus; Escape or closing it is "Don't start".
async function askToStart(name: string, ask: { folder: string; name: string; launch: Launch }): Promise<"start" | "dont-start"> {
  if (testServer) {
    // Nothing of the command is written.
    if (testServer.askedFile) await appendFile(testServer.askedFile, "asked\n");
    return testServer.answer;
  }
  if (!askInWindow) return "dont-start";
  return askInWindow.server(startDetails(name, ask.name, ask.folder, ask.launch));
}

// Asks the person to turn on permissions a microapp declares, on their click, in the same dialog (ADR 0037): "<name>
// wants to <label>", the labels joined, then each permission's words. "Don't allow" has the focus; Escape or closing it
// is "Don't allow".
async function askForPermissions(m: Microapp, names: PermissionName[], lookup: (id: string) => { name: string } | undefined): Promise<PermissionAnswer> {
  if (!askInWindow) return "dont-allow";
  const words = names.map((n) => wordsFor(n, { microapp: m, lookup }));
  const labels = words.map((w) => w.label.charAt(0).toLowerCase() + w.label.slice(1));
  const said = labels.length > 1 ? `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}` : labels[0];
  return askInWindow.permission({ kind: "permission", title: `${shown(m.name)} wants to ${said}`, note: words.map((w) => w.text).join(" ") });
}

// Asks the person the first time a microapp opens a session (decision 17), with the address notice under it while
// relay-only is off and the person never accepted it (issue #305). When the open was already allowed, the notice is
// asked alone, with "Continue", since nothing is granted there. "Not now" is the default, and Escape or closing the
// dialog is "Not now" too.
async function askToOpen(name: string, needs: { open: boolean; notice: boolean }): Promise<"allow" | "not-now"> {
  if (testSession?.answer) {
    if (testSession.askedFile) await appendFile(testSession.askedFile, "asked\n");
    return testSession.answer;
  }
  // In Lobby's own dialog, as a permission ask is (ADR 0037), not the system's.
  if (!askInWindow) return "not-now";
  return askInWindow.session(needs.open
    ? { kind: "session", title: `${shown(name)} wants to open sessions that other people can join.`, note: needs.notice ? directWords() : "", yes: "Allow" }
    : { kind: "session", title: `${shown(name)} wants to open a session that other people can join.`, note: directWords(), yes: "Continue" });
}

function mainFrame(): WebFrameMain | undefined {
  if (!current || current.window.isDestroyed()) return undefined;
  return current.window.webContents.mainFrame;
}

// The board is the window's main frame while it holds the document it loaded from lobby-app://board/.
function isBoard(frame: WebFrameMain): boolean {
  const main = mainFrame();
  return main !== undefined && current?.boardToken !== undefined
    && frame.frameTreeNodeId === main.frameTreeNodeId && frame.frameToken === current.boardToken;
}

// Whether Home is in edit mode, as the board last said; a board that loads again starts out of it.
let homeEditing = false;

// Home's menu, shown where the person right-clicks on Home or on a widget. Its one item puts Home in edit mode; more
// may follow, by widget. It asks the board, which owns edit mode, and acts on nothing itself. In edit mode there is
// nothing for it to do, so it is not shown.
function popHomeMenu(): void {
  if (!current || current.window.isDestroyed() || homeEditing) return;
  Menu.buildFromTemplate([{
    label: "Edit widget layout",
    click: () => {
      const main = mainFrame();
      if (main && isBoard(main)) main.send(BOARD_EDIT_LAYOUT);
    },
  }]).popup({ window: current.window });
}

// Lobby's own reload of the board, never a page's (decision 22), and only while the main frame is the board. The
// token is cleared first, so the document that commits from lobby-app://board/ is recorded as the board and the old
// one is answered no more.
function reloadBoard(): void {
  const main = mainFrame();
  if (!current || !main || !isBoard(main)) return;
  current.boardToken = undefined;
  current.window.webContents.reload();
}

// The size the window opens at (the product owner, Task 11): exactly Home's grid and the apps list, with 40 px
// between each outer edge and the window. It is also the narrowest the window goes.
const WINDOW_WIDTH = 1220;
const WINDOW_HEIGHT = 748;
// The add-on that gives the window the IDE's corners, or null when it is not built (ADR 0028).
const windowStyle = loadWindowStyle(app.getAppPath(), process.platform);
// The board's bar for the window open now: its height and where its content starts.
let bar: BarChrome = barFrom(null);

// The full pages of the window open now, if any. One host per window: closing the window closes its pages.
let host: SurfaceHost | undefined;
// The last window's host once that window closed, for the second its pages have to finish (ADR 0093).
let closedHost: SurfaceHost | undefined;

// What the commands act on: the current window's host, or nothing while Lobby has no window.
const surfaces: Surfaces = {
  where: (id) => host?.where(id) ?? "no",
  open: async (id, where) => {
    if (!host) throw new Error("Lobby has no window.");
    await host.open(id, where);
  },
  close: async (id) => {
    if (!host) throw new Error("Lobby has no window.");
    await host.close(id);
  },
  bringForward: () => host?.bringForward(),
};

// The main frames of the open full pages, each named by the current host's record.
function pageFrames(): WebFrameMain[] {
  const frames: WebFrameMain[] = [];
  for (const contents of webContents.getAllWebContents()) {
    if (contents.isDestroyed()) continue;
    const frame = contents.mainFrame;
    // A page that is closing still has its own calls answered, but nothing new is sent to it.
    if (host?.microappOf(frame) !== undefined && !host.isClosing(frame)) frames.push(frame);
  }
  return frames;
}

// An app being tried is closed with Lobby's window, as an added app's own window is.
let closeTrials: () => void = () => undefined;

function createWindow(identity: FrameIdentity, registry: MicroappRegistry, commands: Commands,
  settingsFor: (window: BrowserWindow) => SettingsHost, tasksFor: (window: BrowserWindow) => TasksHost, tools: ToolRegistry,
  grants: Grants): void {
  const mainWindow = new BrowserWindow({
    // The board's bar is the title bar.
    width: WINDOW_WIDTH,
    height: WINDOW_HEIGHT,
    minWidth: WINDOW_WIDTH,
    ...titleBarFor(process.platform, nativeTheme.shouldUseDarkColors),
    // Linux shows this in the task switcher and the dock; Windows takes the .exe's own icon, and macOS the bundle's.
    ...(process.platform === "linux" ? { icon: join(resourcesDir(), "appIcon.png") } : {}),
    // Dark --lobby-color-bg from design/tokens.css, painted before the board's stylesheet has loaded.
    backgroundColor: "#0b0b0b",
    // As in the IDE: a click on the window while Lobby is in the background also acts (ADR 0028).
    acceptFirstMouse: true,
    show: false,
    webPreferences: {
      preload: join(__dirname, "../preload/lobby.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // Runs the one preload in each widget frame too; the main process checks the sending frame of every call.
      nodeIntegrationInSubFrames: true,
    },
  });
  const state: { window: BrowserWindow; boardToken: string | undefined } = { window: mainWindow, boardToken: undefined };
  current = state;

  // The IDE's window (ADR 0028): macOS draws the corners of the window type Safari uses and places the traffic
  // lights; Electron would move them back, so they are put where macOS chose, and the size set again.
  const lights = useToolbarWindowSafely(windowStyle, () => mainWindow.getNativeWindowHandle());
  if (lights) {
    mainWindow.setWindowButtonPosition({ x: Math.round(lights.lightsLeft), y: Math.round(lights.lightsTop) });
    mainWindow.setSize(WINDOW_WIDTH, WINDOW_HEIGHT);
  }
  bar = process.platform === "darwin" ? barFrom(lights) : OVERLAY_BAR;
  // Off macOS the window's own buttons follow the theme shown.
  if (process.platform !== "darwin") {
    const recolor = () => { if (!mainWindow.isDestroyed()) mainWindow.setTitleBarOverlay(overlayColors(nativeTheme.shouldUseDarkColors)); };
    nativeTheme.on("updated", recolor);
    mainWindow.on("closed", () => nativeTheme.off("updated", recolor));
  }
  // Full screen hides the lights; the board eases its bar's content to where they were.
  const fullScreen = () => {
    const main = mainFrame();
    if (current === state && main && isBoard(main)) main.send(BOARD_FULL_SCREEN, mainWindow.isFullScreen());
  };
  mainWindow.on("enter-full-screen", fullScreen);
  mainWindow.on("leave-full-screen", fullScreen);

  // Made with the window, but no view exists until it is opened.
  const own = settingsFor(mainWindow);
  settings = own;
  const ownTasks = tasksFor(mainWindow);
  tasksView = ownTasks;
  mainWindow.on("closed", () => {
    if (settings === own) settings = undefined;
    if (tasksView === ownTasks) tasksView = undefined;
  });

  // The footprint script times the start up to this line; it is the only standard output.
  mainWindow.on("ready-to-show", () => {
    process.stdout.write("first-paint\n");
    if (quiet) mainWindow.showInactive();
    else mainWindow.show();
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

  const contents = mainWindow.webContents;
  guardNavigation(contents);

  // Places recorded for this window, each with its microapp. Electron 45 has no event for a frame leaving its
  // parent, so a place is forgotten when it is no longer among the board's children, checked on every frame
  // navigation. Pushes go only to the board's present children in any case. A widget's tools go with its place,
  // and with its document when another replaces it; the tool runner's frameFor drops them too when it finds no widget.
  const recorded = new Map<number, string>();
  const forgetAll = () => {
    for (const [node, id] of recorded) {
      identity.forget(node);
      tools.unregisterAll(id);
    }
    recorded.clear();
  };
  const prune = () => {
    const main = contents.isDestroyed() ? undefined : contents.mainFrame;
    const frames = main?.frames ?? [];
    const present = new Set(frames.map((f) => f.frameTreeNodeId));
    for (const [node, id] of recorded) {
      if (!present.has(node)) {
        identity.forget(node);
        recorded.delete(node);
        // A widget added again in a new frame keeps the tools its new document registered.
        if (!frames.some((f) => identity.microappOf(f) === id)) tools.unregisterAll(id);
      }
    }
  };

  contents.on("did-frame-navigate", (_event, url, _code, _status, isMainFrame, processId, routingId) => {
    if (isMainFrame) {
      forgetAll();
      if (state.boardToken === undefined && url === BOARD_URL) state.boardToken = contents.mainFrame.frameToken;
      return;
    }
    const frame = webFrameMain.fromId(processId, routingId);
    if (frame) {
      const was = recorded.get(frame.frameTreeNodeId);
      identity.record(frame);
      const id = identity.microappOf(frame);
      if (id !== undefined) recorded.set(frame.frameTreeNodeId, id);
      else if (was !== undefined) tools.unregisterAll(was);
    }
    prune();
  });
  contents.on("destroyed", forgetAll);
  mainWindow.on("closed", () => {
    if (current === state) current = undefined;
    closeTrials();
  });

  const pages = createSurfaces({
    window: mainWindow, registry, headerHeight: bar.barHeight, run: (n, i) => commands.run(n, i), quiet,
    // Home and full pages are reloaded by Lobby, so their new documents are answered; anything else (settings, a
    // dialog, DevTools) is left as it is, since a plain reload would leave it unanswered.
    reload: (contents) => { if (contents === mainWindow.webContents) reloadBoard(); else pages.reloadPage(contents); },
    scrollPhases: (cb) => windowStyle?.watchScrollPhases?.(cb),
  });
  host = pages;
  // Electron grants every web permission by default; these handlers refuse them all but `media` to a full page's
  // main frame, and are set before any page loads.
  installMediaHandlers({ session: mainWindow.webContents.session, surfaces: pages, grants });
  renewOnPeers({ surfaces: pages, grants });
  renewOnDomains({ surfaces: pages, grants, reloadWidget: (id) => {
    for (const frame of mainFrame()?.frames ?? []) {
      if (identity.microappOf(frame) === id) { try { frame.reload(); } catch { /* gone */ } }
    }
  } });
  // Sent only when it differs from what the board was last told: what is open inside, and the pages open outside in
  // the order they moved out. A board page just loaded knows nothing is open, so it is told only when something is.
  const NOTHING_OPEN = JSON.stringify({ tabs: [], front: null, outside: [] });
  let toldSurface = NOTHING_OPEN;
  const sendSurface = () => {
    const main = mainFrame();
    if (!main || !isBoard(main)) return;
    const { tabs, front } = pages.current();
    const now = { tabs, front, outside: pages.outside() };
    const said = JSON.stringify(now);
    if (said === toldSurface) return;
    toldSurface = said;
    main.send(BOARD_SURFACE, now);
  };
  pages.onChange(sendSurface);
  // Home back in front of the pages over it: each widget on it is told, so it reads again (a page left the board's
  // document visible, so no visibilitychange of its own fired).
  let homeInFront = true;
  pages.onChange(() => {
    const now = pages.current().front === null;
    if (now && !homeInFront) {
      for (const frame of mainFrame()?.frames ?? []) {
        if (identity.microappOf(frame) !== undefined) { try { frame.send(LOBBY_HOME_SHOWN); } catch { /* gone */ } }
      }
    }
    homeInFront = now;
  });
  // A board page that loads again learns what is open inside, and whether Home is in front of it.
  mainWindow.webContents.on("did-finish-load", () => {
    toldSurface = NOTHING_OPEN;
    homeEditing = false;
    sendSurface();
  });
  // A right-click inside a widget reaches only the widget's own page, so Lobby shows Home's menu from here. The
  // board's own frame asks for it itself (BOARD_HOME_MENU), knowing whether the click was on Home.
  contents.on("context-menu", (_event, params) => {
    const frame = params.frame;
    const main = mainFrame();
    if (!frame || !main || frame.frameTreeNodeId === main.frameTreeNodeId) return;
    popHomeMenu();
  });
  mainWindow.on("closed", () => {
    if (host === pages) host = undefined;
    // Its pages are running their unload handlers, and what they send is still their microapps' (ADR 0093).
    closedHost = pages;
  });

  mainWindow.loadURL(BOARD_URL);
}

// Trusts exactly the test's own certificate, by its SHA-256 fingerprint, and leaves every other certificate to
// Chromium's own verification. Called only when testNetwork gave a value.
async function trustTestCertificate(certFile: string): Promise<void> {
  const trusted = new X509Certificate(await readFile(certFile)).fingerprint256;
  session.defaultSession.setCertificateVerifyProc((request, callback) => {
    let fingerprint: string | undefined;
    try {
      fingerprint = new X509Certificate(request.certificate.data).fingerprint256;
    } catch {
      fingerprint = undefined;
    }
    callback(fingerprint === trusted ? 0 : -3);
  });
}

// Opened from the disk image, or from Downloads, where macOS runs an app it has not seen from a hidden copy, Lobby works
// until the disk is ejected or the copy goes, and a lobby: link or Open at login names a place that will not last: it
// offers once a start to move itself to Applications, which starts it again from there.
function offerMoveToApplications(): void {
  if (process.platform !== "darwin" || !app.isPackaged || quiet || app.isInApplicationsFolder()) return;
  const at = process.execPath;
  if (!at.startsWith("/Volumes/") && !at.includes("/AppTranslocation/") && !at.startsWith(`${join(homedir(), "Downloads")}/`)) return;
  void dialog.showMessageBox({
    type: "question", buttons: ["Move to Applications", "Not now"], defaultId: 0, cancelId: 1,
    message: "Move Lobby to your Applications folder?",
    detail: "Lobby is running from the disk image or Downloads. In Applications it keeps working once the disk image is ejected, and links to Lobby open it.",
  }).then(({ response }) => {
    if (response !== 0) return;
    try {
      // An older Lobby already there is replaced.
      app.moveToApplicationsFolder({ conflictHandler: () => true });
    } catch (error) {
      dialog.showErrorBox("Lobby could not move itself", `${(error as Error).message}\n\nDrag Lobby to Applications in the Finder instead.`);
    }
  });
}

async function start(): Promise<void> {
  offerMoveToApplications();
  if (testNet) await trustTestCertificate(testNet.certFile);
  const userData = app.getPath("userData");
  const appFolders = process.env.LOBBY_CLAUDE_SETTINGS ? []
    : process.platform === "darwin" ? ["/Applications", join(homedir(), "Applications")]
    : process.platform === "win32" && process.env.LOCALAPPDATA ? [process.env.LOCALAPPDATA] : [];
  const sessions = await startSessions({
    dir: userData, claudeSettingsPath: claudeSettingsPath(), codexHooksPath: codexHooksPath(), cursorHooksPath: cursorHooksPath(),
    opencodeConfigDir: opencodeConfigDir(), antigravityHooksPath: antigravityHooksPath(),
    // A desktop app counts as installed: in /Applications on macOS, under %LOCALAPPDATA% on Windows. Tests, which name a
    // temp Claude Code file, never look.
    appFolders,
    env: process.env, now: Date.now,
  });
  // The number of sessions waiting on the person, recounted from the store on each change.
  // The store answers at once; state() could wait seconds on the harness lookup and come back out of order.
  const countWaiting = () => sessions.store.snapshot().filter(callsPerson).length;
  let waiting = countWaiting();
  const waitingListeners = new Set<(n: number) => void>();
  sessions.onChange(() => {
    const n = countWaiting();
    if (n === waiting) return;
    waiting = n;
    for (const cb of waitingListeners) cb(n);
  });
  const onWaiting = (cb: (n: number) => void) => {
    waitingListeners.add(cb);
    return () => waitingListeners.delete(cb);
  };
  // The menu bar icon (Task 112). It holds at most one tray, made on first show and updated in place after that. In the
  // end-to-end tests' quiet mode nothing is registered with the system: a fake records what would show.
  let tray: Tray | undefined;
  const traySeam: TraySeam = quiet ? (() => {
    const shown = { shown: false, title: "", icon: "" };
    (globalThis as { lobbyE2eTray?: typeof shown }).lobbyE2eTray = shown;
    return {
      show: (icon, title) => Object.assign(shown, { shown: true, title, icon: join(resourcesDir(), icon) }),
      hide: () => {
        shown.shown = false;
      },
    };
  })() : {
    show: (icon, title, menu) => {
      // macOS tints the black template mark for its menu bar; Windows and Linux show the app's own icon in colour, and
      // the count, which they cannot write beside a tray icon, as its tooltip.
      const mac = process.platform === "darwin";
      const image = mac ? nativeImage.createFromPath(join(resourcesDir(), icon))
        : nativeImage.createFromPath(join(resourcesDir(), "appIcon.png")).resize({ width: 32, height: 32 });
      if (mac) image.setTemplateImage(true);
      if (tray === undefined) tray = new Tray(image);
      else tray.setImage(image);
      if (mac) tray.setTitle(title);
      else tray.setToolTip(title === "" ? "Lobby" : `Lobby: ${title}`);
      tray.setContextMenu(Menu.buildFromTemplate(menu));
    },
    hide: () => {
      tray?.destroy();
      tray = undefined;
    },
  };
  const menuBar = createMenuBar({ tray: traySeam, waiting: () => waiting, onWaiting, openLobby: () => showWindow(), quit: () => app.quit() });
  // The side panels' width (ADR 0072), which the board and settings read with their bar's size.
  const panel = createPanelWidth(userData);
  // The general settings, made before the first window so the saved theme is there for its first paint. The system is
  // reached only through this seam: no login item outside a packaged app, and no beep in the end-to-end tests.
  const general = createGeneral({
    dir: userData,
    system: {
      setLoginItem: (on) => {
        if (!app.isPackaged) return;
        // An installed Lobby on Windows starts at login through Update.exe, which always finds the newest version
        // (ADR 0079); any other build names itself.
        const updateExe = process.platform === "win32" ? updateExeOf(process.execPath, existsSync) : undefined;
        app.setLoginItemSettings(updateExe === undefined ? { openAtLogin: on } : { openAtLogin: on, path: updateExe, args: loginItemArgs() });
      },
      // The Dock's badge on macOS; Linux desktops that show a count on the launcher icon take it as a number.
      setBadge: (text) => (process.platform === "darwin" ? app.dock?.setBadge(text) : app.setBadgeCount(Number(text) || 0)),
      playSound: () => {
        if (!quiet) shell.beep();
      },
      setThemeSource: (theme) => {
        nativeTheme.themeSource = theme;
      },
      setMenuBar: (on) => menuBar.set(on),
    },
    waiting: () => waiting,
    onWaiting,
  });
  inMenuBar = () => general.get().menuBar;
  // Set once the task service exists; it closes first, so no task's row is in the snapshot sessions.close saves.
  let closeTasks: () => Promise<unknown> = async () => undefined;
  // Set once the direct commands exist; once Lobby is gone a command's time limit cannot end it.
  let stopCommands: () => void = () => undefined;
  // Set once the importer exists: the open reviews' staged copies go at quit (decision 21).
  let discardStaged: () => Promise<unknown> = async () => undefined;
  // Set once the shared session service exists: every session it holds ends at quit.
  let closeShared: () => Promise<unknown> = async () => undefined;
  // Set once the agent connector exists: its server stops and its address file goes at quit.
  let closeAgent: () => Promise<unknown> = async () => undefined;
  let closeMaker: () => Promise<unknown> = async () => undefined;
  let quitting = false;
  app.on("will-quit", (event) => {
    stopCommands();
    if (quitting) return;
    quitting = true;
    event.preventDefault();
    const waited = new Promise((resolve) => setTimeout(resolve, QUIT_WAIT_MS));
    const closing = Promise.all([closeMaker().catch(() => undefined).then(() => closeTasks()).catch(() => undefined), discardStaged().catch(() => undefined), closeShared().catch(() => undefined),
      closeAgent().catch(() => undefined)]);
    void Promise.race([closing, waited])
      .then(() => sessions.close().catch(() => undefined))
      .finally(() => app.quit());
  });

  // Resolved, so each microapp's folder, joined onto it by the registry, sits directly inside it.
  const shippedDir = resolve(microappsDir());
  // Imported microapps sit in a folder only the person's account can open, whatever mode it had before.
  const importedDir = join(userData, "microapps");
  await mkdir(importedDir, { recursive: true, mode: 0o700 });
  await chmod(importedDir, 0o700);
  const registry = await loadInstalled({ shippedDir, importedDir, recordsFile: join(userData, "installed.json") });
  // Decision 6: the first-sight grant is keyed on the folder a microapp was loaded from, never on its id.
  const grants = await loadGrants(userData, registry, { firstSightGrant: (id) => registry.sourceOf(id)?.kind === "shipped" });
  const layout = await loadLayout(userData, registry, FIRST_HOME);
  // The saved widgets of microapps blocked as changed on disk, kept in board.json until approved again or removed.
  const blocked = (id: string) => registry.changedRecordOf(id) !== undefined;
  const heldWidgets = await loadHeld(userData, registry, blocked);
  // Made below, once the services it removes from exist. Until then nothing is being removed.
  let importer: Importer | undefined;
  const removing = (id: string) => importer?.removing(id) === true;
  const commands = createCommands({ registry, dir: userData, layout, surfaces, removing, held: heldWidgets, blocked });
  await recordOpen(userData, today());

  // Each microapp's state sits in a folder only the person's account can open, whatever mode it had before.
  const stateDir = join(userData, "microapp-data");
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  await chmod(stateDir, 0o700);
  const state = stateStore(stateDir, { maxBytes: STATE_MAX_BYTES });

  // The agent tasks a microapp starts (Task 53): on the agent chosen in Settings (ADR 0083), each in the microapp's own work folder and
  // under its switch, with the folders the person granted and left on (Task 73). Their asks wait in the broker;
  // nothing here answers one.
  const broker = new PermissionBroker();
  const endpoint = await startPermissionEndpoint(broker);
  const codex = codexAgent(appFolders);
  const antigravity = antigravityAgent();
  const tasks = createTaskService({
    connectors: [
      claudeCodeConnector({ endpoint, model: () => sessions.taskModel(), effort: () => sessions.taskChoice("claude-code").effort }),
      acpConnector(cursorAgent, { choice: () => sessions.taskChoice("cursor") }),
      acpConnector(opencodeAgent, { choice: () => sessions.taskChoice("opencode") }),
      acpConnector(codex, { choice: () => sessions.taskChoice("codex") }),
      acpConnector(antigravity, { choice: () => sessions.taskChoice("antigravity") }),
    ],
    broker, store: sessions.store, now: Date.now,
  });
  // What each agent offers in Settings' model and effort menu (ADR 0083), asked in an empty folder of Lobby's own.
  const agentTaskChoices = taskChoices({
    saved: (id) => sessions.taskChoice(id), claudeInstalled: async () => (await claudeProgram(process.env)) !== null, specs: { cursor: cursorAgent, opencode: opencodeAgent, codex, antigravity },
    probeDir: join(userData, "agent-probe"), probe: acpChoices, now: Date.now,
  });
  // Every pending ask, with the microapp or draft that started its task, as the task view shows them (Task 13).
  const asks = permissionFeed(tasks);
  // The service ends every child process and denies everything pending before the endpoint stops.
  closeTasks = () => tasks.close().catch(() => undefined).finally(() => endpoint.close());
  const gate = await loadAgentGate(userData, {
    allowed: (id, mode) => grants.has(id, mode === "acting" ? "agent-act" : "agent-read"),
    windowMs: AGENT_WINDOW_MS, capRange: AGENT_CAP_RANGE, now: Date.now, knownIds: () => registry.list().map((m) => m.id),
  });
  // Every caller of choose and forget goes through this, so a folder taken away also ends the tasks that hold it.
  const folders = cancelOnFolderChange(await loadFolderGrants(userData, { registry, grants }), { cancelAll: (id) => agent.cancelAll(id) });
  const agent = createMicroappTasks({ tasks, gate, registry, harness: () => sessions.taskAgent(), workDir: (id) => join(userData, "microapp-data", id, "work"), folders, removing,
    projects: { allowed: (id) => grants.has(id, "agent-projects"), list: () => projects.list(), own: (folder) => touchesOwn(userData, folder) } });
  cancelOnSwitchOff(grants, agent);

  // One install of a microapp: a shipped microapp's folder, or an imported one's record, which an update changes.
  const installOf = (id: string): string | undefined => {
    const m = registry.get(id);
    if (m === undefined) return undefined;
    if (registry.sourceOf(id)?.kind === "shipped") return `shipped:${m.dir}`;
    const record = registry.recordOf(id);
    return record === undefined ? undefined : `imported:${record.approvedAt}:${record.manifestDigest}`;
  };

  // The direct commands a microapp runs (Task 54, ADR 0034): each asked in a dialog and under its switch. Run once
  // runs in the microapp's own work folder; a command the person chose to always run belongs to one install and runs
  // in a new, empty folder each time, and Always is not offered for a command that names the microapp's own data
  // folder or a folder granted to it for writing.
  askInWindow = createAskWindow({
    preload: join(__dirname, "../preload/ask.js"),
    parent: () => (current && !current.window.isDestroyed() ? current.window : undefined),
    quiet,
  });
  const directCommands = createDirectCommands({
    dir: userData, grants, registry, workDir: (id) => join(userData, "microapp-data", id, "work"),
    env: commandEnvNames(), ask: askToRun,
    maxOutputBytes: COMMAND_MAX_OUTPUT_BYTES, maxTimeoutMs: COMMAND_MAX_TIMEOUT_MS,
    installOf,
    writableFolders: (id) => [join(userData, "microapp-data", id), ...folders.forTask(id).filter((f) => f.write).map((f) => f.path)],
    removing,
  });
  stopCommands = () => {
    for (const m of registry.list()) directCommands.stopAll(m.id);
  };

  // Lobby's project list and the dev servers in it (ADRs 0036 and 0040). The list grows from each session's folder, and
  // from the folders Claude Code's and Codex's past sessions ran in, read when a microapp asks for the list. A server
  // Lobby starts outlives it.
  const runProgram = systemRun(process.env);
  const serversDir = join(userData, "servers");
  await mkdir(serversDir, { recursive: true, mode: 0o700 });
  // (Claude Code's own folder, the one CLAUDE_CONFIG_DIR names and the one beside the settings file Lobby connects, when
  // either is another; Codex's, or CODEX_HOME)
  const claudeDirs = [...new Set([join(homedir(), ".claude"), ...(process.env.CLAUDE_CONFIG_DIR ? [process.env.CLAUDE_CONFIG_DIR] : []),
    dirname(claudeSettingsPath())])];
  const codexDirs = [process.env.CODEX_HOME || join(homedir(), ".codex")];
  const projects = await createProjects({ dir: userData, home: homedir(), run: runProgram, now: Date.now, past: { claude: claudeDirs, codex: codexDirs } });
  const learnFolders = () => {
    for (const r of sessions.store.snapshot()) projects.add(r.cwd, r.harness);
  };
  learnFolders();
  sessions.onChange(learnFolders);
  // A start Lobby has no approval for is asked about in its dialog first; switching servers off forgets the approvals.
  // An approval holds the microapp's version, taken only from the registry (issue #303).
  const approvals = createApprovals({ dir: serversDir, grants });
  const servers = createServers({ stateDir: serversDir, home: homedir(), projects, run: runProgram, now: Date.now, self: process.pid, env: process.env,
    supported: process.platform !== "win32",
    approvals, confirm: (id, ask) => askToStart(registry.get(id)?.name ?? id, ask),
    allowed: serversAllowed(grants, removing), versionOf: (id) => registry.get(id)?.version });

  // Importing, updating and removing a microapp (Tasks 41 and 42). Its staged copies and git clones sit in a folder
  // only the person's account can open; a copy left by an earlier run goes at start (decision 21).
  const stagingDir = join(userData, "staging");
  await mkdir(stagingDir, { recursive: true, mode: 0o700 });
  await chmod(stagingDir, 0o700);
  // gh, for the person's GitHub login: found on the PATH or through the login shell, never from an address, a
  // repository or a page, and kept once found, so one installed later is found at the next fetch.
  let ghFound: string | undefined;
  const gh = async (): Promise<string | null> => {
    ghFound ??= (await resolveProgram("gh", process.env)) ?? undefined;
    return ghFound ?? null;
  };
  // Community (ADR 0080): the public microapps repository as GitHub's archive, so the list, an install from it and an
  // update of an app from it need no git program. Node's own fetch: it is the main process's, outside the pages' guard.
  const testArchive = testCommunityArchive(app.isPackaged, process.env);
  const communityGit = communityArchive({
    fetch: testArchive === undefined ? (u, init) => fetch(u, init)
      : async () => { await new Promise((r) => setTimeout(r, 2500)); return new Response(new Uint8Array(await readFile(testArchive))); },
    timeoutMs: GIT_CLONE_TIMEOUT_MS,
  });
  let artifactWait = new AbortController();
  const imports = createImporter({
    installed: registry, grants, state, gate, commands, stagingDir,
    importLimits: { maxFiles: IMPORT_MAX_FILES, maxBytes: IMPORT_MAX_BYTES },
    // A Claude artifact's libraries and fonts come from the hosts artifact.ts lists, once, when it is added (ADR 0087).
    // From its link, a public artifact is downloaded as any web page is, with no login (ADR 0087). One that is not is
    // saved by the person's own Claude Code, only once they were told so.
    convertArtifact: async (from) => {
      const ways = [(u: URL, init: RequestInit) => fetch(u, init), olderHandshake, olderHandshake] as const;
      const fetchFile = artifactFetch(...ways);
      if ("path" in from) return artifactFolder(from.path, stagingDir, fetchFile);
      // One link at a time: a new one ends the wait for the last.
      artifactWait.abort();
      const wait = artifactWait = new AbortController();
      const site = await publicArtifact(from.url, ...ways);
      if (site !== undefined) return artifactSiteFolder(site, stagingDir, fetchFile);
      if (from.claude !== true) throw new PrivateArtifact();
      return savedByClaude(from.url, wait.signal, { dir: join(userData, "from-claude-code"), platform: process.platform,
        program: () => claudeProgram(process.env),
        canOpen: (scheme) => app.getApplicationNameForProtocol(`${scheme}//`) !== "", openLink: (link) => shell.openExternal(link),
        openFile: (path) => shell.openPath(path) }, (path) => artifactFolder(path, stagingDir, fetchFile));
    },
    // Only the person's own Add from git and Update ask for the login, never for an address from an invitation, and the
    // switch is read at each fetch (issue #320).
    fetchGit: (url, subfolder, { login }) => {
      const github: GitHubLogin | undefined = !login ? undefined : general.get().githubLogin ? { use: true, home: homedir(), gh } : { use: false };
      // Lobby's own public repository comes as GitHub's archive, with no git (ADR 0080); any other address through git.
      const git = isCommunityRepo(url) ? communityGit
        : systemGit({ program: () => findGit(process.env), timeoutMs: GIT_CLONE_TIMEOUT_MS, env: process.env, ...(github === undefined ? {} : { github }) });
      return fetchFromGit(git, url, subfolder, stagingDir);
    },
  });
  importer = imports;
  // Community (ADRs 0054 and 0056): Lobby's own public repository, cloned with no login whenever the list is asked for.
  // Where the board's Community tab is among the apps' tabs (null when closed), as the board last said, and who wants
  // to know when it changes. A place the board gives that is not a small whole number is taken as closed.
  let communityPlace: number | null = null;
  let docsPlace: number | null = null;   // the Docs tab (ADR 0061), told and watched the same way
  const ownPlace = (place: unknown) => (Number.isInteger(place) && (place as number) >= 0 && (place as number) <= 1000 ? place as number : null);
  const communityWatchers = new Set<() => void>();
  const community = createCommunity({ git: communityGit, tempDir: stagingDir });
  // Which installed microapps Community has a newer version of (ADR 0074): from every list the Community tab reads, and
  // on its own every few hours while one of them came from Community.
  let automaticChecks = (): boolean => true;   // set once updates exists, below
  const appUpdates = createAppUpdates({
    installed: () => registry.list().map((m) => ({ id: m.id, name: m.name, version: m.version, source: registry.sourceOf(m.id) })),
    read: () => community.read(),
    lobby: app.getVersion(),
    // The same switch as Lobby's own checks: off, only the Community tab reads the list.
    automatic: () => automaticChecks(),
    timers: { after: (ms, fn) => setTimeout(fn, ms), every: (ms, fn) => setInterval(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) },
  });
  registry.onChange(() => appUpdates.installedChanged());
  // A held widget goes back once its microapp is approved again, after its switches are written, and its entry goes
  // when the microapp is removed.
  imports.onApproved((id) => void commands.recheckHeld(id));
  imports.onRemove((id) => commands.recheckHeld(id));
  await imports.discardAll();
  discardStaged = () => imports.discardAll();
  // The pages nobody sees that run a session's host.js (stage 4 Task 89).
  const hostPages = createHostPages({ registry, preload: join(__dirname, "../preload/lobby.js"), loadTimeoutMs: HOST_LOAD_TIMEOUT_MS });
  // Shared sessions (stage 4 Tasks 88, 90 and 93), over the relay the person set, or the main relay when they set none
  // (Task 106). Nothing contacts a relay until a session is opened. A removal ends the microapp's session before
  // anything else.
  const sessionSettings = await loadSessionSettings(userData, { defaultRelay: MAIN_RELAY, allowLoopback });
  const digestOf = (id: string) => {
    const m = registry.get(id);
    return m === undefined ? Promise.reject(new Error("That microapp is not installed.")) : folderDigest(m.dir);
  };
  // A process has one transport (Task 97): the end-to-end hook's when it is on, and then the sessions stay on the relay.
  const transportHook = testTransport(app.isPackaged, process.env);
  const sharedSessions = createSessions({
    registry, grants, settings: sessionSettings, host: hostPages, openOnRelay, digestOf,
    removing, now: Date.now, importLimits: { maxFiles: IMPORT_MAX_FILES, maxBytes: IMPORT_MAX_BYTES }, allowLoopback,
    ...(transportHook ? {} : { transport: createTransport({ preload: join(__dirname, "../preload/transport.js"), discovery: () => sessionSettings.discovery() }) }),
  });
  closeShared = () => sharedSessions.closeAll();
  endSessionsOnRemove(imports, sharedSessions);
  // What Lobby's own pages reach for shared sessions: an invitation is read before it reaches prepare or join.
  const shared = {
    sessions: sharedSessions, settings: sessionSettings, digestOf, allowLoopback,
    installed: () => registry.list().map((m) => m.id),
    prepare: (invitation: Invitation) =>
      prepareJoin({ installed: registry, importer: imports, digestOf, fetch: sharedSessions.fetchFolder, stagingDir }, invitation),
    clipboard,
    pending: () => links.pending(),
    clearPending: () => links.clear(),
    // The relay's check from settings (Task 115) goes through the socket, limits and loopback rule a session uses.
    connect: (url: string) => boundedSocket(url, { maxText: MAX_TEXT_BYTES, maxBinary: () => LOBBY_MAX_MESSAGE_BYTES, allowLoopback }),
  };
  // The person's yes to opening sessions goes when the switch goes off and when the microapp is removed; an update
  // gives it a new install, which the yes does not match.
  grants.onChange((id, p, on) => {
    if (p === "shared-sessions" && !on) void sessionSettings.forgetOpen(id);
  });
  // A removal cancels the microapp's tasks, ends and forgets its commands, forgets its folders, clears its page's web
  // storage and forgets its approved server starts.
  forgetOnRemove(imports, { tasks: agent, commands: directCommands, folders,
    storage: { clear: (id) => clearPageStorage(session.defaultSession, id) }, approvals });

  // What the settings view reaches for microapps, drafts and the lobby command (Task 63). Drafts sit in a folder only
  // the person's account can open, whatever mode it had before.
  const microappSettings = createMicroappSettings({ dir: userData, installed: registry, grants, gate, importer: imports,
    commands: directCommands, folders, updates: appUpdates });
  const draftsDir = join(userData, "drafts");
  await mkdir(draftsDir, { recursive: true, mode: 0o700 });
  await chmod(draftsDir, 0o700);
  const drafts = createDrafts({ dir: userData, templateDir: templateDir(), guideFile: guideFile() });
  // The apps made from the person's words in Community (ADR 0104): the agent only reads, Lobby writes the files, and
  // Settings' review is the one way any of them is added.
  const trials = createTrials({ preload: join(__dirname, "../preload/lobby.js"), pagesDir: join(__dirname, "../renderer"), designDir: designDir(), quiet });
  const maker = createMaker({ dir: userData, tasks, agent: () => sessions.taskAgent(), guide: () => readFile(guideFile(), "utf8"), trial: trials.run,
    limits: { maxFiles: IMPORT_MAX_FILES, maxBytes: IMPORT_MAX_BYTES }, taken: (id) => registry.sourceOf(id) !== undefined, lookup: (id) => registry.get(id) });
  await maker.load();
  closeTrials = () => trials.closeAll();
  closeMaker = () => {
    trials.closeAll();
    return maker.close();
  };
  // Added: its folder here has done its work. The record keeps a name made for one review and not the app's number, which
  // another app made later may have.
  const reviewed = new Map<string, string>();
  imports.onApproved((id) => {
    const source = registry.sourceOf(id);
    const made = source?.kind === "draft" ? reviewed.get(source.draft) : undefined;
    if (made !== undefined) {
      trials.closeAll(made);
      void maker.discard(made);
    }
  });
  // The lobby command runs the tool beside this build: a packaged Lobby with its own executable, one run from the
  // repository with node (ADR 0100). It is given the home folder and PATH from here only, and that PATH is the one a
  // terminal has, without the folders Lobby adds to its own.
  const lobbyCommand = launcher({ home: homedir(), pathVar: terminalPath, target: join(__dirname, "../cli/lobby.mjs"),
    ...(app.isPackaged ? { program: process.execPath } : {}), inPackage: process.platform === "linux" && process.execPath === DEB_PROGRAM });
  void lobbyCommand.refresh().catch(() => undefined);

  const identity = createFrameIdentity(registry);
  // The pages loaded unseen for tool calls (decision 12), one set for the app, whatever window is open.
  const background = createBackgroundPages({ registry, preload: join(__dirname, "../preload/lobby.js"), registerTimeoutMs: TOOL_REGISTER_TIMEOUT_MS });
  // The pages nobody sees that run a session's host.js (stage 4 Task 89). A removal ends each of its microapp's.
  imports.onRemove(async (id) => hostPages.removed(id));
  // The person's yes to opening sessions also goes when the microapp is removed.
  imports.onRemove((id) => sessionSettings.forgetOpen(id));
  // A frame's microapp: a widget's frame, or the main frame of an open full page, a background page or a host page.
  const microappOf = (frame: WebFrameMain | null): string | undefined =>
    identity.microappOf(frame) ?? host?.microappOf(frame) ?? closedHost?.microappOf(frame) ?? background.microappOf(frame) ?? hostPages.microappOf(frame);
  // A microapp in a shared session keeps its page loaded unseen for the whole session (ADR 0068), so what the session
  // sends reaches it with no widget or page open. Read every 2 seconds: a session opened, joined or ended any way.
  const keptInSession = new Set<string>();
  setInterval(() => {
    for (const m of registry.list()) {
      const inSession = sharedSessions.inSession(m.id) && !removing(m.id);
      if (inSession && !keptInSession.has(m.id)) {
        keptInSession.add(m.id);
        background.keep(m.id);
      } else if (!inSession && keptInSession.has(m.id)) {
        keptInSession.delete(m.id);
        background.release(m.id);
      }
    }
    for (const id of [...keptInSession]) {
      if (registry.get(id) === undefined) {
        keptInSession.delete(id);
        background.release(id);
      }
    }
  }, SESSION_KEEP_POLL_MS).unref();
  // A microapp's widget: the board's direct child the widget identity names, by node and token.
  const widgetOf = (id: string): WebFrameMain | undefined => (mainFrame()?.frames ?? []).find((f) => identity.microappOf(f) === id);
  const pageOf = (id: string): WebFrameMain | undefined => pageFrames().find((f) => host?.microappOf(f) === id);
  // Set by frameFor in the tick the runner calls it, which is the tick the call starts in: the call was given a
  // background page.
  let loaded = false;
  const runner = frameToolRunner({
    frames: {
      // A microapp's tools run in its open full page, else its widget, else a page loaded for the call. With no
      // widget, nothing fires when a widget's frame is removed, so its registrations go here too.
      async frameFor(id) {
        const page = pageOf(id);
        if (page !== undefined) return page;
        const widget = widgetOf(id);
        if (widget !== undefined) return widget;
        tools.unregisterAll(id);
        loaded = true;
        return background.frame(id);
      },
    },
    identity: { microappOf },
    send: (frame, requestId, tool, input) => frame.send(LOBBY_TOOL_RUN, requestId, tool, input),
  });
  // Each call given a background page ends its wait on it when the call settles, however it settles, before the
  // caller has the answer. A page ended by that leaves no registration behind unless the microapp is open again.
  const runTool: ToolRunner = {
    run(id, tool, input, signal) {
      loaded = false;
      const answer = runner.run(id, tool, input, signal);
      if (!loaded) return answer;
      return answer.finally(() => {
        background.done(id);
        const running = [...background.processes().values()].includes(id);
        if (!running && pageOf(id) === undefined && widgetOf(id) === undefined) tools.unregisterAll(id);
      });
    },
  };
  // A microapp may use another's tool only with its uses:<id> switch on and the tool in its manifest's uses, both
  // read at the moment of each call.
  const tools = createToolRegistry({
    registry,
    mayUse: (callerId, id, tool) => grants.has(callerId, `uses:${id}`)
      && (registry.get(callerId)?.uses ?? []).some((u) => u.microapp === id && u.tools.includes(tool)),
    runner: runTool,
    maxResultBytes: TOOL_RESULT_MAX_BYTES,
    timeoutMs: TOOL_CALL_TIMEOUT_MS,
    waitMs: TOOL_WAIT_TIMEOUT_MS,
  });
  // "Let my agent operate Lobby" (Task 29, ADR 0021): the connector that gives a harness's own sessions the board's
  // commands and the tools of every microapp whose "Share tools with your agents" switch is on. It listens only while
  // a harness's switch is on; Lobby's start runs no harness program. A session reads the tool list when it starts, so
  // the bridge is rewritten whenever that list can change: an install, an update, a removal or that switch.
  // On Windows the bridge is a program that comes with Lobby (ADR 0106). Where it is missing, as in a Lobby run from the
  // repository without build:bridge, a switch can't be turned on and says so; one that is on can still be turned off.
  const bridgeProgram = process.platform === "win32" ? join(app.getAppPath(), "native", "bridge", "build", BRIDGE_PROGRAM_FILE) : undefined;
  const bridgePath = join(userData, bridgeProgram === undefined ? BRIDGE_FILE : BRIDGE_PROGRAM_FILE);
  const agentConnector: AgentConnector = createAgentConnector({
    dir: userData, commands, drafts, bridgeProgram,
    installers: {
      "claude-code": claudeCodeAgentInstaller({ program: () => claudeProgram(agentEnv()), env: agentEnv(), bridgePath }),
      codex: codexAgentInstaller({ program: () => codexProgram(codexEnv(), appFolders), env: codexEnv(), bridgePath }),
      cursor: mcpFileInstaller({ name: "Grok Build", file: cursorMcpPath(), entry: { type: "stdio", command: bridgePath } }),
      opencode: opencodeToolsInstaller({ configDir: opencodeConfigDir(), bridgePath }),
      antigravity: mcpFileInstaller({ name: "Antigravity", file: antigravityMcpPath(), entry: { command: bridgePath } }),
    },
    installed: (id) => sessions.installed(id),
    microapps: { registry, tools, outside: (id) => grants.has(id, "outside-tools") },
  });
  const refreshAgentTools = () => void agentConnector.refreshTools().catch(() => undefined);
  registry.onChange(refreshAgentTools);
  grants.onChange((_id, p) => {
    if (p === "outside-tools") refreshAgentTools();
  });
  void agentConnector.start().catch(() => undefined);
  closeAgent = () => agentConnector.close();
  const check = callerCheck({
    isBoard,
    microappOf,
    isSettings: (frame) => settings?.isSettings(frame) ?? false,
    isTasks: (frame) => tasksView?.isTasks(frame) ?? false,
    // The transport checks its own page: it registers its calls with a check of its own.
    isTransport: () => false,
  });

  // The board's calls: the eight commands, the list of microapps, and opening settings. Nothing that reaches
  // a harness, a setting or a permission.
  handleFor("board", BOARD_RUN, check, (_caller, name, input) => commands.run(name as string, input));
  handleFor("board", BOARD_MICROAPPS, check, () => registry.list().map((m) => {
    const entry: { id: string; name: string; site: string; hasIcon: boolean; widgetFile?: string } = { id: m.id, name: m.name, site: siteOf(m.id), hasIcon: m.icon !== undefined };
    if (m.widget) entry.widgetFile = m.widget.file;
    return entry;
  }));
  // Settings, on its first section, on Microapps, or on Microapps with one of its add dialogs open: the board
  // can ask for that page, never for anything on it.
  handleFor("board", BOARD_OPEN_SETTINGS, check, (_caller, section) => {
    settings?.open(section === "microapps" || section === "add-folder" || section === "add-git" || section === "add-artifact" ? section : undefined);
  });
  // Community (ADR 0056): the board reads the public list, which grants nothing, and asks Settings to open the review
  // of a microapp on it, by id: only a folder on the list main last read can be asked for. Adding stays Settings'.
  handleFor("board", BOARD_COMMUNITY, check, async () => {
    const list = await community.read();
    appUpdates.seen(list);
    return list;
  });
  handleFor("board", BOARD_COMMUNITY_ADD, check, (_caller, id) => {
    if (typeof id === "string" && community.appOf(id) !== undefined) settings?.open(`community:${id}`);
  });
  // What is ready on this computer (ADR 0098): looked for only while the Community tab asks, and nothing is started.
  const communityHere = createHere({ version: app.getVersion(), now: Date.now,
    chosen: () => sessions.taskAgent(),
    agent: () => agentsHere(sessions.taskAgent(), TASK_HARNESSES, {
      // The program its tasks would start, as its connector finds it; it isn't started.
      starts: async (id) => (id === "claude-code" ? (await claudeProgram(process.env)) !== null
        : (await { cursor: cursorAgent, opencode: opencodeAgent, codex, antigravity }[id]?.command() ?? null) !== null),
      installed: (id) => sessions.installed(id),
    }),
    git: () => gitHere(process.platform, () => (process.platform === "win32" ? findGit(process.env) : resolveProgram("git", process.env)),
      (path) => access(path).then(() => true, () => false)),
    gh: async () => (await gh()) !== null });
  handleFor("board", BOARD_COMMUNITY_HERE, check, () => communityHere());
  // Making an app (ADR 0104). The board gives the person's words or an app's number; which agent, which folder and what
  // is run in it are main's own. Adding one stays Settings', where the person sees what it asks for.
  handleFor("board", BOARD_MAKING, check, async (): Promise<MakingNow> => {
    const here = await communityHere();
    return { list: maker.list(), with: { agent: sessions.taskAgent(), ready: here.agent, any: here.anyAgent } };
  });
  handleFor("board", BOARD_MAKING_START, check, (_caller, words) => maker.start(words));
  handleFor("board", BOARD_MAKING_CHANGE, check, (_caller, id, words) => maker.change(id, words));
  handleFor("board", BOARD_MAKING_FIX, check, (_caller, id) => maker.fix(id));
  handleFor("board", BOARD_MAKING_RETRY, check, (_caller, id) => maker.retry(id));
  handleFor("board", BOARD_MAKING_STOP, check, (_caller, id) => maker.stop(id));
  handleFor("board", BOARD_MAKING_DELETE, check, (_caller, id) => {
    if (typeof id === "string") trials.closeAll(id);
    return maker.discard(id);
  });
  handleFor("board", BOARD_MAKING_TRY, check, (_caller, id) => {
    const made = maker.appOf(id);
    return made !== undefined && trials.open(id as string, made);
  });
  handleFor("board", BOARD_MAKING_ADD, check, (_caller, id) => {
    if (maker.folderOf(id) !== undefined) settings?.open(`making:${id as string}`);
  });
  handleFor("board", BOARD_MAKING_AGENT, check, () => settings?.open("agents"));
  // The board follows it, and the person is told when it ends while Lobby is not in front:
  // in front, the Community tab shows it.
  const news = makingNews();
  maker.onChange((list) => {
    const main = mainFrame();
    if (main && isBoard(main)) main.send(BOARD_MAKING_CHANGED, list);
    for (const m of list) if (m.state === "working") trials.closeAll(m.id);
    const said = news(list);
    if (said === undefined || quiet || current?.window.isFocused() === true || !Notification.isSupported()) return;
    const n = new Notification({ title: said.title, body: said.body });
    n.on("click", () => {
      showWindow();
      settings?.close();
      const frame = mainFrame();
      if (frame && isBoard(frame)) frame.send(BOARD_OPEN_COMMUNITY, `making:${said.id}`);
    });
    n.show();
  });
  // Docs (ADR 0061): Lobby's own README and guide, read from its own files when asked, as one Markdown text. Neither
  // call takes an argument: the board can ask for that text, or for it to go to the clipboard, and nothing else.
  const readDocs = async (): Promise<Docs> => {
    try {
      const [readme, guide] = await Promise.all([readFile(docsFile(), "utf8"), readFile(guideFile(), "utf8")]);
      return { ok: true, markdown: docsMarkdown(readme, guide) };
    } catch {
      return { ok: false };
    }
  };
  handleFor("board", BOARD_DOCS, check, readDocs);
  handleFor("board", BOARD_DOCS_COPY, check, async () => {
    const docs = await readDocs();
    if (docs.ok) clipboard.writeText(docs.markdown);
    return docs.ok;
  });
  // A request for an app no one has made (ADR 0098): the board gives at most a thousand characters, and main puts them
  // on the clipboard before Lobby's own guide.
  handleFor("board", BOARD_COMMUNITY_REQUEST, check, async (_caller, words) => {
    const docs = await readDocs();
    const text = docs.ok ? requestWithGuide(words, docs.markdown) : undefined;
    if (text !== undefined) clipboard.writeText(text);
    return text !== undefined;
  });
  // Where the board's Docs tab is, for settings' bar, as the Community tab below.
  handleFor("board", BOARD_DOCS_TAB, check, (_caller, place) => {
    const now = ownPlace(place);
    if (docsPlace === now) return;
    docsPlace = now;
    for (const cb of communityWatchers) cb();
  });
  // Where the board's Community tab is among the apps' tabs, or null when it is closed, so settings' bar shows it in
  // the same place. It is the board's own tab: main only passes this on.
  handleFor("board", BOARD_COMMUNITY_TAB, check, (_caller, place) => {
    const now = ownPlace(place);
    if (communityPlace === now) return;
    communityPlace = now;
    for (const cb of communityWatchers) cb();
  });
  // The pointer or the keyboard is on the gear: settings is made, hidden, so a click shows it at once (ADR 0030).
  handleFor("board", BOARD_PREPARE_SETTINGS, check, (_caller, on) => {
    settings?.prepare(on === true);
  });
  handleFor("board", BOARD_HOME_MENU, check, () => popHomeMenu());
  handleFor("board", BOARD_EDITING, check, (_caller, on) => { homeEditing = on === true; });
  // The menu of a tab: only a page open inside has one, so any other id shows nothing.
  handleFor("board", BOARD_SURFACE_MENU, check, (_caller, id) => {
    if (typeof id === "string") host?.popUpMenu(id);
  });
  // Home in front of the open pages: it hides them and closes nothing.
  handleFor("board", BOARD_SHOW_HOME, check, () => {
    host?.showHome();
  });
  // Cmd-click on an app in Home's list: its tab opens behind, and Home stays in front.
  handleFor("board", BOARD_OPEN_BEHIND, check, async (_caller, id) => {
    if (typeof id === "string") await host?.openBehind(id);
  });
  // A tab dragged down over the page: which half it would take, then letting go there; and the split's divider.
  // Where things sit in the window, nothing else.
  handleFor("board", BOARD_SPLIT_HOVER, check, (_caller, id, x, y) => {
    if (typeof id !== "string" || (x !== null && typeof x !== "number") || typeof y !== "number") return null;
    return host?.splitHover(id, x, y) ?? null;
  });
  handleFor("board", BOARD_SPLIT_DROP, check, (_caller, id) => {
    if (typeof id === "string") host?.splitDrop(id);
  });
  handleFor("board", BOARD_SEPARATE, check, (_caller, id) => {
    if (typeof id === "string") host?.separate(id);
  });
  handleFor("board", BOARD_SPLIT_RATIO, check, (_caller, ratio) => {
    if (typeof ratio === "number") host?.setSplitRatio(ratio);
  });
  // A tab dragged to another place: the order of the tabs, nothing else.
  handleFor("board", BOARD_MOVE_TAB, check, (_caller, id, to) => {
    if (typeof id === "string" && typeof to === "number") host?.moveTab(id, to);
  });
  // The bar's size, whether the window is full screen and the side panels' width: how the board lays out its title
  // bar and its list, nothing more.
  handleFor("board", BOARD_CHROME, check, () => ({ ...bar, fullScreen: current?.window.isFullScreen() ?? false, panelWidth: panel.get() }));
  // The side panels' width, dragged on Home. Settings reads it each time it is made; one made ahead and not yet shown
  // is told.
  handleFor("board", BOARD_PANEL_WIDTH, check, (_caller, width) => {
    const kept = panel.set(width);
    if (kept !== undefined) settings?.panelWidth(kept);
  });
  registerBoardSessionChannels({ check, ...shared });
  commands.onBoardChange((next) => {
    const main = mainFrame();
    if (main && isBoard(main)) main.send(BOARD_CHANGED, next);
  });

  // Events between microapps (ADR 0068), to every frame a microapp runs in, each frame's microapp read just before the send.
  const events = createEventBus({
    manifests: () => registry.list(),
    manifestOf: (id) => registry.get(id),
    grantedUse: (id, other) => grants.has(id, `uses:${other}`),
    frames: () => [...(mainFrame()?.frames ?? []), ...pageFrames(), ...hostPages.frames(), ...background.frames()],
    microappOf: (frame) => microappOf(frame),
    send: (frame, message) => frame.send(LOBBY_EVENT, message),
    isJson,
    now: () => Date.now(),
  });

  // Notifications and wakes (ADR 0068). A click on a notification opens the microapp's page, as its own click would.
  const notifier = createNotifier({
    allowed: (id) => grants.has(id, "notifications"),
    nameOf: (id) => registry.get(id)?.name,
    show: ({ title, subtitle, body, onClick }) => {
      if (!Notification.isSupported()) return;
      const n = new Notification({ title, subtitle, body, silent: false });
      n.on("click", onClick);
      n.show();
    },
    openPage: (id) => {
      if (registry.get(id)?.page !== undefined) void commands.run("open_microapp", { id, where: "inside" });
    },
    now: () => Date.now(),
  });
  const waker = createWaker({
    list: () => registry.list().flatMap((m) => (m.wake ? [{ id: m.id, every: m.wake.every }] : [])),
    allowed: (id) => grants.has(id, "background") && !removing(id),
    openFrames: (id) => [widgetOf(id), pageOf(id)].filter((f): f is WebFrameMain => f !== undefined),
    keep: (id) => background.keep(id),
    release: (id) => background.release(id),
    keptFrame: (id) => background.frames().find((f) => background.microappOf(f) === id),
    channel: LOBBY_WAKE,
    now: () => Date.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
  });
  setInterval(() => waker.tick(), 60_000).unref();

  // Preview windows for a declared local port (ADR 0068), in a session of their own that keeps nothing on disk. They
  // close when the local switch goes off or the microapp is removed.
  const previews = createPreviews({
    allowed: (id, port) => isLocalPort(port) && registry.get(id)?.local?.includes(port) === true && grants.has(id, "local"),
    nameOf: (id) => registry.get(id)?.name ?? id,
    makeWindow: ({ title, partition }) => new BrowserWindow({
      width: 1100, height: 760, title, show: true,
      webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true },
    }),
  });
  grants.onChange((id, p, on) => {
    if (p === "local" && !on) previews.closeAll(id);
  });
  imports.onRemove(async (id) => previews.closeAll(id));

  // Speech turned into text and back (ADR 0090). The program is Lobby's own 74 KB lobby-speech; Moonshine's library,
  // the model and the voice are components (ADR 0091), downloaded only on the person's yes and kept in components/.
  // The library is built for Apple silicon and macOS 15: elsewhere a microapp is told speech is unavailable.
  const speechProgram = join(app.getAppPath(), "native/speech/build/lobby-speech");
  const speechRuns = process.platform === "darwin" && process.arch === "arm64" && Number(process.getSystemVersion().split(".")[0]) >= 15
    && existsSync(speechProgram);
  const mb = (bytes: number) => `${bytes < 100e6 ? (bytes / 1e6).toFixed(1) : Math.round(bytes / 1e6)} MB`;
  let speech: ReturnType<typeof createSpeech> | undefined;
  let voice: ReturnType<typeof createVoice> | undefined;
  const components = createComponents({
    root: join(userData, "components"),
    runs: speechRuns,
    program: speechRuns ? speechProgram : undefined,
    has: (path) => existsSync(path),
    download: (url, dest, expect, onBytes) => downloadChecked(url, dest, expect, onBytes),
    unpack, sha256: sha256Of, sizeOf, copyProgram, mark: markFile, remove: removeAll,
    // Lobby's sheet, over the window the click came from: in as few words as it takes, what it costs, that it stays on
    // this Mac, who made it, and that it can be undone.
    ask: async (asker, about) => {
      const name = registry.get(asker)?.name ?? "A microapp";
      const window = BrowserWindow.getFocusedWindow() ?? current?.window;
      const options = {
        type: "none" as const,
        message: `${name} needs ${about.name}`,
        detail: [
          `${mb(about.download)} download. Uses ${about.memory} of memory while running.`,
          `${about.note ? `${about.note} ` : ""}${about.by} Delete anytime in Settings.`,
        ].join("\n\n"),
        buttons: ["Download", "Not now"], defaultId: 0, cancelId: 1,
      };
      const r = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options);
      return r.response === 0;
    },
    unload: (id: ComponentId, reason) => { if (id === "speech") speech?.unload(reason); else voice?.unload(reason); },
    join,
  });
  void components.start();
  const partOf = (id: ComponentId) => ({
    ready: () => components.ready(id),
    progress: () => components.progress(id),
    get: (asker: string) => components.get(id, asker),
  });
  speech = createSpeech({
    allowed: (id) => grants.has(id, "speech") && !removing(id),
    program: () => components.program(),
    modelDir: components.dir("speech"),
    part: partOf("speech"),
    start: startSpeechProcess,
    now: () => Date.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (timer) => clearTimeout(timer as NodeJS.Timeout),
  });
  // And text into speech, by the same program in its speaking mode, with the voice as its own component.
  voice = createVoice({
    allowed: (id) => grants.has(id, "speech") && !removing(id),
    program: () => components.program(),
    voiceDir: components.dir("voice"),
    part: partOf("voice"),
    start: startSpeechProcess,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (timer) => clearTimeout(timer as NodeJS.Timeout),
  });
  grants.onChange((id, p, on) => {
    if (p !== "speech" || on) return;
    speech.closeAll(id, "Speech to text was switched off.");
    voice.hush(id);
  });
  imports.onRemove(async (id) => { speech.closeAll(id); voice.hush(id); });
  app.on("will-quit", () => { speech.stop(); voice.stop(); });

  // One mouse and keyboard for several computers (ADR 0095), while any microapp holds the desk switch. Both pairing
  // dialogs are Lobby's own, so no microapp sees a code.
  const { desk, openAccess } = createDeskHere({
    userData, appPath: app.getAppPath(),
    // The end-to-end tests' own port and stand-in for the program, never in a packaged Lobby.
    ...(!app.isPackaged && process.env.LOBBY_DESK_PROGRAM ? { program: process.env.LOBBY_DESK_PROGRAM } : {}),
    ...(!app.isPackaged && process.env.LOBBY_DESK_PORT ? { port: Number(process.env.LOBBY_DESK_PORT) } : {}),
    allowed: () => registry.list().some((m) => grants.has(m.id, "desk") && !removing(m.id)),
    showCode: async (details, over) => askInWindow?.deskCode(details, over),
    askJoin: async (details) => askInWindow?.deskJoin(details) ?? "cancel",
  });
  grants.onChange((_id, p) => { if (p === "desk") desk.allowedChanged(); });
  imports.onRemove(async () => desk.allowedChanged());
  app.on("will-quit", () => desk.stop());
  desk.allowedChanged();                                       // goes on where it was when Lobby last quit

  startLibrary({
    check, grants, sessions, events, notifier, previews, speech, voice,
    desk: { service: desk, nameOf: (id) => shown(registry.get(id)?.name ?? "the same microapp"), openAccess },
    identity: { microappOf },
    widgets: () => [...(mainFrame()?.frames ?? []), ...pageFrames(), ...hostPages.frames(), ...background.frames()],
    // Where a frame runs (ADR 0068), so a page loaded unseen can tell it is not the one the person sees.
    surfaceOf: (frame) => hostPages.microappOf(frame) !== undefined ? "host"
      : background.microappOf(frame) !== undefined ? "background"
      : identity.microappOf(frame) !== undefined ? "widget" : "page",
    openSettings: () => settings?.open(),
    openPage: async (id) => registry.get(id)?.page !== undefined && (await commands.run("open_microapp", { id, where: "inside" })).ok,
    showFolder: (path) => showFolder(path, shell),
    // Over the window the click came from, which is the focused one; the main window if none is.
    chooseFolder: () => {
      const window = BrowserWindow.getFocusedWindow() ?? current?.window;
      return chooseFolder(() => window
        ? dialog.showOpenDialog(window, { properties: ["openDirectory", "createDirectory"] })
        : dialog.showOpenDialog({ properties: ["openDirectory", "createDirectory"] }));
    },
    openLink: (url) => openLink(url, (href) => shell.openExternal(href)),
    state,
    // Files in a folder the person picked (ADR 0094). A deleted file goes to the system's Trash, never away for good.
    folderFiles: folderFiles({ folders, manifestOf: (id) => registry.get(id), trashItem: (path) => shell.trashItem(path) }),
    // Lobby's folder dialog for a declared folder, over the window the click came from, naming the microapp and the
    // folder's purpose (the author's words, shown as theirs). A folder picked replaces any picked before.
    pickFolder: async (id, index) => {
      const m = registry.get(id);
      const ask = m?.folders?.[index];
      if (!m || !ask) return { ok: false, reason: "That microapp does not declare that folder." };
      const window = BrowserWindow.getFocusedWindow() ?? current?.window;
      const options = {
        title: `Choose a folder for ${m.name}`,
        message: `${m.name} asks for a folder${ask.write ? " it can change" : " to read"}. It says: ${ask.purpose}`,
        buttonLabel: "Choose",
        properties: ["openDirectory", "createDirectory"] as ("openDirectory" | "createDirectory")[],
      };
      const { canceled, filePaths } = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
      if (canceled || !filePaths[0]) return { ok: false, reason: "No folder was picked." };
      return folders.choose(id, index, filePaths[0]);
    },
    agent,
    commands: directCommands,
    projects,
    servers,
    manifestOf: (id) => registry.get(id),
    askPermission: async (id, names) => {
      const m = registry.get(id);
      return m === undefined ? "dont-allow" : askForPermissions(m, names, (other) => registry.get(other));
    },
    openMicroappSettings: (id) => settings?.open(`microapp:${id}`),
    tools: {
      registry: tools,
      servesTools: (frame, id) => {
        const widget = widgetOf(id);
        return (widget !== undefined && widget.frameTreeNodeId === frame.frameTreeNodeId && widget.frameToken === frame.frameToken)
          || host?.microappOf(frame) === id || background.microappOf(frame) === id;
      },
      registered: (frame) => background.registered(frame),
      reply: (from, requestId, outcome) => runner.reply(from, requestId, outcome),
    },
    shared: {
      sessions: sharedSessions, settings: sessionSettings, hostPages, background, removing, installOf,
      ask: (id, needs) => askToOpen(registry.get(id)?.name ?? id, needs),
      // Lobby's join box (ADR 0062): its text is read and joined here, and an invitation whose microapp needs a review
      // goes to the join page as a link's would.
      join: (id) => joinFromPage(id, {
        name: (microapp) => { const m = registry.get(microapp); return m && !removing(microapp) ? shown(m.name) : undefined; },
        ask: (details) => (askInWindow ? askInWindow.join(details) : Promise.resolve("cancel" as const)),
        savedName: () => sessionSettings.name(),
        prepare: shared.prepare,
        discard: (token) => imports.discard(token),
        join: async (invitation, name) => {
          const joined = await sharedSessions.join(invitation, name);
          return joined.ok ? { ok: true } : joined;
        },
        review: (text) => void links.take(text),
        allowLoopback,
      }),
    },
  });
  handleHostCalls(check, hostPages);

  // A microapp's outside addresses: the domains it declared that are switched on now, and nothing else.
  const domainsOf = (id: string) => (registry.get(id)?.network ?? []).filter((host) => grants.has(id, `domain:${host}`));
  protocol.handle(SCHEME, handler({ registry, pagesDir: join(__dirname, "../renderer"), designDir: designDir(), domainsOf,
    peersOf: (id) => grants.has(id, "peer-connections"),
    stagedIcon: (token) => imports.stagedIcon(token), communityImage: (id, kind) => community.image(id, kind),
    makingIcon: (id) => maker.iconOf(id), makingPicture: (id) => maker.pictureOf(id) }));
  // The second guard, asked on every request of the one session the window and its pages share. Every outside
  // name it lets through is looked up with the session's own resolver, the one its connection will use.
  const cancels = networkGuard({
    microappOf,
    domainsOf,
    resolve: async (name) => (await session.defaultSession.resolveHost(name)).endpoints.map((e) => e.address),
  });
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    // Answered on every path: a request left unanswered would hang, and one the guard failed on is cancelled.
    void cancels(details).then((cancel) => callback({ cancel }), () => callback({ cancel: true }));
  });
  // The Privacy page's calls (widget board plan Task 113). The backups are the ones the installers write beside the
  // harnesses' hook files and MCP files; Finder is reached only here.
  const privacy = createPrivacy({
    dir: userData, sessions, today,
    backups: () => [claudeSettingsPath(), codexHooksPath(), cursorHooksPath(), cursorMcpPath(), antigravityHooksPath(), antigravityMcpPath()].map((file) => `${file}.lobby-backup`),
    finder: { reveal: (p) => shell.showItemInFolder(p), open: (d) => void shell.openPath(d) },
  });
  // Lobby's own updates (ADR 0071, ADR 0079). Only a signed release in Applications, or on Windows a Lobby its installer
  // put in place, names the feed and checks; any other build says why on the Updates page.
  const updates = createUpdates({
    dir: userData, version: app.getVersion(), platform: process.platform, arch: process.arch, now: () => Date.now(),
    unavailable: () => whyCannotUpdate({
      isPackaged: app.isPackaged, platform: process.platform,
      inApplications: () => app.isInApplicationsFolder(),
      installed: () => updateExeOf(process.execPath, existsSync) !== undefined,
      signature: () => new Promise((resolveSignature, reject) => {
        const bundle = appBundleOf(process.execPath);
        if (bundle === undefined) return reject(new Error("Not an app bundle"));
        // codesign describes a signature on stderr; it exits non-zero for an app that is not signed at all.
        execFile("/usr/bin/codesign", ["-dv", "--verbose=2", "--", bundle], { timeout: 10_000 }, (error, _out, err) =>
          error ? reject(error) : resolveSignature(String(err)));
      }),
    }),
    updater: {
      setFeed: (url) => autoUpdater.setFeedURL({ url }),
      check: () => autoUpdater.checkForUpdates(),
      install: () => autoUpdater.quitAndInstall(),
      listen: (events) => {
        autoUpdater.on("checking-for-update", () => events.checking());
        autoUpdater.on("update-available", () => events.available());
        autoUpdater.on("update-not-available", () => events.notAvailable());
        autoUpdater.on("update-downloaded", (_event, notes, name) => events.downloaded(String(name ?? "").replace(/^v/, ""), String(notes ?? "")));
        autoUpdater.on("error", () => events.error());
      },
    },
    // A packaged build that can't update itself reads GitHub's list of releases, with no login (ADR 0074).
    releases: async () => {
      const response = await net.fetch(RELEASES_API_URL, { headers: { Accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw new Error("No list of releases");
      return response.json() as Promise<unknown>;
    },
    timers: {
      after: (ms, fn) => setTimeout(fn, ms),
      every: (ms, fn) => setInterval(fn, ms),
      clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    },
  });
  void updates.start();
  automaticChecks = () => updates.state().automatic;
  appUpdates.start();
  // The board's bar says when Lobby or an installed microapp has an update (ADR 0074). The board gets what to show and
  // can ask for one page of settings: Updates, or the page of a microapp on that list. It can't update anything itself.
  const updateNotice = (): UpdateNotice => {
    const { phase } = updates.state();
    const lobby = phase.kind === "ready" ? { version: phase.version, action: "restart" as const }
      : phase.kind === "unavailable" && phase.newer !== undefined ? { version: phase.newer, action: "download" as const } : undefined;
    return { ...(lobby === undefined ? {} : { lobby }), apps: appUpdates.list().map(({ id, name, to }) => ({ id, name, to })) };
  };
  const pushNotice = () => {
    const main = mainFrame();
    if (main && isBoard(main)) main.send(BOARD_UPDATES_CHANGED, updateNotice());
  };
  updates.onChange(pushNotice);
  appUpdates.onChange(pushNotice);
  handleFor("board", BOARD_UPDATES, check, () => updateNotice());
  handleFor("board", BOARD_OPEN_UPDATE, check, (_caller, which) => {
    if (which === "lobby") return settings?.open("updates");
    if (typeof which === "string" && appUpdates.updateOf(which) !== undefined) return settings?.open(`microapp:${which}`);
    settings?.open("microapps");
  });
  // The system's folder dialog, opened here: a page never names a folder it was not given by the person.
  const chooseFolderIn = (window: BrowserWindow) => async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(window, { properties: ["openDirectory"] });
    return canceled ? null : filePaths[0] ?? null;
  };
  const chooseArtifactIn = (window: BrowserWindow) => async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(window, { properties: ["openFile"],
      filters: [{ name: "Claude artifact", extensions: ["html", "htm", "jsx", "tsx"] }] });
    return canceled ? null : filePaths[0] ?? null;
  };
  const settingsFor = (window: BrowserWindow) => createSettingsView({
    window, sessions, microapps: microappSettings, launcher: lobbyCommand, dir: userData, today, shared, general, privacy,
    components: { ...components, showFolder: async () => { const folder = join(userData, "components"); await mkdir(folder, { recursive: true }); await shell.openPath(folder); } },
    making: {
      stage: (id) => {
        const folder = maker.folderOf(id);
        if (folder === undefined) throw new Error("There is no such app.");
        const draft = `${id}-${randomBytes(8).toString("hex")}`;
        reviewed.set(draft, id);
        return imports.stageFolder(folder, { kind: "draft", draft });
      },
      app: (id) => {
        const m = maker.appOf(id);
        return m === undefined ? null : { name: m.name, icon: m.icon !== undefined };
      },
    },
    agent: agentConnector,
    taskChoices: agentTaskChoices,
    openAgentPage: (id) => {
      const page = AGENT_PAGES[id];
      if (page !== undefined) void openLink(`https://${page}`, (href) => shell.openExternal(href));
    },
    updates: { ...updates, openReleases: () => void shell.openExternal(RELEASES_URL) },
    openCommunity: (view) => {
      const main = mainFrame();
      if (main && isBoard(main)) main.send(BOARD_OPEN_COMMUNITY, view);
    },
    community: { appOf: (id) => community.appOf(id), place: () => communityPlace },
    docs: {
      place: () => docsPlace,
      show: (open) => {
        const main = mainFrame();
        if (main && isBoard(main)) main.send(BOARD_OPEN_DOCS, open);
      },
    },
    showHome: () => {
      const main = mainFrame();
      if (main && isBoard(main)) main.send(BOARD_GO_HOME);
      else host?.showHome();
    },
    chrome: () => ({ ...bar, panelWidth: panel.get() }),
    // Settings' sidebar dragged: the same width for Home's list, which is under settings and follows it at once.
    setPanelWidth: (width) => {
      if (panel.set(width) === undefined) return;
      const main = mainFrame();
      if (main && isBoard(main)) main.send(BOARD_PANEL_WIDTH_CHANGED, panel.get());
    },
    tabs: {
      current: () => host?.current() ?? { tabs: [], front: null },
      // The Community tab opening or closing changes settings' bar as an app's tab does.
      onChange: (cb) => {
        const own = host;
        const stop = own?.onChange(cb) ?? (() => {});
        communityWatchers.add(cb);
        return () => {
          stop();
          communityWatchers.delete(cb);
        };
      },
      open: async (id) => { await commands.run("open_microapp", { id, where: "inside" }); },
      close: (id) => void commands.run("close_microapp", { id }),
      separate: (id) => host?.separate(id),
    },
    chooseFolder: chooseFolderIn(window), chooseArtifact: chooseArtifactIn(window), stopArtifactLink: () => artifactWait.abort(),
    usage: () => usageByMicroapp(app.getAppMetrics(), processIds(identity.processes(), host?.processes() ?? new Map(), background.processes(), hostPages.processes())),
    quiet,
  });
  const tasksFor = (window: BrowserWindow) => createTasksView({ window, tasks, feed: asks, chrome: () => bar, quiet });
  // A new ask brings the task view up, since nothing else in Lobby opens it for a microapp's task: the person answers
  // it there.
  let asked = new Set<string>();
  asks.onChange((pending) => {
    const fresh = pending.some((a) => !asked.has(a.id));
    asked = new Set(pending.map((a) => a.id));
    if (fresh) tasksView?.open();
  });
  createWindow(identity, registry, commands, settingsFor, tasksFor, tools, grants);
  // Decision 22: the board loads again when a microapp is installed or removed, so its policy lists the sites of now.
  reloadBoardOnChange(registry, { reload: reloadBoard });
  const hook = testInstall(app.isPackaged, process.env, registry);
  if (hook) (globalThis as { lobbyE2eInstalled?: typeof hook }).lobbyE2eInstalled = hook;
  const toolsHook = testTools(app.isPackaged, process.env, tools);
  if (toolsHook) (globalThis as { lobbyE2eTools?: typeof toolsHook }).lobbyE2eTools = toolsHook;
  const hostHook = testHost(app.isPackaged, process.env, hostPages);
  if (hostHook) (globalThis as { lobbyE2eHost?: typeof hostHook }).lobbyE2eHost = hostHook;
  if (transportHook) (globalThis as { lobbyE2eTransport?: typeof transportHook }).lobbyE2eTransport = transportHook;
  const sessionsHook = testSessions(app.isPackaged, process.env, sharedSessions);
  if (sessionsHook) (globalThis as { lobbyE2eSessions?: typeof sessionsHook }).lobbyE2eSessions = sessionsHook;

  // Lobby's window comes forward for a link or a second start, made again if none is open. Only a packaged app asks
  // macOS to open lobby: links with it. The links held until now are taken.
  showWindow = () => {
    if (current === undefined) {
      createWindow(identity, registry, commands, settingsFor, tasksFor, tools, grants);
      return;
    }
    if (current.window.isMinimized()) current.window.restore();
    // In the end-to-end tests' quiet mode it is shown without taking focus.
    if (quiet) {
      current.window.showInactive();
      return;
    }
    current.window.show();
    current.window.focus();
  };
  registerForLinks(app);
  const held = heldLinks ?? [];
  heldLinks = undefined;
  for (const url of held) links.take(url);

  app.on("activate", () => {
    // On macOS closing the window never quits Lobby: it keeps running in the Dock, and in the menu bar too with Keep in
    // the menu bar on (the product owner, 2026-12-07). Clicking the Dock icon opens the window again.
    if (current === undefined) createWindow(identity, registry, commands, settingsFor, tasksFor, tools, grants);
  });
}

const startCheckMode = () => runCheckMode({
  folder: process.argv[checkAt + 1] ?? "", preload: join(__dirname, "../preload/lobby.js"), pagesDir: join(__dirname, "../renderer"),
  designDir: designDir(), waitMs: CHECK_WAIT_MS, quietMs: CHECK_QUIET_MS, maxNames: CHECK_MAX_NAMES,
});

// Opened from the Finder, a packaged Lobby has launchd's bare environment: before anything starts a program, it takes
// PATH, LANG, the proxy and certificate settings and the harnesses' folders from the person's login shell (ADR 0067).
// A run from a terminal already has them; a test hands its own.
// Windows has no login shell to ask: a program started from the Start menu already has the person's PATH.
// terminalPath is the PATH a terminal of theirs has, before Lobby adds the usual install folders to its own.
let terminalPath = process.env.PATH ?? "";
const shellReady = app.isPackaged && !checking && first && process.platform !== "win32" && process.env.SHELL
  ? readShellEnv(process.env.SHELL, process.env, SHELL_ENV_TIMEOUT_MS)
    .then((got) => {
      terminalPath = got.PATH ?? terminalPath;
      Object.assign(process.env, withShellEnv(process.env, got, homedir(), Intl.DateTimeFormat().resolvedOptions().locale));
    })
    .catch(() => undefined)
  : Promise.resolve();

app.whenReady().then(async () => {
  await shellReady;
  // A quiet app is an accessory since module load (keepInBackground above), so no window opened below takes the front.
  // And every window it opens is see-through and lets the person's clicks pass to what is under it: a test drives its
  // pages directly, so it needs them shown, never seen. (Shown, not hidden, so pages stay "visible" and unthrottled.)
  if (quiet) app.on("browser-window-created", (_event, win) => { win.setOpacity(0); win.setIgnoreMouseEvents(true); });
  // Run from a clone, the Dock would show Electron's icon; a packaged build carries Lobby's in the bundle instead.
  if (!app.isPackaged && !quiet) app.dock?.setIcon(join(__dirname, "../../icon/dock.png"));
  return checking ? startCheckMode() : start();
}).catch((error: unknown) => {
  process.stderr.write(`lobby: could not start: ${(error as Error).message}\n`);
  app.quit();
});

// Quit when all windows are closed, except on macOS, where apps stay open until Cmd + Q, and with Keep in the menu bar
// on, where Lobby stays in the menu bar.
app.on("window-all-closed", () => {
  if (!checking && process.platform !== "darwin" && !inMenuBar()) {
    app.quit();
  }
});
