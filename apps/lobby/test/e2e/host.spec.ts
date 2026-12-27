import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Frame, type Page } from "@playwright/test";
import { launchLobby } from "./launch-lobby";

// Every launch gets temp folders of its own: the profile, a copy of the fixture microapps, and a Claude Code
// settings path that does not exist. Nothing here reads or writes a real one.
const fixtures = path.join(__dirname, "../fixtures/microapps");
const design = path.join(__dirname, "../../../../design");
const PROBE_KEY = "claude-code:00000000-0000-4000-8000-000000000001";
const FIRST_FEED = { timeout: 15_000 }; // the first state() can spend up to 5 s looking up the claude program

let temps: string[] = [];
let userData: string;
let microapps: string;
let app: ElectronApplication | undefined;

const temp = (prefix: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
};

test.beforeEach(() => {
  userData = temp("lobby-e2e-");
  microapps = path.join(temp("lobby-e2e-microapps-"), "microapps");
  fs.cpSync(fixtures, microapps, { recursive: true });
  // The saved layout: both fixture widgets, each at its first size.
  fs.writeFileSync(path.join(userData, "board.json"), JSON.stringify({
    widgets: [{ id: "sessions-probe", size: "medium" }, { id: "intruder", size: "small" }],
  }));
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  // Removed only after the app has exited: Chromium writes the profile during its own shutdown.
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps = [];
});

interface Launched { page: Page; problems: string[] }

async function launch(): Promise<Launched> {
  app = await launchLobby({
    args: ["."],
    env: {
      ...process.env,
      LOBBY_USER_DATA: userData,
      LOBBY_MICROAPPS_DIR: microapps,
      LOBBY_CLAUDE_SETTINGS: path.join(temp("lobby-e2e-claude-"), "settings.json"),
    },
  });
  const page = await app.firstWindow();
  // Policy violations and failed requests of the board page and the probe. The intruder breaks its policy on
  // purpose, so its own are left out.
  const problems: string[] = [];
  // A violation message names the policy it broke, which names the site of the page that broke it, or comes
  // from that page's own script.
  const intruders = (text: string) => text.includes("lobby-app://m-intruder") || text.includes("outside.invalid");
  page.on("console", (m) => {
    if (/Content Security Policy|Refused to/i.test(m.text()) && !intruders(m.text()) && !intruders(m.location().url)) {
      problems.push(`console: ${m.text()}`);
    }
  });
  page.on("requestfailed", (r) => { if (!intruders(r.frame().url())) problems.push(`failed: ${r.url()}`); });
  page.on("response", (r) => { if (r.status() >= 400 && !intruders(r.frame().url())) problems.push(`${r.status()}: ${r.url()}`); });
  return { page, problems };
}

async function frameOf(page: Page, id: string): Promise<Frame> {
  const handle = await page.locator(`iframe[data-microapp="${id}"]`).elementHandle();
  const frame = await handle?.contentFrame();
  if (!frame) throw new Error(`no frame for ${id}`);
  return frame;
}

const widget = (page: Page, id: string) => page.frameLocator(`iframe[data-microapp="${id}"]`);

// The probe's first feed has arrived once its granted line shows.
async function firstFeed(page: Page, granted = true): Promise<void> {
  await expect(widget(page, "sessions-probe").getByText(`granted: ${granted};`)).toBeVisible(FIRST_FEED);
}

async function intruderDone(page: Page): Promise<void> {
  await expect(widget(page, "intruder").locator("body[data-done=yes]")).toBeAttached(FIRST_FEED);
}

async function ingestUrl(): Promise<string> {
  const conf = path.join(userData, "ingest-claude-code.conf");
  await expect.poll(() => (fs.existsSync(conf) ? fs.readFileSync(conf, "utf8") : ""), FIRST_FEED)
    .toMatch(/^url = "http:\/\/127\.0\.0\.1:\d+\/hooks\/claude-code\/[0-9a-f]{64}"\n?$/);
  expect(fs.statSync(conf).mode & 0o777).toBe(0o600);
  return /"(.*)"/.exec(fs.readFileSync(conf, "utf8"))![1]!;
}

const hookFixture = () =>
  JSON.parse(fs.readFileSync(path.join(__dirname, "../fixtures/claude-code/hooks/PermissionRequest.json"), "utf8")) as Record<string, unknown>;

