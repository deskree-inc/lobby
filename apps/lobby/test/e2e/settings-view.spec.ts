import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { MARKER } from "../../src/main/launcher";
import { launchLobby } from "./launch-lobby";
import { BIN, passThrough, startRelay } from "./two-lobbys";

// Every test gets temp folders of its own: the profile, a copy of the fixture microapps, and a Claude Code
// settings path. A restart launches again on the same folders. Nothing here reads or writes a real one. The
// settings view is reached from the main process through Electron's own API, by its contents' address.
const fixtures = path.join(__dirname, "../fixtures/microapps");
const SETTINGS_URL = "lobby-app://settings/";
const FIRST_FEED = { timeout: 15_000 }; // the first state() can spend up to 5 s looking up the claude program
const NAMES = ["agentConnect", "agentDisconnect", "agentPlan", "agentStatus", "approveImport", "checkForUpdate", "chooseArtifact", "chooseFolderFor", "chooseFolderToImport", "chrome", "close", "closeDocs", "closeTab",
  "communityApp", "communityPlace", "components", "discardImport", "docsPlace", "forgetAlwaysRun", "general", "harnessConnect", "harnessDisconnect", "harnessPlan", "harnessStatus", "home",
  "importArtifactLink", "importDroppedArtifact", "importDroppedFolder", "importGit", "installLauncher", "launcherStatus", "makingApp", "microapps", "onCommunityAdd", "onFullScreen",
  "onHarnessStatus", "onJoinStep", "onMakingAdd", "onMicroappsChange", "onPanelWidth", "onShown", "onTabs", "onUpdatesChange", "openAgentPage", "openCommunity", "openDocs", "openTab", "openedDays", "privacy", "ready", "removeLauncher",
  "removeMicroapp", "separate", "sessions", "setCap", "setGeneral", "setPanelWidth", "setPermission", "setTaskAgent", "setTaskChoice", "setTaskModel", "stageMaking", "stopArtifactLink",
  "tabs", "taskAgent", "taskChoices", "taskModel", "updateAll", "updateAllState", "updates", "usage"];
// window.lobbySettings.sessions's keys (stage 4 Task 93).
const SESSION_NAMES = ["checkRelay", "copyInvitation", "join", "joinPending", "leave", "list", "pendingInvitation", "readInvitation", "remove",
  "setSettings", "settings"];
// window.lobbySettings.privacy's keys (Task 113).
const PRIVACY_NAMES = ["backups", "clearOpens", "clearSessions", "showBackups", "showFolder"];
const POLICY = "default-src 'none'; script-src lobby-app://settings; style-src lobby-app://settings; img-src lobby-app://settings; font-src lobby-app://settings; connect-src lobby-app://settings; frame-src 'none'; form-action 'none'; base-uri 'none'";

let temps: string[] = [];
let userData: string;
let microapps: string;
let claudeSettings: string;
let app: ElectronApplication | undefined;
// What a test with a relay started, stopped after the app (stage 4 Task 115).
let stops: (() => Promise<void> | void)[] = [];

const temp = (prefix: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
};

test.beforeEach(() => {
  userData = temp("lobby-e2e-");
  microapps = path.join(temp("lobby-e2e-microapps-"), "microapps");
  fs.cpSync(fixtures, microapps, { recursive: true });
  claudeSettings = path.join(temp("lobby-e2e-claude-"), "settings.json");
  fs.writeFileSync(path.join(userData, "board.json"), JSON.stringify({ widgets: [{ id: "sessions-probe", size: "medium" }] }));
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  for (const stop of stops) await stop();
  stops = [];
  // Removed only after the app has exited: Chromium writes the profile during its own shutdown.
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps = [];
});

// extra adds environment values; colorScheme null lets the pages follow Lobby's own theme, which Playwright otherwise
// holds at light.
async function launch(extra: Record<string, string> = {}, options: { colorScheme?: null } = {}): Promise<Page> {
  app = await launchLobby({
    args: ["."],
    env: { ...process.env, LOBBY_USER_DATA: userData, LOBBY_MICROAPPS_DIR: microapps, LOBBY_CLAUDE_SETTINGS: claudeSettings, ...extra },
    ...options,
  });
  return app.firstWindow();
}

async function restart(): Promise<Page> {
  await app?.close();
  app = undefined;
  return launch();
}

const widget = (page: Page, id: string) => page.frameLocator(`iframe[data-microapp="${id}"]`);

async function firstFeed(page: Page, granted = true): Promise<void> {
  await expect(widget(page, "sessions-probe").getByText(`granted: ${granted};`)).toBeVisible(FIRST_FEED);
}

async function probeFrame(page: Page) {
  const frame = await (await page.locator('iframe[data-microapp="sessions-probe"]').elementHandle())?.contentFrame();
  if (!frame) throw new Error("no frame for sessions-probe");
  return frame;
}

async function ingestUrl(): Promise<string> {
  const conf = path.join(userData, "ingest-claude-code.conf");
  await expect.poll(() => (fs.existsSync(conf) ? fs.readFileSync(conf, "utf8") : ""), FIRST_FEED).toMatch(/^url = "http/);
  return /"(.*)"/.exec(fs.readFileSync(conf, "utf8"))![1]!;
}

async function postHook(sessionId: string): Promise<void> {
  const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, "../fixtures/claude-code/hooks/PermissionRequest.json"), "utf8"));
  const response = await fetch(await ingestUrl(), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...fixture, session_id: sessionId }),
  });
  expect(response.status).toBe(200);
}

// The id of the contents on the settings site, or undefined when there is none.
const settingsId = () => app!.evaluate(({ webContents }, url) =>
  webContents.getAllWebContents().find((w) => w.getURL().startsWith(url))?.id, SETTINGS_URL);

// Runs code in the settings view's page; a promise it gives is awaited there.
const inView = <T>(id: number, code: string): Promise<T> => app!.evaluate(({ webContents }, [wcId, js]) => {
  const contents = webContents.fromId(wcId as number);
  if (!contents) throw new Error("the settings view is gone");
  return contents.executeJavaScript(js as string);
}, [id, code] as const) as Promise<T>;

type Outcome = { ok: true; value: unknown } | { ok: false; error: string };

// One window.lobbySettings call, its rejection kept as a value.
const settings = (id: number, call: string): Promise<Outcome> => inView<Outcome>(id,
  `Promise.resolve().then(() => window.lobbySettings.${call}).then((value) => ({ ok: true, value }), (e) => ({ ok: false, error: String(e) }))`);

async function value<T>(id: number, call: string): Promise<T> {
  const outcome = await settings(id, call);
  if (!outcome.ok) throw new Error(`${call} rejected: ${outcome.error}`);
  return outcome.value as T;
}

// The view is ready once its page holds window.lobbySettings.
async function ready(): Promise<number> {
  let id: number | undefined;
  await expect.poll(async () => {
    id = await settingsId();
    if (id === undefined) return "none";
    return inView<string>(id, "typeof window.lobbySettings").catch(() => "loading");
  }, FIRST_FEED).toBe("object");
  return id!;
}

async function openFromBoard(page: Page): Promise<number> {
  await page.evaluate(() => (window as unknown as { lobbyBoard: { openSettings(): void } }).lobbyBoard.openSettings());
  return ready();
}

const bytes = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file) : null);

function localDate(daysAgo: number): string {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

test("openSettings from the board shows the view over the whole window, and Close destroys it: its process is gone", async () => {
  const page = await launch();
  // Messages of every contents made from here on, the settings view's among them, kept in the main process.
  await app!.evaluate(({ app: electronApp }) => {
    const seen: string[] = [];
    (globalThis as unknown as { settingsConsole: string[] }).settingsConsole = seen;
    electronApp.on("web-contents-created", (_event, contents) => {
      contents.on("console-message", (details) => { seen.push(String((details as unknown as { message?: string }).message)); });
    });
  });
  const id = await openFromBoard(page);

  const placed = await app!.evaluate(({ BrowserWindow }, wcId) => {
    const win = BrowserWindow.getAllWindows()[0]!;
    const view = win.contentView.children.find((v) => (v as { webContents?: { id: number } }).webContents?.id === wcId);
    return { bounds: view?.getBounds(), size: win.getContentSize() };
  }, id);
  expect(placed.bounds).toEqual({ x: 0, y: 0, width: placed.size[0], height: placed.size[1] });

  // The page: the gear pressed in place of a Settings tab, its sidebar, and the design tokens from its own site.
  await expect.poll(() => inView<string>(id, "document.querySelector('.s-side')?.innerText ?? ''")).toMatch(/^General\s+Agents\s+Microapps\s+Components\s+Relay\s+Privacy\s+Updates$/);
  expect(await inView(id, "document.querySelector('.c-tab.on')")).toBeNull();
  expect(await inView(id, "document.querySelector('button.settings.on').getAttribute('aria-label')")).toBe("Settings");
  expect(await inView(id, "location.href")).toBe(SETTINGS_URL);
  expect(await inView(id, `getComputedStyle(document.documentElement).getPropertyValue("--lobby-space-16").trim()`)).toBe("16px");
  // The default session's refusals hold for the view too.
  expect(await inView(id, `navigator.mediaDevices.getUserMedia({ audio: true }).then(() => "granted", (e) => e.name)`)).toBe("NotAllowedError");
  // The collector sees the view's own messages, so an empty filter below means none of those were logged.
  await inView(id, `console.log("settings-console-probe"); true`);
  await expect.poll(() => app!.evaluate(() => (globalThis as unknown as { settingsConsole: string[] }).settingsConsole))
    .toContain("settings-console-probe");
  const messages = await app!.evaluate(() => (globalThis as unknown as { settingsConsole: string[] }).settingsConsole);
  expect(messages.filter((m) => /Content Security Policy|Refused to/i.test(m))).toEqual([]);

  const pid = await app!.evaluate(({ webContents }, wcId) => webContents.fromId(wcId)!.getOSProcessId(), id);
  expect(pid).toBeGreaterThan(0);
  // Pressing the gear again keeps settings open; Home closes it.
  await inView(id, `document.querySelector("button.settings.on").click(); true`);
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(await settingsId()).toBe(id);
  await inView(id, `document.querySelector(".c-tab.home").click(); true`);
  await expect.poll(() => {
    try {
      process.kill(pid, 0);
      return "running";
    } catch (error) {
      return (error as NodeJS.ErrnoException).code;
    }
  }, { timeout: 10_000 }).toBe("ESRCH");
  expect(await settingsId()).toBeUndefined();
  expect(await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.contentView.children.length)).toBe(0);
});

