import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Frame, type Page } from "@playwright/test";
import type { Session } from "electron";
import { clearPageStorage } from "../../src/main/host/scheme";
import { launchLobby } from "./launch-lobby";

// Every test gets temp folders of its own, as surfaces.spec.ts does. Chromium's fake media device stands in for
// the camera and the microphone, so nothing here touches a real one; its permission prompt is never skipped, so
// every answer to a page with an origin of its own is Lobby's handler's. Each test writes media-probe's switches
// itself: the fixtures are copied in as the shipped folder, which would otherwise hold both at first sight.
const fixtures = path.join(__dirname, "../fixtures/microapps");
const PAGE = "lobby-app://m-media-probe/page.html";
const SETTINGS_URL = "lobby-app://settings/";
const LOADED = { timeout: 15_000 };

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
  fs.writeFileSync(path.join(userData, "board.json"), JSON.stringify({ widgets: [{ id: "media-probe", size: "small" }] }));
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  // Removed only after the app has exited: Chromium writes the profile during its own shutdown.
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps = [];
});

async function launch(switches: Record<string, boolean>, env: Record<string, string> = {}): Promise<Page> {
  fs.writeFileSync(path.join(userData, "grants.json"), JSON.stringify({ "media-probe": switches }));
  app = await launchLobby({
    args: ["--use-fake-device-for-media-stream", "."],
    env: {
      ...process.env,
      LOBBY_USER_DATA: userData,
      LOBBY_MICROAPPS_DIR: microapps,
      LOBBY_CLAUDE_SETTINGS: path.join(temp("lobby-e2e-claude-"), "settings.json"),
      ...env,
    },
  });
  const board = await app.firstWindow();
  await expect.poll(() => board.evaluate(() => typeof (window as unknown as { lobbyBoard?: unknown }).lobbyBoard)).toBe("object");
  return board;
}

type Run = (name: string, input?: unknown) => Promise<{ ok: boolean; value?: unknown; reason?: string }>;
const run = (board: Page, name: string, input?: unknown) =>
  board.evaluate(([n, i]) => (window as unknown as { lobbyBoard: { run: Run } }).lobbyBoard.run(n as string, i), [name, input] as const);

const openOf = async (board: Page, id: string) =>
  ((await run(board, "list_microapps")).value as { id: string; open: string }[]).find((m) => m.id === id)!.open;

// A full page, opened by the board's command and found by the address it loaded.
async function openPage(board: Page, id = "media-probe", where: "inside" | "outside" = "inside"): Promise<Page> {
  expect(await run(board, "open_microapp", { id, where })).toEqual({ ok: true, value: { id, where } });
  const url = `lobby-app://m-${id}/page.html`;
  let found: Page | undefined;
  await expect.poll(() => {
    found = app!.windows().find((p) => !p.isClosed() && p.url() === url);
    return found !== undefined;
  }, LOADED).toBe(true);
  await found!.waitForLoadState("load");
  return found!;
}

async function widgetFrame(board: Page): Promise<Frame> {
  await expect(board.frameLocator('iframe[data-microapp="media-probe"]').locator("body[data-done=yes]")).toBeAttached(LOADED);
  const frame = await (await board.locator('iframe[data-microapp="media-probe"]').elementHandle())?.contentFrame();
  if (!frame) throw new Error("no frame for media-probe");
  return frame;
}

type Asked = { ok: true; tracks: { kind: string; readyState: string }[] } | { ok: false; error: string };
const ask = (where: Page | Frame, constraints: MediaStreamConstraints) =>
  where.evaluate((c) => (window as unknown as { ask(c: MediaStreamConstraints): Promise<Asked> }).ask(c), constraints);

// Refused by Lobby's handler. A frame with an opaque origin is refused by Chromium before any handler is asked,
// with a SecurityError.
const refused = { ok: false, error: "NotAllowedError" };
const opaqueRefused = { ok: false, error: "SecurityError" };
const live = { ok: true, tracks: [{ kind: "video", readyState: "live" }] };

const originOf = (where: Page | Frame) => where.evaluate(() => self.origin);

// The contents id and process id of the open page at an address.
const contentsOf = (url: string) => app!.evaluate(({ webContents }, u) => {
  const c = webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL().startsWith(u));
  return c ? { id: c.id, pid: c.getOSProcessId() } : undefined;
}, url);