async function postHook(sessionId: string): Promise<void> {
  const response = await fetch(await ingestUrl(), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...hookFixture(), session_id: sessionId }),
  });
  expect(response.status).toBe(200);
}

const fetchStatus = (frame: Frame, url: string) =>
  frame.evaluate((u) => fetch(u).then((r) => r.status, (e: Error) => `failed ${e.name}`), url);

const read = (frame: Frame) => frame.evaluate(() => (window as unknown as { lobby: { sessions: { read(): Promise<unknown> } } }).lobby.sessions.read());

const copy = (frame: Frame, key: string) =>
  frame.evaluate((k) => (window as unknown as { lobby: { sessions: { copyResumeCommand(key: string): Promise<boolean> } } })
    .lobby.sessions.copyResumeCommand(k), key);

const setClipboard = (text: string) => app!.evaluate(({ clipboard }, t) => clipboard.writeText(t), text);
const getClipboard = () => app!.evaluate(({ clipboard }) => clipboard.readText());

test("the window opens on the board, and a widget of the saved layout is a frame with sandbox allow-scripts on its own site", async () => {
  const { page, problems } = await launch();
  expect(page.url()).toBe("lobby-app://board/");
  const probe = page.locator('iframe[data-microapp="sessions-probe"]');
  const intruder = page.locator('iframe[data-microapp="intruder"]');
  await expect(probe).toHaveAttribute("sandbox", "allow-scripts");
  await expect(probe).toHaveAttribute("src", "lobby-app://m-sessions-probe/widget.html");
  await expect(intruder).toHaveAttribute("sandbox", "allow-scripts");
  await expect(intruder).toHaveAttribute("src", "lobby-app://m-intruder/widget.html");
  await firstFeed(page);
  const frame = await frameOf(page, "sessions-probe");
  expect(frame.url()).toBe("lobby-app://m-sessions-probe/widget.html");
  expect(await frame.evaluate(() => origin)).toBe("null");
  await expect(widget(page, "sessions-probe").getByText("violations: none")).toBeVisible();
  // The board's own files all loaded under its policy: tokens.css, components.css and its built stylesheet apply, and its
  // script drew the cards.
  expect(await page.evaluate(() => document.styleSheets.length)).toBe(3);
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--lobby-space-16").trim())).toBe("16px");
  expect(await page.locator(".x-bar").evaluate((e) => getComputedStyle(e).paddingLeft))
    .toBe(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--lobby-board-bar-inset").trim()));
  await expect(page.locator(".x-widget")).toHaveCount(2);
  // The design system's fonts load from the board's own site, under the same policy.
  const fonts = await page.evaluate(async () => {
    const loaded = await Promise.all(['16px "Space Grotesk"', '700 16px "Space Grotesk"', '16px "Space Mono"', '700 16px "Space Mono"']
      .map((font) => document.fonts.load(font).then((faces) => faces.length)));
    return { loaded, bar: getComputedStyle(document.querySelector(".x-bar")!).fontFamily };
  });
  expect(fonts.loaded.every((n) => n > 0)).toBe(true);
  expect(fonts.bar).toMatch(/^"?Space Grotesk"?,/);
  expect(problems).toEqual([]);
});

test("a hook posted by the forwarding script shows in the sessions-probe widget within 500 ms", async () => {
  const { page } = await launch();
  await ingestUrl();
  // The address file is the app's; the script that reads it is copied beside it, as the installer does on connect.
  const script = path.join(userData, "hook-forward.sh");
  fs.copyFileSync(path.join(__dirname, "../../resources/hook-forward.sh"), script);
  fs.chmodSync(script, 0o700);
  await firstFeed(page);

  const fixture = fs.readFileSync(path.join(__dirname, "../fixtures/claude-code/hooks/PermissionRequest.json"));
  execFileSync("/bin/sh", [script, "claude-code"], { input: fixture });

  // The script has exited: the record must reach the widget within 500 ms.
  await expect(widget(page, "sessions-probe").getByText(`${PROBE_KEY} waiting`)).toBeVisible({ timeout: 500 });
});

test("the intruder's sessions read comes back not granted with empty lists", async () => {
  const { page } = await launch();
  await firstFeed(page);
  await postHook("00000000-0000-4000-8000-000000000001");
  await expect(widget(page, "sessions-probe").getByText(`${PROBE_KEY} waiting`)).toBeVisible();
  await intruderDone(page);
  await expect(widget(page, "intruder").getByText("sessions read: granted=false records=0 harnesses=0")).toBeVisible();
  expect(await read(await frameOf(page, "intruder"))).toEqual({ granted: false, records: [], harnesses: [] });
});

test("its copyResumeCommand returns false and the clipboard is unchanged", async () => {
  const { page } = await launch();
  await firstFeed(page);
  await postHook("00000000-0000-4000-8000-000000000001");
  await expect(widget(page, "sessions-probe").getByText(`${PROBE_KEY} waiting`)).toBeVisible();
  await intruderDone(page);
  await setClipboard("lobby-e2e-known-value");
  expect(await copy(await frameOf(page, "intruder"), PROBE_KEY)).toBe(false);
  expect(await getClipboard()).toBe("lobby-e2e-known-value");
});

test("the intruder cannot run a script or fetch a file from another microapp's site, nor fetch an outside address", async () => {
  const { page } = await launch();
  await intruderDone(page);
  const intruder = widget(page, "intruder");
  await expect(intruder.getByText(/^script from sessions-probe: did not run; blocked script-src/)).toBeVisible();
  await expect(intruder.getByText(/^fetch from sessions-probe: failed TypeError; blocked connect-src$/)).toBeVisible();
  await expect(intruder.getByText(/^fetch outside: failed TypeError; blocked connect-src$/)).toBeVisible();
  expect(await (await frameOf(page, "intruder")).evaluate(() => (window as unknown as { probeWatching?: boolean }).probeWatching)).toBeUndefined();
});

test("the intruder has no storage", async () => {
  const { page } = await launch();
  await intruderDone(page);
  await expect(widget(page, "intruder").getByText("storage: failed SecurityError")).toBeVisible();
  const outcome = await (await frameOf(page, "intruder")).evaluate(() => {
    try {
      return typeof localStorage.getItem("x");
    } catch (e) {
      return (e as Error).name;
    }
  });
  expect(outcome).toBe("SecurityError");
});

test("the intruder's frame, sent to another microapp's site, stays on its own: the main process stopped it, it is still the intruder, and its sessions read is still not granted", async () => {
  const { page } = await launch();
  // The board's policy allows the probe's site in a frame, so only the main process's guard can stop this one.
  const policy = await app!.evaluate(({ net }) => net.fetch("lobby-app://board/").then((r) => r.headers.get("content-security-policy")));
  expect(policy).toContain("lobby-app://m-sessions-probe");
  await firstFeed(page);
  await intruderDone(page);
  // The intruder's own script ran on after each of its three attempts, so its document was never replaced.
  await expect(widget(page, "intruder").getByText("navigate to sessions-probe 3 times: stayed on m-intruder")).toBeVisible();
  const frame = await frameOf(page, "intruder");
  expect(await frame.evaluate(() => location.href)).toBe("lobby-app://m-intruder/widget.html");
  // Still recognised as a microapp (an unknown frame is refused), and that microapp holds no grant.
  expect(await read(frame)).toEqual({ granted: false, records: [], harnesses: [] });
  expect(await read(await frameOf(page, "sessions-probe"))).toMatchObject({ granted: true });
});

test("the intruder's frame, sent to an outside address, ends as an empty document that runs no script", async () => {
  const { page } = await launch();
  await intruderDone(page);
  const handle = await page.locator('iframe[data-microapp="intruder"]').elementHandle();
  const before = await handle!.contentFrame();
  await before!.evaluate(() => { location.href = "http://outside.invalid/"; });
  await expect.poll(async () => {
    const frame = await handle!.contentFrame();
    return frame?.evaluate(() => document.querySelectorAll("li, script").length + ":" + (document.body?.textContent ?? "")).catch(() => "gone");
  }, { timeout: 10_000 }).toBe("0:");
  const after = (await handle!.contentFrame())!;
  // Whatever runs there is no microapp: a library call, if the library is there at all, is refused.
  const outcome = await after.evaluate(() => {
    const lobby = (window as unknown as { lobby?: { sessions: { read(): Promise<unknown> } } }).lobby;
    return lobby ? lobby.sessions.read().then(() => "answered", () => "refused") : "no library";
  });
  expect(["refused", "no library"]).toContain(outcome);
  expect(await after.evaluate(() => (window as unknown as { intruderRan?: boolean }).intruderRan)).toBeUndefined();
});

test("a library call from the intruder's nested frame is refused", async () => {
  const { page } = await launch();
  await intruderDone(page);
  await expect(widget(page, "intruder").getByText("nested frame library call: refused")).toBeVisible();
});

test("a microapp's own module script with an import, its stylesheet, its image and a fetch of its own file all work", async () => {
  const { page, problems } = await launch();
  const probe = widget(page, "sessions-probe");
  await expect(probe.getByText("own: module=imported css=applied image=loaded fetch=ok")).toBeVisible(FIRST_FEED);
  await expect(probe.getByText("violations: none")).toBeVisible();
  await intruderDone(page);
  await expect(widget(page, "intruder").getByText("own: module=imported")).toBeVisible();
  expect(problems).toEqual([]);
});

test("/_lobby/tokens.css is served inside a microapp's site, and a microapp's own file at that path is not", async () => {
  // A link inside the folder to its own _lobby/tokens.css, made in the temp copy.
  fs.symlinkSync("_lobby/tokens.css", path.join(microapps, "sessions-probe", "tokens-link.css"));
  const { page } = await launch();
  await firstFeed(page);
  const frame = await frameOf(page, "sessions-probe");
  const served = await frame.evaluate(() => fetch("/_lobby/tokens.css").then((r) => r.text()));
  expect(served).toBe(fs.readFileSync(path.join(design, "tokens.css"), "utf8"));
  expect(served).not.toContain("probe-own-tokens-marker");
  // Nor by a path that reaches it through a dot segment, nor through the link.
  expect(await frame.evaluate(() => fetch("x%2F..%2F_lobby/tokens.css").then((r) => r.text()))).toBe(served);
  expect(await fetchStatus(frame, "tokens-link.css")).toBe(404);
  // components.css, from Task 11, is served the same way; nothing else under /_lobby/ is, nor the microapp's own folder.
  expect(await frame.evaluate(() => fetch("/_lobby/components.css").then((r) => r.text())))
    .toBe(fs.readFileSync(path.join(design, "components.css"), "utf8"));
  expect(await fetchStatus(frame, "/_lobby/other.css")).toBe(404);
});

test("a path with .., a percent-encoded .., and a symlink inside the folder that points outside it each get 404", async () => {
  // The symlink is made in the temp copy, pointing at a temp file outside the microapp's folder.
  const outside = path.join(temp("lobby-e2e-outside-"), "outside.html");
  fs.writeFileSync(outside, "<!doctype html><p>outside</p>");
  fs.symlinkSync(outside, path.join(microapps, "sessions-probe", "link.html"));
  const { page } = await launch();
  await firstFeed(page);
  const frame = await frameOf(page, "sessions-probe");
  const site = "lobby-app://m-sessions-probe";
  expect(await fetchStatus(frame, `${site}/data.json`)).toBe(200);
  // Each names a file that exists: the intruder's widget, or the file the link points at.
  expect(await fetchStatus(frame, `${site}/../intruder/widget.html`)).toBe(404);
  expect(await fetchStatus(frame, `${site}/a/..%2F..%2Fintruder%2Fwidget.html`)).toBe(404);
  expect(await fetchStatus(frame, `${site}/%2e%2e%2fintruder%2fwidget.html`)).toBe(404);
  expect(await fetchStatus(frame, `${site}/%2E%2E/intruder/widget.html`)).toBe(404);
  expect(await fetchStatus(frame, `${site}/link.html`)).toBe(404);
});

test("the feed's harness entries hold only id and state", async () => {
  const { page } = await launch();
  await firstFeed(page);
  const feed = await read(await frameOf(page, "sessions-probe")) as { granted: boolean; harnesses: object[] };
  expect(feed.granted).toBe(true);
  expect(feed.harnesses.length).toBeGreaterThan(0);
  for (const entry of feed.harnesses) expect(Object.keys(entry).sort()).toEqual(["id", "state"]);
});

test("the board page has no harness, config or settings call on any of its globals", async () => {
  const { page } = await launch();
  await firstFeed(page);
  const keys = await page.evaluate(() => Object.keys((window as unknown as { lobbyBoard: object }).lobbyBoard).sort());
  expect(keys).toEqual(["addFromCommunity", "addMaking", "changeMaking", "chrome", "community", "communityHere", "communityTab", "copyDocs", "copyInvitation", "copyRequest", "deleteMaking", "docs", "docsTab", "editing",
    "fixMaking", "homeMenu", "leaveSession", "makeApp", "making", "makingAgent", "microapps", "moveTab", "onBoard", "onEditLayout", "onFullScreen", "onGoHome", "onMaking", "onOpenCommunity",
    "onOpenDocs", "onPanelWidth", "onSurface", "onUpdates", "openBehind", "openSettings", "openUpdate", "prepareSettings", "removeFromSession", "retryMaking", "run", "separate", "session",
    "setPanelWidth", "showHome", "splitDrop", "splitHover", "splitRatio", "stopMaking", "surfaceMenu", "tryMaking", "updates"]);
  const globals = await page.evaluate(() =>
    Object.getOwnPropertyNames(window).filter((name) => {
      if (name === "lobby" || name === "lobbySkeleton") return true;
      if (!/harness|config/i.test(name)) return false;
      // The browser's own interfaces, such as USBConfiguration, are constructors whose prototype carries their
      // name; a bridged function also prints as native code, so that test alone would let one through.
      const value = (window as unknown as Record<string, unknown>)[name];
      return !(typeof value === "function" && (value as { prototype?: Record<symbol, unknown> }).prototype?.[Symbol.toStringTag] === name);
    }));
  expect(globals).toEqual([]);
});

test("window.lobbyBoard is undefined in a widget's frame, and window.lobby is undefined in the board's frame", async () => {
  const { page } = await launch();
  await firstFeed(page);
  const frame = await frameOf(page, "sessions-probe");
  expect(await frame.evaluate(() => typeof (window as unknown as { lobbyBoard?: unknown }).lobbyBoard)).toBe("undefined");
  expect(await frame.evaluate(() => typeof (window as unknown as { lobby?: unknown }).lobby)).toBe("object");
  expect(await page.evaluate(() => typeof (window as unknown as { lobby?: unknown }).lobby)).toBe("undefined");
  expect(await page.evaluate(() => typeof (window as unknown as { lobbyBoard?: unknown }).lobbyBoard)).toBe("object");
});

// settings:usage, called as a frame would call it: the settings view's own, or a widget's. A widget's preload has no
// such call, so the registered handler is called with that frame. Settings is opened first, so its view exists.
async function usageAs(page: Page, who: "settings" | "widget"): Promise<unknown> {
  await page.evaluate(() => (window as unknown as { lobbyBoard: { openSettings(): void } }).lobbyBoard.openSettings());
  await expect.poll(() => app!.evaluate(({ webContents }) => webContents.getAllWebContents()
    .some((w) => w.getURL().startsWith("lobby-app://settings/"))), { timeout: 15_000 }).toBe(true);
  return app!.evaluate(async ({ BrowserWindow, webContents, ipcMain }, who) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (event: unknown) => unknown> })._invokeHandlers;
    const handle = handlers.get("settings:usage")!;
    const frame = who === "settings"
      ? webContents.getAllWebContents().find((w) => w.getURL().startsWith("lobby-app://settings/"))!.mainFrame
      : BrowserWindow.getAllWindows()[0]!.webContents.mainFrame.frames.find((f) => f.url.startsWith("lobby-app://m-sessions-probe/"))!;
    return Promise.resolve().then(() => handle({ senderFrame: frame })).catch((e: Error) => e.message);
  }, who);
}