test("the settings site serves its own page under its own policy, and neither site serves the other's page", async () => {
  await launch();
  const fetched = await app!.evaluate(async ({ net }) => {
    const get = async (url: string) => {
      const r = await net.fetch(url);
      return { status: r.status, policy: r.headers.get("content-security-policy"), text: r.status === 200 ? await r.text() : "" };
    };
    return {
      settings: await get("lobby-app://settings/"),
      board: await get("lobby-app://board/"),
      tokens: await get("lobby-app://settings/_lobby/tokens.css"),
      boardOnSettings: await get("lobby-app://settings/board/index.html"),
      settingsOnBoard: await get("lobby-app://board/settings/index.html"),
      settingsFileOnSettings: await get("lobby-app://settings/settings/index.html"),
      icons: await get("lobby-app://settings/_icons/sessions-probe"),
    };
  });
  expect(fetched.settings.status).toBe(200);
  expect(fetched.settings.policy).toBe(POLICY);
  expect(fetched.settings.text).toContain('class="x-side s-side"');
  expect(fetched.board.text).toContain('x-bar');
  expect(fetched.board.policy).not.toContain("lobby-app://settings");
  expect(fetched.tokens.status).toBe(200);
  expect(fetched.tokens.policy).toBe(POLICY);
  for (const other of [fetched.boardOnSettings, fetched.settingsOnBoard, fetched.settingsFileOnSettings]) {
    expect(other.status).toBe(404);
  }
  // An installed microapp's icon, which settings shows beside its name, under the settings site's own policy.
  expect(fetched.icons.status).toBe(200);
  expect(fetched.icons.policy).toBe(POLICY);
});

test("a widget's openSettings shows the view and does nothing else", async () => {
  const page = await launch();
  await firstFeed(page);
  await ingestUrl();
  const files = ["grants.json", "config.json", "board.json"].map((name) => path.join(userData, name)).concat(claudeSettings);
  const before = files.map(bytes);
  expect(await settingsId()).toBeUndefined();

  const frame = await probeFrame(page);
  expect(await frame.evaluate(() => (window as unknown as { lobby: { openSettings(): Promise<unknown> } }).lobby.openSettings())).toBeUndefined();
  await ready();
  expect(files.map(bytes)).toEqual(before);
});

test("window.lobbySettings is undefined in the board's frame and in a widget's frame, and the settings view has neither lobbyBoard nor lobby", async () => {
  const page = await launch();
  await firstFeed(page);
  expect(await page.evaluate(() => typeof (window as unknown as { lobbySettings?: unknown }).lobbySettings)).toBe("undefined");
  expect(await (await probeFrame(page)).evaluate(() => typeof (window as unknown as { lobbySettings?: unknown }).lobbySettings)).toBe("undefined");
  const id = await openFromBoard(page);
  expect(await inView(id, "typeof window.lobbyBoard")).toBe("undefined");
  expect(await inView(id, "typeof window.lobby")).toBe("undefined");
  expect(await inView(id, "Object.keys(window.lobbySettings).sort()")).toEqual(NAMES);
  expect(await inView(id, "Object.keys(window.lobbySettings.sessions).sort()")).toEqual(SESSION_NAMES);
  expect(await inView(id, "Object.keys(window.lobbySettings.privacy).sort()")).toEqual(PRIVACY_NAMES);
});

test("the board's globals and window.lobby hold none of the new calls", async () => {
  // The calls Task 63 and Task 111 added to window.lobbySettings, which no other page may hold.
  const newCalls = ["setCap", "chooseArtifact", "chooseFolderFor", "forgetAlwaysRun", "chooseFolderToImport", "importArtifactLink", "importDroppedArtifact", "importDroppedFolder", "importGit",
    "approveImport", "discardImport", "checkForUpdate", "removeMicroapp", "stageMaking", "makingApp", "launcherStatus",
    "installLauncher", "removeLauncher", "onMicroappsChange", "general", "setGeneral", "openCommunity", "onCommunityAdd", "communityApp", "communityPlace", "openDocs", "docsPlace", "closeDocs",
    "agentStatus", "agentPlan", "agentConnect", "agentDisconnect"];
  // window.lobbyBoard's keys, as host.spec.ts pins them.
  const boardKeys = ["addFromCommunity", "addMaking", "changeMaking", "chrome", "community", "communityHere", "communityTab", "copyDocs", "copyInvitation", "copyRequest", "deleteMaking", "docs", "docsTab", "editing",
    "fixMaking", "homeMenu", "leaveSession", "makeApp", "making", "makingAgent", "microapps", "moveTab", "onBoard", "onEditLayout", "onFullScreen", "onGoHome", "onMaking", "onOpenCommunity",
    "onOpenDocs", "onPanelWidth", "onSurface", "onUpdates", "openBehind", "openSettings", "openUpdate", "prepareSettings", "removeFromSession", "retryMaking", "run", "separate", "session",
    "setPanelWidth", "showHome", "splitDrop", "splitHover", "splitRatio", "stopMaking", "surfaceMenu", "tryMaking", "updates"];
  const page = await launch();
  await firstFeed(page);
  expect(await page.evaluate(() => Object.keys((window as unknown as { lobbyBoard: object }).lobbyBoard).sort())).toEqual(boardKeys);
  const onBoard = await page.evaluate((names) => names.filter((name) =>
    name in (window as unknown as { lobbyBoard: object }).lobbyBoard || name in window), newCalls);
  expect(onBoard).toEqual([]);
  expect(await page.evaluate(() => typeof (window as unknown as { lobbySettings?: unknown }).lobbySettings)).toBe("undefined");

  // Every key of window.lobby, at any depth, in a widget's frame.
  const frame = await probeFrame(page);
  const keys = await frame.evaluate(() => {
    const found: string[] = [];
    const seen = new Set<unknown>();
    const walk = (value: unknown) => {
      if ((typeof value !== "object" && typeof value !== "function") || value === null || seen.has(value)) return;
      seen.add(value);
      for (const key of Object.keys(value)) {
        found.push(key);
        walk((value as Record<string, unknown>)[key]);
      }
    };
    walk((window as unknown as { lobby: unknown }).lobby);
    return found;
  });
  expect(keys.length).toBeGreaterThan(0);
  expect(keys.filter((key) => newCalls.includes(key))).toEqual([]);
  expect(await frame.evaluate(() => typeof (window as unknown as { lobbySettings?: unknown }).lobbySettings)).toBe("undefined");
});

test("harnessConnect changes the temp settings file only as harnessPlan said, and harnessDisconnect removes the entries", async () => {
  const original = {
    model: "unrelated",
    permissions: { allow: ["Read"] },
    hooks: { Stop: [{ hooks: [{ type: "command", command: "echo unrelated" }] }] },
  };
  fs.writeFileSync(claudeSettings, JSON.stringify(original, null, 2));
  const page = await launch();
  const id = await openFromBoard(page);

  const plan = await value<string>(id, `harnessPlan("claude-code")`);
  expect(plan).toContain(claudeSettings);
  const events = [...plan.matchAll(/^ {2}(\S+)(?: \(matcher: (.*)\))?$/gm)].map((m) => ({ name: m[1]!, matcher: m[2] }));
  expect(events.length).toBeGreaterThan(0);
  const command = /^Each hook runs: (.*)$/m.exec(plan)![1]!;

  expect(await value(id, `harnessConnect("claude-code")`)).toMatchObject({ id: "claude-code", hooks: "installed-silent" });
  const connected = JSON.parse(fs.readFileSync(claudeSettings, "utf8")) as typeof original & { hooks: Record<string, unknown[]> };
  expect({ ...connected, hooks: undefined }).toEqual({ ...original, hooks: undefined });
  expect(Object.keys(connected.hooks).sort()).toEqual([...new Set([...Object.keys(original.hooks), ...events.map((e) => e.name)])].sort());
  for (const event of events) {
    const kept = (original.hooks as Record<string, unknown[]>)[event.name] ?? [];
    const groups = connected.hooks[event.name]!;
    expect(groups.slice(0, kept.length)).toEqual(kept);
    expect(groups).toHaveLength(kept.length + 1);
    const added = groups[kept.length] as { matcher?: string; hooks: { command: string }[] };
    expect(added.matcher).toBe(event.matcher);
    expect(added.hooks).toHaveLength(1);
    expect(added.hooks[0]!.command).toBe(command);
  }

  expect(await value(id, `harnessDisconnect("claude-code")`)).toMatchObject({ id: "claude-code", hooks: "not-installed" });
  expect(JSON.parse(fs.readFileSync(claudeSettings, "utf8"))).toEqual(original);
});