const contentsGone = (id: number) => app!.evaluate(({ webContents }, wcId) => {
  const c = webContents.fromId(wcId);
  return c === undefined || c.isDestroyed();
}, id);

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// The settings view, opened from the board, and one window.lobbySettings call in it with its rejection kept as a
// value, as settings-view.spec.ts does.
async function openSettings(board: Page): Promise<number> {
  await board.evaluate(() => (window as unknown as { lobbyBoard: { openSettings(): void } }).lobbyBoard.openSettings());
  let id: number | undefined;
  await expect.poll(async () => {
    id = await app!.evaluate(({ webContents }, url) => webContents.getAllWebContents().find((w) => w.getURL().startsWith(url))?.id, SETTINGS_URL);
    if (id === undefined) return "none";
    return inView<string>(id, "typeof window.lobbySettings").catch(() => "loading");
  }, LOADED).toBe("object");
  return id!;
}

const inView = <T>(id: number, code: string): Promise<T> => app!.evaluate(({ webContents }, [wcId, js]) => {
  const contents = webContents.fromId(wcId as number);
  if (!contents) throw new Error("the settings view is gone");
  return contents.executeJavaScript(js as string);
}, [id, code] as const) as Promise<T>;

const settings = (id: number, call: string) => inView<{ ok: true; value: unknown } | { ok: false; error: string }>(id,
  `Promise.resolve().then(() => window.lobbySettings.${call}).then((value) => ({ ok: true, value }), (e) => ({ ok: false, error: String(e) }))`);

const grantsFile = () => JSON.parse(fs.readFileSync(path.join(userData, "grants.json"), "utf8"));

test("a full page with camera off is refused, and a widget is refused whatever its switches say", async () => {
  const board = await launch({ camera: false, microphone: true });
  const page = await openPage(board);
  expect(await ask(page, { video: true })).toEqual(refused);

  // The handler was asked, and asks the grant at each request: the same page, the camera switched on, gets a track.
  const view = await openSettings(board);
  expect(await settings(view, `setPermission("media-probe", "camera", true)`)).toEqual({ ok: true, value: undefined });
  expect(await openOf(board, "media-probe")).toBe("inside");
  expect(await ask(page, { video: true })).toEqual(live);

  // The widget, with both switches on: what its full page is allowed. Its origin is opaque, so Chromium refuses it.
  const widget = await widgetFrame(board);
  expect(await originOf(widget)).toBe("null");
  for (const constraints of [{ video: true }, { audio: true }, { video: true, audio: true }]) {
    expect(await ask(widget, constraints)).toEqual(opaqueRefused);
  }
});

test("with camera on the full page gets a video track and no audio track", async () => {
  const page = await openPage(await launch({ camera: true, microphone: false }));
  expect(await ask(page, { video: true })).toEqual(live);
  expect(await ask(page, { audio: true })).toEqual(refused);
  expect(await ask(page, { video: true, audio: true })).toEqual(refused);
});

test("switching camera off stops the track it had", async () => {
  const board = await launch({ camera: true, microphone: false });
  const page = await openPage(board);
  expect(await ask(page, { video: true })).toEqual(live);
  const { id, pid } = (await contentsOf(PAGE))!;
  expect(alive(pid)).toBe(true);

  const view = await openSettings(board);
  expect(await settings(view, `setPermission("media-probe", "camera", false)`)).toEqual({ ok: true, value: undefined });

  await expect.poll(() => contentsGone(id)).toBe(true);
  await expect.poll(() => alive(pid)).toBe(false);
  expect(await openOf(board, "media-probe")).toBe("no");
  expect(grantsFile()["media-probe"]).toMatchObject({ camera: false });
});

test("a camera page's origin is its own site, and its widget's and the page of a microapp that declares neither are opaque", async () => {
  const board = await launch({ camera: false, microphone: false });
  expect(await originOf(await widgetFrame(board))).toBe("null");
  expect(await originOf(await openPage(board))).toBe("lobby-app://m-media-probe");
  expect(await originOf(await openPage(board, "keeps-state", "outside"))).toBe("null");
  // Another microapp that declares the camera gets a site of its own, not media-probe's.
  expect(await originOf(await openPage(board, "full-manifest", "outside"))).toBe("lobby-app://m-full-manifest");
});

test("another microapp's page cannot read a camera page's localStorage or IndexedDB", async () => {
  const board = await launch({ camera: false, microphone: false });
  const page = await openPage(board);
  expect(await page.evaluate(() => new Promise<string>((resolve, reject) => {
    localStorage.setItem("probe", "kept");
    const open = indexedDB.open("probe-db", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("notes");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const put = open.result.transaction("notes", "readwrite").objectStore("notes").put("kept", "note");
      put.onsuccess = () => resolve(localStorage.getItem("probe")!);
      put.onerror = () => reject(put.error);
    };
  }))).toBe("kept");

  // A page with an origin of its own sees its own, empty storage.
  const other = await openPage(board, "full-manifest", "outside");
  expect(await other.evaluate(async () => ({
    item: localStorage.getItem("probe"),
    length: localStorage.length,
    databases: (await indexedDB.databases()).map((d) => d.name),
  }))).toEqual({ item: null, length: 0, databases: [] });

  // An opaque page has no storage at all.
  const opaque = await openPage(board, "keeps-state", "outside");
  expect(await opaque.evaluate(() => {
    try {
      return String(localStorage.length);
    } catch (e) {
      return (e as Error).name;
    }
  })).toBe("SecurityError");

  // The camera page's own storage is still there.
  expect(await page.evaluate(async () => ({ item: localStorage.getItem("probe"), databases: (await indexedDB.databases()).map((d) => d.name) })))
    .toEqual({ item: "kept", databases: ["probe-db"] });
});