test("settings:usage names a microapp whose widget is on the board, with a memory above zero", async () => {
  const { page } = await launch();
  await firstFeed(page);
  const entries = await usageAs(page, "settings") as { id: string; memoryMB: number; cpuPercent: number }[];
  expect(entries.find((u) => u.id === "sessions-probe")?.memoryMB).toBeGreaterThan(0);
  for (const entry of entries) {
    expect(Object.keys(entry).sort()).toEqual(["cpuPercent", "id", "memoryMB"]);
    expect(["intruder", "sessions-probe"]).toContain(entry.id);
  }
});

test("settings:usage is refused from a widget's frame, and the board has no usage call", async () => {
  const { page } = await launch();
  await firstFeed(page);
  expect(await page.evaluate(() => typeof (window as unknown as { lobbyBoard: { usage?: unknown } }).lobbyBoard.usage)).toBe("undefined");
  expect(await usageAs(page, "widget")).toBe("This call is not allowed from this page.");
});

test("board:chrome is refused from a widget's frame and answered for the board", async () => {
  const { page } = await launch();
  await firstFeed(page);
  // A widget's preload has no chrome call, so the registered handler is called with the widget's own frame.
  const outcome = await app!.evaluate(async ({ BrowserWindow, ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (event: unknown) => unknown> })._invokeHandlers;
    const handle = handlers.get("board:chrome")!;
    const mainFrame = BrowserWindow.getAllWindows()[0]!.webContents.mainFrame;
    const widgetFrame = mainFrame.frames.find((f) => f.url.startsWith("lobby-app://m-sessions-probe/"))!;
    const fromWidget = await Promise.resolve().then(() => handle({ senderFrame: widgetFrame })).then(() => "answered", (e: Error) => e.message);
    const fromBoard = await handle({ senderFrame: mainFrame }) as { barHeight: number; inset: number; fullScreen: boolean };
    return { fromWidget, fromBoard: typeof fromBoard.barHeight === "number" && typeof fromBoard.fullScreen === "boolean" };
  });
  expect(outcome).toEqual({ fromWidget: "This call is not allowed from this page.", fromBoard: true });
});