test("onHarnessStatus fires when one posted event moves a harness from connected with no event yet to receiving", async () => {
  const page = await launch();
  const id = await openFromBoard(page);
  await value(id, `harnessConnect("claude-code")`);
  const status = await value<{ id: string; hooks: string }[]>(id, "harnessStatus()");
  expect(status.find((h) => h.id === "claude-code")?.hooks).toBe("installed-silent");

  await inView(id, "window.seenStatus = []; window.lobbySettings.onHarnessStatus((all) => window.seenStatus.push(all)); true");
  await postHook("00000000-0000-4000-8000-000000000001");
  await expect.poll(() => inView<boolean>(id,
    `window.seenStatus.some((all) => all.some((h) => h.id === "claude-code" && h.hooks === "receiving"))`), { timeout: 5_000 }).toBe(true);
});

test("setTaskModel is in config.json after a restart", async () => {
  test.setTimeout(60_000);
  let id = await openFromBoard(await launch());
  expect(await settings(id, `setTaskModel("some-model")`)).toEqual({ ok: true, value: undefined });
  id = await openFromBoard(await restart());
  expect(await value(id, "taskModel()")).toBe("some-model");
  expect(JSON.parse(fs.readFileSync(path.join(userData, "config.json"), "utf8")).taskModel).toBe("some-model");
});

test("each General switch and the theme survive a restart", async () => {
  test.setTimeout(60_000);
  let id = await openFromBoard(await launch());
  // The opposite of every default. Open at login on registers nothing here: only a packaged app does.
  const chosen = { openAtLogin: true, menuBar: true, sound: false, dockBadge: false, theme: "dark", githubLogin: true };
  expect(await value(id, `setGeneral(${JSON.stringify(chosen)})`)).toEqual({ ok: true, settings: chosen });

  id = await openFromBoard(await restart());
  expect(await value(id, "general()")).toEqual(chosen);
  const file = path.join(userData, "general.json");
  expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual(chosen);
  expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  // The page draws them as saved once it has its first data.
  const checked = (key: string) => inView<string | null>(id, `document.querySelector('[data-key="${key}"]')?.getAttribute("aria-checked") ?? null`);
  await expect.poll(() => checked("open-at-login")).toBe("true");
  expect(await checked("sound")).toBe("false");
  expect(await checked("dock-badge")).toBe("false");
  expect(await checked("theme:Dark")).toBe("true");
  expect(await checked("theme:System")).toBe("false");
  expect(await checked("menu-bar")).toBe("true");
});

test("the Microapps page shows Use my GitHub login, off at first, and turning it on writes githubLogin true to general.json", async () => {
  test.setTimeout(60_000);
  const id = await openFromBoard(await launch());
  await expect.poll(() => has(id, "side:microapps")).toBe(true);
  await clickKey(id, "side:microapps");
  const row = (part: string) => inView<string | null>(id, `${at("github-login")}?.closest(".x-set")?.querySelector(".${part}")?.textContent ?? null`);
  await expect.poll(() => row("l")).toBe("Use my GitHub login");
  expect(await row("d")).toBe("Private github.com repositories you can read can be added and updated, through GitHub's gh command. Lobby never sees or stores your token.");
  expect(await inView(id, `${at("github-login")}.closest(".s-group").querySelector(".c-sh").textContent`)).toBe("GitHub");
  expect(await inView(id, `${at("github-login")}.getAttribute("role")`)).toBe("switch");
  // Usable once the page has the saved settings, and off.
  await expect.poll(() => inView<boolean | null>(id, `${at("github-login")}?.disabled ?? null`)).toBe(false);
  const checked = () => inView<string | null>(id, `${at("github-login")}?.getAttribute("aria-checked") ?? null`);
  expect(await checked()).toBe("false");
  const file = path.join(userData, "general.json");
  expect(fs.existsSync(file)).toBe(false);

  // One click turns it on and saves it, and asks nothing more.
  await clickKey(id, "github-login");
  await expect.poll(checked).toBe("true");
  expect(fs.readFileSync(file, "utf8")).toContain('"githubLogin":true');
  expect(await inView(id, "document.querySelector('dialog[open]') === null")).toBe(true);
});

// ---- Keep in the menu bar (Task 112). In the quiet mode every launch here has, the icon is a fake on
// globalThis.lobbyE2eTray: nothing is registered with the system.

type FakeTray = { shown: boolean; title: string; icon: string };
const fakeTray = () => app!.evaluate(() => (globalThis as { lobbyE2eTray?: FakeTray }).lobbyE2eTray);
const windowCount = () => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
const closeBoard = () => app!.evaluate(({ BrowserWindow }) => {
  BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith("lobby-app://board/"))!.close();
});
// Still running a moment after the close: the process has not exited and the main process answers.
async function running(): Promise<boolean> {
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  return app!.process().exitCode === null && await app!.evaluate(() => true);
}

test("with the menu bar on, closing the window leaves the app running in the menu bar; with it off, closing the window leaves it running in the Dock", async () => {
  test.setTimeout(60_000);
  let id = await openFromBoard(await launch());
  const checked = () => inView<string | null>(id, `${at("menu-bar")}?.getAttribute("aria-checked") ?? null`);
  const saved = () => JSON.parse(fs.readFileSync(path.join(userData, "general.json"), "utf8")).menuBar;
  // Off by default: no icon. The switch is usable once the page has the saved settings.
  await expect.poll(() => inView<boolean | null>(id, `${at("menu-bar")}?.disabled ?? null`)).toBe(false);
  expect(await checked()).toBe("false");
  expect(await fakeTray()).toMatchObject({ shown: false });

  // The row is the real switch: a click saves it and shows the icon, and another hides it.
  await clickKey(id, "menu-bar");
  await expect.poll(checked).toBe("true");
  expect(saved()).toBe(true);
  expect(await fakeTray()).toMatchObject({ shown: true, title: "" });
  await clickKey(id, "menu-bar");
  await expect.poll(checked).toBe("false");
  expect(saved()).toBe(false);
  expect(await fakeTray()).toMatchObject({ shown: false });

  // Off: closing the window leaves Lobby running in the Dock with no icon, and the Dock's activate opens it again.
  await closeBoard();
  await expect.poll(windowCount).toBe(0);
  expect(await running()).toBe(true);
  expect(await fakeTray()).toMatchObject({ shown: false });
  const next = app!.waitForEvent("window");
  await app!.evaluate(({ app: electronApp }) => { electronApp.emit("activate"); });
  const again = await next;
  await expect.poll(() => again.url()).toBe("lobby-app://board/");

  // On: closing the window leaves Lobby running with the icon, drawn from a file that is there.
  id = await openFromBoard(again);
  expect(await value(id, "setGeneral({ menuBar: true })")).toMatchObject({ ok: true });
  await closeBoard();
  await expect.poll(windowCount).toBe(0);
  expect(await running()).toBe(true);
  const tray = (await fakeTray())!;
  expect(tray.shown).toBe(true);
  expect(path.basename(tray.icon)).toBe("trayTemplate.png");
  expect(fs.existsSync(tray.icon)).toBe(true);
});

test("Theme Light shows the board, settings and a widget in the light tokens", async () => {
  test.setTimeout(60_000);
  // The probe's widget takes the design tokens from its own site, in the temp copy only.
  const html = path.join(microapps, "sessions-probe", "widget.html");
  const own = '<link rel="stylesheet" href="style.css">';
  expect(fs.readFileSync(html, "utf8")).toContain(own);
  fs.writeFileSync(html, fs.readFileSync(html, "utf8").replace(own, `<link rel="stylesheet" href="/_lobby/tokens.css">\n${own}`));
  const page = await launch({}, { colorScheme: null });
  await firstFeed(page);
  const id = await openFromBoard(page);

  const bg = () => getComputedStyle(document.documentElement).getPropertyValue("--lobby-color-bg").trim();
  const colours = async () => [
    await page.evaluate(bg),
    await inView<string>(id, `(${bg.toString()})()`),
    await (await probeFrame(page)).evaluate(bg),
  ];
  // The theme reaches each page on its own time.
  expect(await value(id, `setGeneral({ theme: "light" })`)).toMatchObject({ ok: true });
  await expect.poll(colours).toEqual(["#ffffff", "#ffffff", "#ffffff"]);
  expect(await value(id, `setGeneral({ theme: "dark" })`)).toMatchObject({ ok: true });
  await expect.poll(colours).toEqual(["#0b0b0b", "#0b0b0b", "#0b0b0b"]);
});

test("general and setGeneral are undefined in the board's frame and in a widget's frame", async () => {
  const page = await launch();
  await firstFeed(page);
  // On window, on window.lobbyBoard where there is one, and anywhere under window.lobby where there is one.
  const held = (names: string[]) => {
    const w = window as unknown as Record<string, unknown>;
    const found: string[] = [];
    for (const name of names) if (name in w) found.push(`window.${name}`);
    const board = w.lobbyBoard;
    if (typeof board === "object" && board !== null) for (const name of names) if (name in board) found.push(`lobbyBoard.${name}`);
    const seen = new Set<unknown>();
    const walk = (value: unknown, at: string) => {
      if ((typeof value !== "object" && typeof value !== "function") || value === null || seen.has(value)) return;
      seen.add(value);
      for (const key of Object.keys(value)) {
        if (names.includes(key)) found.push(`${at}.${key}`);
        walk((value as Record<string, unknown>)[key], `${at}.${key}`);
      }
    };
    walk(w.lobby, "lobby");
    return { found, settings: typeof w.lobbySettings };
  };
  const names = ["general", "setGeneral"];
  expect(await page.evaluate(held, names)).toEqual({ found: [], settings: "undefined" });
  expect(await (await probeFrame(page)).evaluate(held, names)).toEqual({ found: [], settings: "undefined" });
});