// A page's storage: one localStorage item, one IndexedDB database and one file in its origin private file system,
// written or read.
const writeStorage = (page: Page) => page.evaluate(async () => {
  localStorage.setItem("probe", "kept");
  await new Promise<void>((resolve, reject) => {
    const open = indexedDB.open("probe-db", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("notes");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      open.result.close();
      resolve();
    };
  });
  const file = await (await navigator.storage.getDirectory()).getFileHandle("probe.txt", { create: true });
  const writable = await file.createWritable();
  await writable.write("kept");
  await writable.close();
});
const readStorage = (page: Page) => page.evaluate(async () => {
  const files: string[] = [];
  const dir = await navigator.storage.getDirectory() as unknown as { keys(): AsyncIterable<string> };
  for await (const name of dir.keys()) files.push(name);
  return { item: localStorage.getItem("probe"), databases: (await indexedDB.databases()).map((d) => d.name), files };
});
const kept = { item: "kept", databases: ["probe-db"], files: ["probe.txt"] };

test("clearPageStorage empties a camera page's storage and leaves another microapp's", async () => {
  const board = await launch({ camera: false, microphone: false });
  await writeStorage(await openPage(board));
  await writeStorage(await openPage(board, "full-manifest", "outside"));
  for (const id of ["media-probe", "full-manifest"]) expect(await run(board, "close_microapp", { id })).toMatchObject({ ok: true });

  // The function runs here, in the test's process, with a session that records what it asks for; the same request
  // is then made of the app's own session. A shipped microapp cannot be removed, so no command reaches it here;
  // settings.test.ts shows removal calls it.
  const asked: unknown[] = [];
  await clearPageStorage({ clearStorageData: async (options: unknown) => { asked.push(options); } } as unknown as Session, "media-probe");
  expect(asked).toHaveLength(1);
  await app!.evaluate(({ session }, options) => session.defaultSession.clearStorageData(options as Electron.ClearStorageDataOptions), asked[0]);

  expect(await readStorage(await openPage(board))).toEqual({ item: null, databases: [], files: [] });
  expect(await readStorage(await openPage(board, "full-manifest", "outside"))).toEqual(kept);
});

test("a camera page's own origin comes back opaque when it goes back to its first entry or is reloaded", async () => {
  const board = await launch({ camera: false, microphone: false });
  const page = await openPage(board);
  expect(await originOf(page)).toBe("lobby-app://m-media-probe");
  const { id } = (await contentsOf(PAGE))!;

  // Away to another file of its site, then back: Chromium sends the first load's mark again, which has been used.
  await page.evaluate(() => { location.href = "/page.js"; });
  await expect.poll(() => page.url()).toBe("lobby-app://m-media-probe/page.js");
  await page.evaluate(() => history.back());
  await expect.poll(() => page.url()).toBe(PAGE);
  await page.waitForLoadState("load");
  expect(await originOf(page)).toBe("null");

  // The host's own reload of the contents sends it again too.
  const reloaded = page.waitForEvent("load");
  await app!.evaluate(({ webContents }, wcId) => webContents.fromId(wcId)!.reload(), id);
  await reloaded;
  expect(await originOf(page)).toBe("null");
});