test("the main process starts no timer for usage", async () => {
  test.setTimeout(60_000);
  const { page } = await launch();
  await firstFeed(page);
  // Only a microapp's settings page asks for usage, and none is open: only this test asks.
  // Counted in the main process, by wrapping the call usage() makes.
  await app!.evaluate(({ app: electronApp }) => {
    const read = electronApp.getAppMetrics.bind(electronApp);
    const counter = globalThis as unknown as { metricsCalls: number };
    counter.metricsCalls = 0;
    electronApp.getAppMetrics = () => {
      counter.metricsCalls += 1;
      return read();
    };
  });
  const calls = () => app!.evaluate(() => (globalThis as unknown as { metricsCalls: number }).metricsCalls);
  await new Promise((resolve) => setTimeout(resolve, 10_000));
  expect(await calls()).toBe(0);
  await usageAs(page, "settings");
  expect(await calls()).toBe(1);
});

test("the sessions-probe copies claude --resume <id> for a Claude Code session, and refuses a session whose id holds a space, a semicolon or a dollar sign", async () => {
  const { page } = await launch();
  await firstFeed(page);
  const plain = "plain-Session_01";
  const odd = ["has space", "semi;colon", "dollar$sign"];
  for (const id of [plain, ...odd]) {
    await postHook(id);
    await expect(widget(page, "sessions-probe").getByText(`claude-code:${id} waiting`)).toBeVisible();
  }
  const frame = await frameOf(page, "sessions-probe");

  await setClipboard("lobby-e2e-known-value");
  expect(await copy(frame, `claude-code:${plain}`)).toBe(true);
  expect(await getClipboard()).toBe(`claude --resume ${plain}`);

  for (const id of odd) {
    await setClipboard("lobby-e2e-known-value");
    expect(await copy(frame, `claude-code:${id}`), id).toBe(false);
    expect(await getClipboard(), id).toBe("lobby-e2e-known-value");
  }
});

test("with the probe's sessions grant off in grants.json its feed is not granted and holds no record", async () => {
  fs.writeFileSync(path.join(userData, "grants.json"), JSON.stringify({ "sessions-probe": { sessions: false }, "intruder": {} }));
  const { page } = await launch();
  await firstFeed(page, false);
  await postHook("00000000-0000-4000-8000-000000000001");
  const frame = await frameOf(page, "sessions-probe");
  expect(await read(frame)).toEqual({ granted: false, records: [], harnesses: [] });
  await expect(widget(page, "sessions-probe").getByText(PROBE_KEY)).toHaveCount(0);
  await expect(widget(page, "sessions-probe").getByText("granted: false; harnesses: none")).toBeVisible();
});

test("a page asking for the microphone is refused", async () => {
  const { page } = await launch();
  const outcome = await page.evaluate(() =>
    navigator.mediaDevices.getUserMedia({ audio: true }).then(
      () => "granted",
      (error: Error) => error.name,
    ),
  );
  expect(outcome).toBe("NotAllowedError");
});