test("openedDays gives the count from opens.log", async () => {
  // Three distinct days in the last 14, today among them, one repeated; one too old and one not a date.
  const lines = [localDate(20), localDate(3), localDate(1), localDate(1), "not a date", localDate(13), localDate(14)];
  fs.writeFileSync(path.join(userData, "opens.log"), `${lines.join("\n")}\n`);
  const id = await openFromBoard(await launch());
  expect(await value(id, "openedDays()")).toEqual({ last14: 4 });
});

test("microapps lists each installed microapp with the permissions it declares and whether each is on", async () => {
  fs.writeFileSync(path.join(userData, "grants.json"), JSON.stringify({ both: { sessions: false } }));
  const id = await openFromBoard(await launch());
  const listed = await value<{ id: string; name: string; permissions: { key: string; on: boolean }[] }[]>(id, "microapps()");
  const shown = listed.map((m) => ({ id: m.id, name: m.name, permissions: m.permissions.map(({ key, on }) => ({ key, on })) }));
  // Every key each fixture declares. At first sight a shipped microapp holds each one but commands, agent-act,
  // outside-tools, shared-sessions and every folder (decision 6); both's sessions is off from the grants.json written above.
  expect(shown.sort((a, b) => a.id.localeCompare(b.id))).toEqual([
    { id: "agent-probe", name: "Agent probe", permissions: [{ key: "agent-read", on: true }] },
    { id: "both", name: "Both", permissions: [{ key: "sessions", on: false }] },
    { id: "builds-at-import", name: "Builds at import", permissions: [] },
    { id: "command-probe", name: "Command probe", permissions: [{ key: "commands", on: false }] },
    { id: "full-manifest", name: "Full manifest", permissions: [
      { key: "sessions", on: true }, { key: "agent-read", on: true }, { key: "camera", on: true }, { key: "shared-sessions", on: false },
      { key: "domain:api.example.com", on: true }, { key: "uses:other-app", on: true }, { key: "folder:0", on: false },
    ] },
    { id: "glance", name: "Collides with glance", permissions: [] },
    { id: "intruder", name: "Intruder", permissions: [] },
    { id: "keeps-state", name: "Keeps state", permissions: [] },
    { id: "media-probe", name: "Media probe", permissions: [
      { key: "camera", on: true }, { key: "microphone", on: true }, { key: "domain:granted.example.com", on: true },
    ] },
    { id: "net-probe", name: "Net probe", permissions: [
      { key: "domain:granted.example.com", on: true }, { key: "domain:off.example.com", on: true },
    ] },
    { id: "page-only", name: "Page only", permissions: [{ key: "sessions", on: true }] },
    { id: "peer-probe", name: "Peer probe", permissions: [{ key: "domain:granted.example.com", on: true }] },
    { id: "session-probe", name: "Session probe", permissions: [{ key: "shared-sessions", on: false }] },
    { id: "sessions-probe", name: "Sessions probe", permissions: [{ key: "sessions", on: true }] },
    { id: "state-probe", name: "State probe", permissions: [] },
    { id: "tool-probe", name: "Tool probe", permissions: [] },
    { id: "tool-user", name: "Tool user", permissions: [{ key: "uses:tool-probe", on: true }] },
    { id: "widget-only", name: "Widget only", permissions: [] },
  ]);
});

test("setPermission switches the probe's sessions permission off, its widget gets a feed that is not granted at once, and it is still off after a restart", async () => {
  test.setTimeout(60_000);
  let page = await launch();
  await firstFeed(page);
  let id = await openFromBoard(page);
  expect(await settings(id, `setPermission("sessions-probe", "sessions", false)`)).toEqual({ ok: true, value: undefined });
  await expect(widget(page, "sessions-probe").getByText("granted: false;")).toBeVisible({ timeout: 2_000 });
  expect(JSON.parse(fs.readFileSync(path.join(userData, "grants.json"), "utf8"))["sessions-probe"]).toEqual({ sessions: false });

  page = await restart();
  await firstFeed(page, false);
  id = await openFromBoard(page);
  const listed = await value<{ id: string; permissions: { key: string; on: boolean }[] }[]>(id, "microapps()");
  expect(listed.find((m) => m.id === "sessions-probe")?.permissions.map(({ key, on }) => ({ key, on })))
    .toEqual([{ key: "sessions", on: false }]);
});

test("setPermission for a permission the microapp does not declare is refused and nothing is saved", async () => {
  const page = await launch();
  await firstFeed(page);
  const id = await openFromBoard(page);
  const grantsFile = path.join(userData, "grants.json");
  const configFile = path.join(userData, "config.json");
  const grants = bytes(grantsFile);
  const config = bytes(configFile);
  expect(grants).not.toBeNull();

  for (const call of [
    `setPermission("intruder", "sessions", true)`,
    `setPermission("sessions-probe", "camera", true)`,
    `setPermission("sessions-probe", "sessions", "yes")`,
    `setPermission("not-installed", "sessions", false)`,
  ]) {
    expect(await settings(id, call), call).toMatchObject({ ok: false });
  }
  expect(bytes(grantsFile)).toEqual(grants);

  for (const call of [`setTaskModel(["sonnet"])`, `setTaskModel("-bad model")`, `harnessPlan("nope")`, `harnessConnect(["claude-code"])`]) {
    expect(await settings(id, call), call).toMatchObject({ ok: false });
  }
  expect(bytes(configFile)).toEqual(config);
  expect(bytes(claudeSettings)).toBeNull();
});

test("an existing drafts folder is set to mode 0700 at start", async () => {
  const drafts = path.join(userData, "drafts");
  fs.mkdirSync(drafts);
  // Set after it is made, so a strict umask cannot make this pass on its own.
  fs.chmodSync(drafts, 0o755);
  expect(fs.statSync(drafts).mode & 0o777).toBe(0o755);
  await openFromBoard(await launch());
  expect(fs.statSync(drafts).mode & 0o777).toBe(0o700);
});

test("the settings page cannot leave lobby-app://settings/", async () => {
  const page = await launch();
  const id = await openFromBoard(page);
  const count = () => app!.evaluate(({ BrowserWindow, webContents }) =>
    ({ windows: BrowserWindow.getAllWindows().length, contents: webContents.getAllWebContents().length }));
  const before = await count();
  await inView(id, "window.marker = 1; true");

  for (const attempt of [
    `location.href = "lobby-app://board/"; true`,
    `location.href = "lobby-app://m-sessions-probe/widget.html"; true`,
    `location.href = "https://example.invalid/"; true`,
    `window.open("lobby-app://board/"); true`,
  ]) {
    await inView(id, attempt);
    await page.waitForTimeout(500);
    expect(await inView(id, "window.marker"), attempt).toBe(1);
    expect(await inView(id, "location.href"), attempt).toBe(SETTINGS_URL);
    expect(await value(id, "taskModel()"), attempt).toEqual(expect.any(String));
    expect(await count(), attempt).toEqual(before);
  }
});

// ---- the relay's check (stage 4 Task 115): the real relay on loopback, behind a pass-through that counts what it accepts

// The app with sessions.json naming the pass-through's ws://127.0.0.1 address and the loopback flag a test relay needs,
// the settings view open from the board, and its page switched to Shared sessions by its hash: never reloaded, which
// would give it a new document.
// The real relay on loopback behind a pass-through that counts the connections it accepts; both stop after the app.
async function loopbackRelay(): Promise<{ port: number; accepted(): number }> {
  const relay = await startRelay();
  stops.push(() => {
    relay.child.kill();
  });
  const pass = await passThrough();
  stops.push(() => pass.close());
  pass.target(relay.port);
  return { port: pass.port, accepted: pass.accepted };
}

async function sharedWithRelay(): Promise<{ id: number; accepted(): number }> {
  const pass = await loopbackRelay();
  fs.writeFileSync(path.join(userData, "sessions.json"),
    JSON.stringify({ relay: `ws://127.0.0.1:${pass.port}`, discovery: "", name: "Ada", relayOnly: true }), { mode: 0o600 });
  const id = await openFromBoard(await launch({ LOBBY_TEST_RELAY_LOOPBACK: "1" }));
  await inView(id, `location.hash = "#shared"; true`);
  await expect.poll(() => inView<string>(id, "document.querySelector('.s-content h1')?.textContent ?? ''")).toBe("Shared sessions");
  return { id, accepted: pass.accepted };
}

// The Relay line: the row that holds Check again, its status word and its detail.
const relayLine = (id: number) => inView<{ word: string; cls: string; detail: string; disabled: boolean; group: string }>(id, `(() => {
  const button = document.querySelector('[data-key="check-relay"]');
  const row = button.closest(".x-set");
  return {
    word: row.querySelector(".grow > .l").textContent.trim(),
    cls: row.querySelector(".grow > .l > .s-status").className,
    detail: row.querySelector(".grow > .d")?.textContent ?? "",
    disabled: button.disabled,
    group: row.closest(".s-group").querySelector(".c-sh").textContent,
  };
})()`);