test("a camera page's worker reaches its granted domain as the page does, and is cancelled once the microapp does not hold it", async () => {
  // As network.spec.ts does: a made-up name mapped to a public documentation address (TEST-NET-3), and every request
  // that gets past Lobby's guard recorded and cancelled at the send stage, so no socket is opened. The certificate is
  // only what the test network needs to be switched on; nothing reaches a server.
  const certs = temp("lobby-e2e-cert-");
  const certFile = path.join(certs, "cert.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", path.join(certs, "key.pem"), "-out", certFile,
    "-days", "1", "-subj", "/CN=lobby-e2e"], { stdio: "ignore" });
  const board = await launch({ camera: false, microphone: false, "domain:granted.example.com": true },
    { LOBBY_TEST_HOST_RULES: "MAP granted.example.com 203.0.113.7:443", LOBBY_TEST_CERT: certFile });
  await app!.evaluate(({ session }) => {
    const sent: string[] = [];
    (globalThis as unknown as { sent: string[] }).sent = sent;
    session.defaultSession.webRequest.onBeforeSendHeaders((details, callback) => {
      if (!details.url.startsWith("https://granted.example.com/")) return callback({});
      sent.push(details.url);
      callback({ cancel: true });
    });
  });
  const sent = () => app!.evaluate(() => (globalThis as unknown as { sent: string[] }).sent);

  const page = await openPage(board);
  type Fetched = { ok: boolean; error?: string; violations: string[] };
  const fromWorker = (url: string) => page.evaluate((u) => new Promise<Fetched>((resolve) => {
    const w = window as unknown as { probeWorker?: Worker };
    w.probeWorker ??= new Worker("worker.js");
    w.probeWorker.onmessage = (e) => resolve(e.data as Fetched);
    w.probeWorker.postMessage(u);
  }), url);

  // Granted: the guard names the worker's request as the page's and lets it through to the send stage.
  expect(await fromWorker("https://granted.example.com/first")).toEqual({ ok: false, error: "TypeError", violations: [] });
  expect(await sent()).toEqual(["https://granted.example.com/first"]);

  // Switched off: the page stays open, as only the camera and the microphone close it, and loads again (ADR 0110). Its
  // old worker ends with the old document, and its new one's policy no longer names the domain. What the guard does
  // with a request made in between is network-guard.test.ts's.
  await page.evaluate("window.before = true");
  const view = await openSettings(board);
  expect(await settings(view, `setPermission("media-probe", "domain:granted.example.com", false)`)).toEqual({ ok: true, value: undefined });
  await expect.poll(() => page.evaluate("window.before === undefined && document.body.dataset.done === 'yes'").catch(() => false), LOADED).toBe(true);
  expect(await openOf(board, "media-probe")).toBe("inside");
  expect(await fromWorker("https://granted.example.com/second")).toMatchObject({ ok: false, error: "TypeError" });
  // The worker hears of a violation just after its fetch is refused, so the next answer holds it.
  await expect.poll(async () => (await fromWorker("https://granted.example.com/third")).violations).toContain("connect-src https://granted.example.com/second");
  expect(await sent()).toEqual(["https://granted.example.com/first"]);
});

// media-probe, declaring the screen too, in this test's own copy.
function declareScreen(): void {
  const file = path.join(microapps, "media-probe", "lobby.json");
  const manifest = JSON.parse(fs.readFileSync(file, "utf8")) as { permissions: string[] };
  fs.writeFileSync(file, JSON.stringify({ ...manifest, permissions: [...manifest.permissions, "screen"] }));
}

// Chromium's older way to ask for the whole screen, which opens no picker (ADR 0092). Several at once, as a page that
// hopes to win a race would.
const oldCall = (page: Page) => page.evaluate(() => {
  const older = { video: { mandatory: { chromeMediaSource: "desktop" } } } as unknown as MediaStreamConstraints;
  return Promise.all([1, 2, 3].map(() => navigator.mediaDevices.getUserMedia(older)
    .then((s) => { console.log("got a screen"); return s.getVideoTracks()[0]!.readyState as string; }, (e: Error) => e.name)));
});

test("a page that asks for the screen by the older call gets no picture and is closed; with the switch off it is only refused", async () => {
  declareScreen();
  const board = await launch({ camera: true, screen: true });
  const page = await openPage(board);
  const said: string[] = [];
  page.on("console", (m) => said.push(m.text()));
  const { id } = (await contentsOf(PAGE))!;
  // The page goes before it has an answer, so the call ends with it.
  await expect(oldCall(page)).rejects.toThrow();
  await expect.poll(() => contentsGone(id)).toBe(true);
  await expect.poll(() => openOf(board, "media-probe")).toBe("no");
  expect(said).toEqual([]);

  // It opens again as any page does, and the camera is untouched by any of it.
  const again = await openPage(board);
  expect(await ask(again, { video: true })).toEqual(live);
  await app!.close();

  const off = await openPage(await launch({ camera: true, screen: false }));
  expect(await oldCall(off)).toEqual(["NotAllowedError", "NotAllowedError", "NotAllowedError"]);
});

test("getDisplayMedia where macOS's picker is missing shows nothing, and leaves the page open", async () => {
  test.skip(process.platform === "darwin", "macOS's own picker would open, and no test can answer it");
  declareScreen();
  const board = await launch({ screen: true });
  const page = await openPage(board);
  await page.bringToFront();
  await page.locator("body").click();
  expect(await page.evaluate(() => navigator.mediaDevices.getDisplayMedia({ video: true }).then(() => "shown", () => "refused"))).toBe("refused");
  expect(await openOf(board, "media-probe")).toBe("inside");
});