test("opening settings contacts no relay, and the line reads Not checked", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(60_000);
  const { id, accepted } = await sharedWithRelay();
  await new Promise((r) => setTimeout(r, 2_000));
  expect(accepted()).toBe(0);
  expect(await relayLine(id)).toEqual({ word: "Not checked", cls: "s-status", detail: "", disabled: false, group: "Relay" });
  // The line and its button as the mockup has them: a status in the label, then the ghost button in the row's actions.
  expect(await inView(id, `(() => {
    const row = document.querySelector('[data-key="check-relay"]').closest(".x-set");
    return [row.querySelector(".grow > .l > .s-status > .c-dot") !== null, row.querySelector(".acts > button.c-btn.ghost") !== null];
  })()`)).toEqual([true, true]);
  // Still the same document, and the sidebar still has no Shared sessions: the relay has a page of its own (ADR 0055).
  expect(await inView(id, "location.href")).toBe(`${SETTINGS_URL}#shared`);
  expect(await inView(id, "document.querySelector('.s-side').innerText")).toMatch(/^General\s+Agents\s+Microapps\s+Components\s+Relay\s+Privacy\s+Updates$/);
  expect(accepted()).toBe(0);
});

test("Check again shows Reachable with the time", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(60_000);
  const { id, accepted } = await sharedWithRelay();
  await inView(id, `document.querySelector('[data-key="check-relay"]').click(); true`);
  await expect.poll(async () => (await relayLine(id)).word, FIRST_FEED).toBe("Reachable");
  const line = await relayLine(id);
  expect(line.cls).toBe("s-status on");
  expect(line.detail).toMatch(/^Checked just now · \d+ ms\.$/);
  expect(line.disabled).toBe(false);
  expect(accepted()).toBe(1);
});

// ---- the session settings (stage 4 Task 100). Each test writes sessions.json with address discovery empty before
// launch, and reaches the section by its hash. Nothing here contacts anything but loopback.

const NO_RELAY = "Sessions need a relay. Type the address of one you or your team runs.";
const sessionsFile = () => path.join(userData, "sessions.json");
const savedSessions = () => JSON.parse(fs.readFileSync(sessionsFile(), "utf8")) as Record<string, unknown>;
const byKey = (key: string) => `document.querySelector('[data-key="${key}"]')`;

// The settings view on Shared sessions, once its page has the settings: their fields are disabled until then.
async function toShared(id: number): Promise<number> {
  await inView(id, `location.hash = "#shared"; true`);
  await expect.poll(() => inView<boolean>(id, `${byKey("relay-address")}?.disabled === false`), FIRST_FEED).toBe(true);
  return id;
}

async function sessionSettings(saved: Record<string, unknown>, extra: Record<string, string> = {}): Promise<number> {
  fs.writeFileSync(sessionsFile(), JSON.stringify({ discovery: "", ...saved }), { mode: 0o600 });
  return toShared(await openFromBoard(await launch(extra)));
}

// Types into a field as the person would, then leaves it with Enter or a blur.
const typeInto = (id: number, key: string, text: string, by: "Enter" | "blur") => inView(id, `(() => {
  const input = ${byKey(key)};
  input.focus();
  input.value = ${JSON.stringify(text)};
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(${by === "Enter" ? `new KeyboardEvent("keydown", { key: "Enter", bubbles: true })` : `new FocusEvent("blur")`});
  return true;
})()`);

// The access key's line: the word beside its label, and its button.
const accessKeyLine = (id: number) => inView<{ word: string; button: string }>(id, `(() => {
  const button = ${byKey("relay-key")};
  return { word: button.closest(".line").querySelector(".s-muted").textContent, button: button.textContent };
})()`);

// A relay that only counts: it takes each connection, counts it and closes it.
async function countingRelay(): Promise<{ port: number; connections(): number }> {
  let connections = 0;
  const server = net.createServer((socket) => {
    connections++;
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  stops.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { port: (server.address() as net.AddressInfo).port, connections: () => connections };
}

// Whether the text is anywhere on the page: its markup, its words or any input's value.
const onPage = (id: number, text: string) => inView<boolean>(id, `(() => {
  const t = ${JSON.stringify(text)};
  return document.documentElement.outerHTML.includes(t) || document.body.innerText.includes(t)
    || [...document.querySelectorAll("input")].some((input) => input.value.includes(t));
})()`);

test("the session settings show the relay's address and never the access key", async () => {
  const marker = "access-key-marker-4c1e9b7f";
  const id = await sessionSettings({ relay: "wss://relay.example.com", accessKey: marker, name: "Ada", relayOnly: false });
  expect(await inView(id, `${byKey("relay-address")}.value`)).toBe("wss://relay.example.com");
  expect(await accessKeyLine(id)).toEqual({ word: "Set", button: "Change…" });
  expect(await onPage(id, marker)).toBe(false);
});

test("an address Lobby refuses shows Lobby's reason and is not saved", async () => {
  const id = await sessionSettings({ relay: "wss://relay.example.com", name: "Ada" });
  const before = fs.readFileSync(sessionsFile(), "utf8");
  await typeInto(id, "relay-address", "ws://relay.example.com", "Enter");
  // The reason is on the line after the address, as text.
  const under = () => inView<string>(id, `${byKey("relay-address")}.closest(".line").nextElementSibling?.querySelector(".s-error")?.textContent ?? ""`);
  await expect.poll(under).toBe("A relay address must start with wss://.");
  expect(await inView(id, `${byKey("relay-address")}.classList.contains("is-error")`)).toBe(true);
  expect(await inView(id, `${byKey("relay-address")}.value`)).toBe("ws://relay.example.com");
  expect((await value<{ relay?: string }>(id, "sessions.settings()")).relay).toBe("wss://relay.example.com");
  expect(fs.readFileSync(sessionsFile(), "utf8")).toBe(before);
});

test("typing an access key saves it and shows only that one is set", async () => {
  // A relay that only counts: nothing here may connect to it.
  const { port, connections } = await countingRelay();
  const marker = "typed-access-key-9a2d5e";
  const id = await sessionSettings({ relay: `ws://127.0.0.1:${port}`, name: "Ada" }, { LOBBY_TEST_RELAY_LOOPBACK: "1" });
  expect(await accessKeyLine(id)).toEqual({ word: "None", button: "Add…" });
  expect(await inView(id, `[${byKey("relay-key")}.disabled, ${byKey("relay-key-hint")} === null]`)).toEqual([false, true]);

  await inView(id, `${byKey("relay-key")}.click(); true`);
  await expect.poll(() => inView<boolean>(id, `${byKey("relay-key-input")}?.type === "password"`)).toBe(true);
  expect(await inView(id, `${byKey("relay-key-input")}.placeholder`)).toBe("Access key");
  expect(await inView(id, `${byKey("relay-key-save")}.disabled`)).toBe(true);
  await inView(id, `(() => {
    const input = ${byKey("relay-key-input")};
    input.value = ${JSON.stringify(marker)};
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  })()`);
  expect(await inView(id, `${byKey("relay-key-save")}.disabled`)).toBe(false);
  await inView(id, `${byKey("relay-key-save")}.click(); true`);

  await expect.poll(() => savedSessions().accessKey).toBe(marker);
  await expect.poll(() => accessKeyLine(id)).toEqual({ word: "Set", button: "Change…" });
  expect((await value<{ accessKeySet: boolean }>(id, "sessions.settings()")).accessKeySet).toBe(true);
  expect(await inView(id, `${byKey("relay-key-input")} === null`)).toBe(true);
  expect(await onPage(id, marker)).toBe(false);
  await new Promise((r) => setTimeout(r, 2_000));
  expect(connections()).toBe(0);
});

test("stay on the relay is a switch that survives a restart", async () => {
  test.setTimeout(60_000);
  const sw = byKey("stay-on-relay");
  let id = await sessionSettings({ name: "Ada" });
  expect(await inView(id, `[${sw}.getAttribute("role"), ${sw}.getAttribute("aria-checked")]`)).toEqual(["switch", "false"]);
  await inView(id, `${sw}.click(); true`);
  await expect.poll(() => inView(id, `${sw}.getAttribute("aria-checked")`)).toBe("true");

  id = await toShared(await openFromBoard(await restart()));
  expect(await inView(id, `${sw}.getAttribute("aria-checked")`)).toBe("true");
  expect((await value<{ relayOnly: boolean }>(id, "sessions.settings()")).relayOnly).toBe(true);
  expect(savedSessions().relayOnly).toBe(true);
});

// Only reads the page: it never clicks Check again and opens or joins nothing, so nothing reaches the main relay.
test("with nothing set the page shows the main relay, not checked", async () => {
  const id = await sessionSettings({ name: "Ada" });
  expect(await inView(id, `${byKey("relay-address")}.value`)).toBe("wss://relay.lobby.deskree.com");
  expect(await relayLine(id)).toEqual({ word: "Not checked", cls: "s-status", detail: "", disabled: false, group: "Relay" });
  expect(await accessKeyLine(id)).toEqual({ word: "None", button: "Add…" });
  // A key goes with a relay of the person's own, so Add… waits for one, and says so.
  expect(await inView(id, `[${byKey("relay-key")}.disabled, ${byKey("relay-key-hint")}?.textContent]`)).toEqual([true, "Set your own relay first."]);
});

test("with a saved address Lobby refuses the page says sessions need one", async () => {
  const id = await sessionSettings({ relay: "ws://relay.example.com", name: "Ada" });
  expect(await relayLine(id)).toEqual({ word: "No relay", cls: "s-status", detail: NO_RELAY, disabled: true, group: "Relay" });
  expect(await inView(id, `[${byKey("relay-address")}.value, ${byKey("relay-address")}.placeholder]`)).toEqual(["", "wss://relay.example.com"]);
});

test("your name is saved and refuses an empty name", async () => {
  const id = await sessionSettings({});
  const field = byKey("your-name");
  const error = () => inView<string>(id, `${field}.closest(".x-set").querySelector(".s-error")?.textContent ?? ""`);
  const before = fs.readFileSync(sessionsFile(), "utf8");

  // Leaving the untouched field on a fresh profile says nothing and saves nothing.
  await inView(id, `${field}.focus(); ${field}.dispatchEvent(new FocusEvent("blur")); true`);
  await new Promise((r) => setTimeout(r, 500));
  expect(await inView(id, `document.querySelector(".s-content .s-error") === null`)).toBe(true);
  expect(fs.readFileSync(sessionsFile(), "utf8")).toBe(before);

  await typeInto(id, "your-name", "  Grace  ", "Enter");
  await expect.poll(() => savedSessions().name).toBe("Grace");
  await expect.poll(() => inView(id, `${field}.value`)).toBe("Grace");

  await typeInto(id, "your-name", "", "blur");
  await expect.poll(error).toBe("Choose a name others will see.");
  expect(savedSessions().name).toBe("Grace");
});

// A token's colour as the settings view resolves it, in the same rgb() form getComputedStyle gives an element.
const tokenColor = (id: number, token: string) => inView<string>(id, `(() => {
  const probe = document.createElement("div");
  probe.style.color = "var(${token})";
  document.body.append(probe);
  const color = getComputedStyle(probe).color;
  probe.remove();
  return color;
})()`);

const colorOf = (id: number, element: string) => inView<string>(id, `getComputedStyle(${element}).color`);

test("every reason under a settings row is in the error colour, and a plain detail line stays muted", async () => {
  // Not JSON, in the temp settings file only: the harness's status then carries the installer's reason.
  fs.writeFileSync(claudeSettings, "not json");
  fs.writeFileSync(sessionsFile(), JSON.stringify({ discovery: "" }), { mode: 0o600 });
  const id = await openFromBoard(await launch());
  const danger = await tokenColor(id, "--lobby-color-danger");
  expect(danger).not.toBe(await tokenColor(id, "--lobby-color-text-muted"));

  // Agents: the harness row's own reason, muted on main before this rule.
  await expect.poll(() => inView<boolean>(id, `!!${byKey("side:agents")}`)).toBe(true);
  await inView(id, `${byKey("side:agents")}.click(); true`);
  const reason = `document.querySelector('[data-harness="claude-code"] .d.s-error')`;
  await expect.poll(() => inView<string>(id, `${reason}?.textContent ?? ""`), FIRST_FEED)
    .toMatch(/^The hook settings file is not a valid JSON object/);
  expect(await colorOf(id, reason)).toBe(danger);

  // Shared sessions: a refused name.
  await toShared(id);
  await typeInto(id, "your-name", "  Grace  ", "Enter");
  await expect.poll(() => savedSessions().name).toBe("Grace");
  await typeInto(id, "your-name", "", "blur");
  const refused = `document.querySelector('[data-refusal="name"]')`;
  await expect.poll(() => inView<string>(id, `${refused}?.textContent ?? ""`)).toBe("Choose a name others will see.");
  expect(await colorOf(id, refused)).toBe(danger);

  // The same row's own detail line keeps the muted colour.
  const detail = `${byKey("your-name")}.closest(".x-set").querySelector(".d:not(.s-error)")`;
  expect(await inView(id, `${detail}.textContent`)).toBe("Shown to others in a session.");
  expect(await colorOf(id, detail)).toBe(await tokenColor(id, "--lobby-color-text-muted"));
});

test("the address-discovery field saves, and empty means none is used", async () => {
  const id = await sessionSettings({ name: "Ada" });
  const discovery = async () => (await value<{ discovery?: string }>(id, "sessions.settings()")).discovery;
  expect(await inView(id, `${byKey("discovery")}.value`)).toBe("");

  await typeInto(id, "discovery", "stun:127.0.0.1:3478", "Enter");
  await expect.poll(discovery).toBe("stun:127.0.0.1:3478");
  await expect.poll(() => inView(id, `${byKey("discovery")}.value`)).toBe("stun:127.0.0.1:3478");

  await typeInto(id, "discovery", "", "blur");
  await expect.poll(discovery).toBeUndefined();
  expect(savedSessions().discovery).toBe("");
  expect(await inView(id, `${byKey("discovery")}.value`)).toBe("");
});

// ---- the Relay page (ADR 0055): which relay, its check, and Hide your IP address. Reached from the sidebar, as the
// person reaches it. Nothing here contacts anything but loopback.

// The sidebar is drawn once the page has its first data; the page's switch is usable once it has the settings.
async function toRelay(id: number): Promise<number> {
  await expect.poll(() => has(id, "side:relay"), FIRST_FEED).toBe(true);
  await clickKey(id, "side:relay");
  await expect.poll(() => inView<boolean>(id, `${byKey("hide-ip")}?.disabled === false`), FIRST_FEED).toBe(true);
  return id;
}

async function relayPage(saved: Record<string, unknown>, extra: Record<string, string> = {}): Promise<number> {
  fs.writeFileSync(sessionsFile(), JSON.stringify({ discovery: "", ...saved }), { mode: 0o600 });
  return toRelay(await openFromBoard(await launch(extra)));
}

// The page as the person sees it: which choice is on, whether Custom relay's fields are there, and the Status row.
const relayPageState = (id: number) => inView<{ picked: string[]; fields: boolean; status: string; dot: string; detail: string; check: string }>(id, `(() => {
  const row = ${byKey("check-relay")}.closest(".x-set");
  const word = row.querySelector(".grow > .l > .s-status");
  return {
    picked: ["relay:default", "relay:custom"].filter((k) => document.querySelector('[data-key="' + k + '"]').getAttribute("aria-checked") === "true"),
    fields: ${byKey("relay-address")} !== null,
    status: word.textContent,
    dot: [...word.classList].join(" "),
    detail: row.querySelector(".grow > .d")?.textContent ?? "",
    check: ${byKey("check-relay")}.textContent,
  };
})()`);

test("the Relay page starts on Lobby's default relay, not checked", async () => {
  const id = await relayPage({ name: "Ada" });
  expect(await inView(id, "document.querySelector('.s-content h1').textContent")).toBe("Relay");
  expect(await relayPageState(id)).toEqual({ picked: ["relay:default"], fields: false, status: "Not checked", dot: "s-status none s-agent-status",
    detail: "", check: "Check" });
  expect(await inView(id, `[...document.querySelectorAll(".s-group > .c-sh")].map((h) => h.textContent)`)).toEqual(["Connect through", "Privacy"]);
  // The two choices are one radio group, named by its title.
  expect(await inView(id, `(() => {
    const list = ${byKey("relay:default")}.closest('[role="radiogroup"]');
    return [list === ${byKey("relay:custom")}.closest('[role="radiogroup"]'), document.getElementById(list.getAttribute("aria-labelledby")).textContent];
  })()`)).toEqual([true, "Connect through"]);
});

test("Custom relay saves its address and access key with one Save, never shows the key, and connects nothing", async () => {
  const relay = await countingRelay();
  const marker = "relay-page-key-5b8e21";
  const id = await relayPage({ name: "Ada" }, { LOBBY_TEST_RELAY_LOOPBACK: "1" });
  await clickKey(id, "relay:custom");
  await expect.poll(async () => (await relayPageState(id)).fields).toBe(true);
  expect(await inView(id, `${byKey("relay-save")}.disabled`)).toBe(true);
  await inView(id, `(() => {
    for (const [key, text] of [["relay-address", "ws://127.0.0.1:${relay.port}"], ["relay-key", ${JSON.stringify(marker)}]]) {
      const input = document.querySelector('[data-key="' + key + '"]');
      input.value = text;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    return true;
  })()`);
  expect(await inView(id, `${byKey("relay-key")}.type`)).toBe("password");
  // The click draws the spinner in the same task, before the save's answer can come back.
  expect(await inView(id, `(${byKey("relay-save")}.click(), ${byKey("relay-save")}.textContent)`)).toBe("Saving…");
  await expect.poll(() => savedSessions().accessKey).toBe(marker);
  expect(savedSessions().relay).toBe(`ws://127.0.0.1:${relay.port}`);
  await expect.poll(() => inView(id, `${byKey("relay-key")}.placeholder`)).toBe("Saved");
  expect(await inView(id, `[${byKey("relay-address")}.value, ${byKey("relay-key")}.value, ${byKey("relay-save")}.textContent]`))
    .toEqual([`ws://127.0.0.1:${relay.port}`, "", "Save"]);
  expect((await relayPageState(id)).picked).toEqual(["relay:custom"]);
  expect(await onPage(id, marker)).toBe(false);
  await new Promise((r) => setTimeout(r, 2_000));
  expect(relay.connections()).toBe(0);
});

test("on the Relay page an address Lobby refuses shows Lobby's reason under it and saves nothing", async () => {
  const id = await relayPage({ name: "Ada" });
  const before = fs.readFileSync(sessionsFile(), "utf8");
  await clickKey(id, "relay:custom");
  await typeInto(id, "relay-address", "ws://relay.example.com", "Enter");
  const under = () => inView<string>(id, `${byKey("relay-address")}.closest(".c-field").querySelector(".c-help.err")?.textContent ?? ""`);
  await expect.poll(under).toBe("A relay address must start with wss://.");
  expect(await inView(id, `[${byKey("relay-address")}.classList.contains("is-error"), ${byKey("relay-address")}.value]`)).toEqual([true, "ws://relay.example.com"]);
  // The field that needs fixing has the focus again.
  expect(await inView(id, `document.activeElement?.dataset.key`)).toBe("relay-address");
  expect(fs.readFileSync(sessionsFile(), "utf8")).toBe(before);
});

test("choosing Lobby's default relay clears a saved address and its key", async () => {
  const id = await relayPage({ relay: "wss://relay.example.com", accessKey: "relay-page-old-key", name: "Ada" });
  expect(await relayPageState(id)).toMatchObject({ picked: ["relay:custom"], fields: true });
  expect(await inView(id, `[${byKey("relay-address")}.value, ${byKey("relay-key")}.value, ${byKey("relay-key")}.placeholder]`))
    .toEqual(["wss://relay.example.com", "", "Saved"]);
  await clickKey(id, "relay:default");
  // The default is on screen at once, and the closing fields can no longer be reached.
  expect((await relayPageState(id)).picked).toEqual(["relay:default"]);
  expect(await inView(id, `${byKey("relay-address")}.closest(".s-reveal").inert`)).toBe(true);
  await expect.poll(() => [savedSessions().relay, savedSessions().accessKey]).toEqual([undefined, undefined]);
  await expect.poll(async () => (await relayPageState(id)).fields).toBe(false);
  expect((await value<{ relay?: string; ownRelay: boolean }>(id, "sessions.settings()"))).toMatchObject({ relay: "wss://relay.lobby.deskree.com", ownRelay: false });
});

test("on the Relay page a new address clears the old relay's key, and the same address keeps it", async () => {
  const id = await relayPage({ relay: "wss://relay.example.com", accessKey: "relay-page-old-key", name: "Ada" });
  const saveAddress = async (address: string) => {
    await typeInto(id, "relay-address", address, "Enter");
    await expect.poll(() => inView(id, `${byKey("relay-save")}.textContent`)).toBe("Save");
  };
  // The same address with the key field empty: Save stays off, and the key stays.
  await typeInto(id, "relay-address", "wss://relay.example.com", "Enter");
  expect(savedSessions().accessKey).toBe("relay-page-old-key");
  expect(await inView(id, `${byKey("relay-save")}.disabled`)).toBe(true);
  await saveAddress("wss://relay.example.org");
  await expect.poll(() => savedSessions().relay).toBe("wss://relay.example.org");
  expect(savedSessions().accessKey).toBeUndefined();
  expect(await inView(id, `${byKey("relay-key")}.placeholder`)).toBe("");
});

test("Hide your IP address is the relay-only switch, and survives a restart", async () => {
  test.setTimeout(60_000);
  const sw = byKey("hide-ip");
  let id = await relayPage({ name: "Ada" });
  expect(await inView(id, `[${sw}.getAttribute("role"), ${sw}.getAttribute("aria-checked")]`)).toEqual(["switch", "false"]);
  await clickKey(id, "hide-ip");
  await expect.poll(() => inView(id, `${sw}.getAttribute("aria-checked")`)).toBe("true");
  expect(savedSessions().relayOnly).toBe(true);
  id = await toRelay(await openFromBoard(await restart()));
  expect(await inView(id, `${sw}.getAttribute("aria-checked")`)).toBe("true");
});

test("on the Relay page Check shows Connected with the time, and connects only on the click", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(60_000);
  const pass = await loopbackRelay();
  const id = await relayPage({ relay: `ws://127.0.0.1:${pass.port}`, name: "Ada", relayOnly: true }, { LOBBY_TEST_RELAY_LOOPBACK: "1" });
  await new Promise((r) => setTimeout(r, 2_000));
  expect(pass.accepted()).toBe(0);
  expect(await inView(id, `(${byKey("check-relay")}.click(), ${byKey("check-relay")}.textContent)`)).toBe("Checking…");
  await expect.poll(async () => (await relayPageState(id)).status, FIRST_FEED).toBe("Connected");
  const state = await relayPageState(id);
  expect(state.dot).toBe("s-status on s-agent-status");
  expect(state.detail).toMatch(/^Checked just now · \d+ ms\.$/);
  expect(state.check).toBe("Check again");
  expect(pass.accepted()).toBe(1);
});

test("on the Relay page a relay that does not answer is Not connected, with Lobby's reason, and only the click connects", async () => {
  const relay = await countingRelay();
  const id = await relayPage({ relay: `ws://127.0.0.1:${relay.port}`, name: "Ada" }, { LOBBY_TEST_RELAY_LOOPBACK: "1" });
  await new Promise((r) => setTimeout(r, 1_000));
  expect(relay.connections()).toBe(0);
  await clickKey(id, "check-relay");
  await expect.poll(async () => (await relayPageState(id)).status, FIRST_FEED).toBe("Not connected");
  const state = await relayPageState(id);
  expect(state.dot).toBe("s-status s-agent-status");
  expect(state.detail).toBe("Lobby could not reach the relay, or could not trust its certificate.");
  expect(state.check).toBe("Check again");
  expect(relay.connections()).toBe(1);
});

// ---- the Privacy page (Task 113). No test here clicks an enabled Show in Finder button, so the real Finder is never reached.

const NO_BACKUP = "No backup yet. Lobby makes one when it first changes your agent's settings.";
const at = (key: string) => `document.querySelector('[data-key="${key}"]')`;
const has = (id: number, key: string) => inView<boolean>(id, `!!${at(key)}`);
const clickKey = (id: number, key: string) => inView(id, `${at(key)}.click(); true`);

// The sidebar is drawn once the page has its first data, which after a restart can come after the view is ready.
async function toPrivacy(id: number): Promise<void> {
  await expect.poll(() => has(id, "side:privacy")).toBe(true);
  await clickKey(id, "side:privacy");
  await expect.poll(() => inView(id, "document.querySelector('.s-content h1')?.innerText")).toBe("Privacy");
}

// Esc, as the keyboard sends it, straight to the settings view: focusing the view would make Lobby the active app.
async function pressEscape(id: number): Promise<void> {
  await app!.evaluate(({ webContents }, wcId) => {
    const contents = webContents.fromId(wcId)!;
    contents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
    contents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
  }, id);
}

test("Clear asks once and then empties the list", async () => {
  const page = await launch();
  await firstFeed(page);
  const session = "00000000-0000-4000-8000-000000000002";
  const line = widget(page, "sessions-probe").getByText(`claude-code:${session} waiting`);
  await postHook(session);
  await expect(line).toBeVisible(FIRST_FEED);
  const id = await openFromBoard(page);
  await toPrivacy(id);

  // The first click only asks, in a dialog.
  const asking = () => inView<boolean>(id, "document.querySelector('dialog.s-confirm')?.open === true");
  await clickKey(id, "clear-sessions");
  await expect.poll(asking).toBe(true);
  expect(await inView(id, "document.querySelector('dialog.s-confirm h3').innerText")).toBe("Clear agent sessions?");
  await expect(line).toBeVisible();

  // Cancel says no, and nothing is cleared.
  await clickKey(id, "confirm:no");
  await expect.poll(asking).toBe(false);
  await expect(line).toBeVisible();

  // So does Esc, and the view stays open.
  await clickKey(id, "clear-sessions");
  await expect.poll(asking).toBe(true);
  await pressEscape(id);
  await expect.poll(asking).toBe(false);
  expect(await settingsId()).toBe(id);
  await expect(line).toBeVisible();

  // Only Clear clears, once the dialog has settled.
  await clickKey(id, "clear-sessions");
  await expect.poll(asking).toBe(true);
  await new Promise((r) => setTimeout(r, 500));
  await clickKey(id, "confirm:yes");
  await expect(line).toHaveCount(0);
  await expect.poll(asking).toBe(false);
  expect(JSON.parse(fs.readFileSync(path.join(userData, "snapshot.json"), "utf8"))).toEqual([]);
});

test("the opens line reads 0 after Clear and after a restart", async () => {
  test.setTimeout(60_000);
  fs.writeFileSync(path.join(userData, "opens.log"), `${[localDate(5), localDate(2)].join("\n")}\n`);
  const opened = (id: number) => inView<string>(id, `document.querySelector('[data-key="opened"] .d')?.innerText ?? ""`);
  let id = await openFromBoard(await launch());
  await toPrivacy(id);
  // Today's start is logged too.
  await expect.poll(() => opened(id)).toBe("3 in the last 14 days");

  await clickKey(id, "clear-opens");
  await expect.poll(() => inView(id, "document.querySelector('dialog.s-confirm h3')?.innerText ?? ''")).toBe("Clear the days you opened Lobby?");
  await new Promise((r) => setTimeout(r, 500));
  await clickKey(id, "confirm:yes");
  await expect.poll(() => opened(id)).toBe("0 in the last 14 days");

  id = await openFromBoard(await restart());
  await toPrivacy(id);
  await expect.poll(() => opened(id)).toBe("0 in the last 14 days");
});

test("with no backup the button is disabled", async () => {
  const backup = `${claudeSettings}.lobby-backup`;
  const page = await launch();
  const id = await openFromBoard(page);
  await toPrivacy(id);
  const detail = () => inView<string>(id, `${at("show-backups")}.closest(".x-set").querySelector(".d").innerText`);
  await expect.poll(detail).toBe(NO_BACKUP);
  expect(await inView(id, `${at("show-backups")}.disabled`)).toBe(true);
  expect(fs.existsSync(backup)).toBe(false);

  // Connect changes an existing settings file, so the installer saves the backup and pushes a status.
  fs.writeFileSync(claudeSettings, JSON.stringify({ model: "unrelated" }));
  await value(id, `harnessConnect("claude-code")`);
  expect(fs.existsSync(backup)).toBe(true);
  await expect.poll(() => inView(id, `${at("show-backups")}.disabled`), FIRST_FEED).toBe(false);
  expect(await detail()).toMatch(/^Saved on \d{1,2} [A-Z][a-z]+$/u);
});

test("privacy is undefined in the board's frame and in a widget's frame", async () => {
  const page = await launch();
  await firstFeed(page);
  const absent = () => {
    const w = window as unknown as Record<string, unknown> & { lobbyBoard?: object };
    return { lobbySettings: typeof w.lobbySettings, privacy: "privacy" in w || (w.lobbyBoard !== undefined && "privacy" in w.lobbyBoard) };
  };
  expect(await page.evaluate(absent)).toEqual({ lobbySettings: "undefined", privacy: false });
  const frame = await probeFrame(page);
  expect(await frame.evaluate(absent)).toEqual({ lobbySettings: "undefined", privacy: false });

  // Every key of window.lobby, at any depth, in a widget's frame.
  const keys = await frame.evaluate(() => {
    const found: string[] = [];
    const seen = new Set<unknown>();
    const walk = (value: unknown) => {
      if ((typeof value !== "object" && typeof value !== "function") || value === null || seen.has(value)) return;
      seen.add(value);
      for (const key of Object.keys(value)) {
        found.push(key);
        walk((value as Record<string, unknown>)[key]);
      }
    };
    walk((window as unknown as { lobby: unknown }).lobby);
    return found;
  });
  expect(keys.length).toBeGreaterThan(0);
  // window.lobby.showFolder is the microapp call of ADR 0033, not the settings one: the privacy
  // channel is refused from any frame but the settings view's (view.test.ts).
  const settingsOnly = PRIVACY_NAMES.filter((name) => name !== "showFolder");
  expect(keys.filter((key) => key === "privacy" || settingsOnly.includes(key))).toEqual([]);
});

// ---- the two rows the page dropped (Task 114, ADR 0031)

test("settings has no Gemini CLI row and no switch for invitation links", async () => {
  const id = await openFromBoard(await launch());
  const heading = () => inView(id, "document.querySelector('.s-content h1')?.innerText");
  const content = () => inView<string>(id, "document.querySelector('.s-content').innerText");

  // Agents: the Connected agents group is drawn, with no Gemini CLI row in it.
  await expect.poll(() => has(id, "side:agents")).toBe(true);
  await clickKey(id, "side:agents");
  await expect.poll(heading).toBe("Agents");
  await expect.poll(() => inView<string[]>(id, `[...document.querySelectorAll(".s-content .c-sh")].map((h) => h.textContent)`))
    .toContain("Connected agents");
  expect(await has(id, "sample-harness:gemini")).toBe(false);
  expect(await content()).not.toContain("Gemini CLI");

  // Shared sessions, hidden from the sidebar but drawn at its hash: Join with an invitation stays, the switch is gone.
  await inView(id, `location.hash = "#shared"; true`);
  await expect.poll(heading).toBe("Shared sessions");
  await expect.poll(() => has(id, "paste-invitation")).toBe(true);
  expect(await has(id, "open-links")).toBe(false);
  expect(await inView(id, `!!document.querySelector('[aria-label="Open invitation links in Lobby"]')`)).toBe(false);
  expect(await content()).not.toContain("Open invitation links");
});

// ---- the lobby command (Task 76). Each test launches with HOME at a temp folder of its own, so the launcher reads and
// writes only there.

const COMMAND_DETAIL = "Adds the lobby command, to make and check microapps from a terminal.";
const FOREIGN = "A lobby command that Lobby did not write is already in .local/bin. Lobby left it as it is.";
const PROFILE_LINE = 'export PATH="$HOME/.local/bin:$PATH"';

// The settings view with HOME at a new temp folder, once its row is drawn from the status it read. Before anything is
// clicked, the launcher must point into that folder, so a launch that did not get the temp HOME stops here.
async function commandView(onPath: boolean, before?: (file: string) => void): Promise<{ id: number; home: string; file: string }> {
  const home = temp("lobby-e2e-home-");
  const file = path.join(home, ".local", "bin", "lobby");
  before?.(file);
  const pathVar = onPath ? `${path.dirname(file)}:${process.env.PATH ?? ""}` : (process.env.PATH ?? "");
  const id = await openFromBoard(await launch({ HOME: home, PATH: pathVar }));
  expect((await value<{ path: string }>(id, "launcherStatus()")).path).toBe(path.join(home, ".local", "bin", "lobby"));
  await expect.poll(() => inView<boolean | null>(id, `${at("lobby-command")}?.disabled ?? null`)).toBe(false);
  return { id, home, file };
}

// The Terminal group's row, as the page draws it.
const commandRow = (id: number) => inView<{
  label: string; status: boolean; on: boolean; detail: string; button: string; top: boolean; note: string | null; code: string | null;
  error: string | null;
}>(id, `(() => {
  const row = ${at("lobby-command")}.closest(".x-set");
  return {
    label: row.querySelector(".grow > .l").textContent,
    status: row.querySelector(".s-status") !== null,
    on: row.querySelector(".grow > .l .s-status.on") !== null,
    detail: row.querySelector(".grow > .d").textContent,
    button: ${at("lobby-command")}.textContent,
    top: row.classList.contains("top"),
    note: row.querySelector(".s-note")?.textContent ?? null,
    code: row.querySelector(".s-note pre.c-code")?.textContent ?? null,
    error: row.querySelector(".grow > .d > .s-error")?.textContent ?? null,
  };
})()`);

const pageHtml = (id: number) => inView<string>(id, "document.body.innerHTML");

test("Install puts the launcher in place and the row says installed", async () => {
  const { id, home, file } = await commandView(true);
  expect(await commandRow(id)).toMatchObject({ detail: COMMAND_DETAIL, button: "Install", status: false, error: null });
  expect(fs.existsSync(file)).toBe(false);

  await clickKey(id, "lobby-command");
  await expect.poll(async () => (await commandRow(id)).button).toBe("Remove");
  const info = fs.lstatSync(file);
  expect(info.isFile()).toBe(true);
  expect(info.mode & 0o777).toBe(0o755);
  expect(fs.readFileSync(file, "utf8").split("\n")).toContain(MARKER);
  expect(await commandRow(id)).toMatchObject({
    label: expect.stringContaining("Installed"), on: true, detail: "~/.local/bin/lobby", top: false, note: null, code: null,
  });
  expect(await pageHtml(id)).not.toContain(home);
});

test("Remove takes it away", async () => {
  const { id, home, file } = await commandView(true);
  await clickKey(id, "lobby-command");
  await expect.poll(async () => (await commandRow(id)).button).toBe("Remove");
  expect(fs.existsSync(file)).toBe(true);
  expect(await pageHtml(id)).not.toContain(home);

  await clickKey(id, "lobby-command");
  await expect.poll(async () => (await commandRow(id)).button).toBe("Install");
  expect(fs.existsSync(file)).toBe(false);
  expect(await commandRow(id)).toMatchObject({ detail: COMMAND_DETAIL, status: false, error: null });
  expect(await pageHtml(id)).not.toContain(home);
});

test("a folder not on the path shows the note", async () => {
  const { id, home, file } = await commandView(false);
  await clickKey(id, "lobby-command");
  await expect.poll(async () => (await commandRow(id)).button).toBe("Remove");
  expect(fs.existsSync(file)).toBe(true);
  const shown = await commandRow(id);
  expect(shown).toMatchObject({ label: expect.stringContaining("Installed"), on: true, top: true, code: PROFILE_LINE });
  expect(shown.note).toMatch(/^The folder \.local\/bin is not on your PATH/);
  expect(await pageHtml(id)).not.toContain(home);
});

test("someone else's lobby file is left as it is and the row says so", async () => {
  const other = "#!/bin/sh\necho not Lobby's\n";
  const { id, home, file } = await commandView(true, (lobby) => {
    fs.mkdirSync(path.dirname(lobby), { recursive: true });
    fs.writeFileSync(lobby, other, { mode: 0o755 });
  });
  const before = fs.readFileSync(file);
  expect(await commandRow(id)).toMatchObject({ button: "Install", status: false, error: FOREIGN });
  expect((await commandRow(id)).detail.startsWith(COMMAND_DETAIL)).toBe(true);

  // The row is marked, so its redraw after the click's answer can be told from the one before it.
  await inView(id, `${at("lobby-command")}.closest(".x-set").dataset.before = "1"; true`);
  await clickKey(id, "lobby-command");
  await expect.poll(() => inView<string | null>(id, `${at("lobby-command")}.closest(".x-set").dataset.before ?? null`)).toBeNull();
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(fs.readFileSync(file)).toEqual(before);
  expect(await commandRow(id)).toMatchObject({ button: "Install", status: false, error: FOREIGN });
  expect(await pageHtml(id)).not.toContain(home);
});

test("a launch with no HOME of its own reads the lobby command from a temp home, not the real one", async () => {
  const id = await openFromBoard(await launch());
  const { path: file } = await value<{ path: string }>(id, "launcherStatus()");
  expect(file.endsWith(path.join(".local", "bin", "lobby"))).toBe(true);
  expect(file.startsWith(os.homedir() + path.sep)).toBe(false);
  expect(path.basename(path.dirname(path.dirname(path.dirname(file)))).startsWith("lobby-e2e-home-")).toBe(true);
});
