import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Frame, type Page } from "@playwright/test";
import { testSessionSettings } from "../../src/main/sessions/settings";
import { launchLobby } from "./launch-lobby";

// Every launch gets temp folders of its own: the profile, a copy of the fixture microapps, a Claude Code settings path
// that does not exist, and the file the first-open dialog's stand-in writes a line to each time it is asked. Each test
// writes its relay address into the profile's sessions.json before launch, with the discovery service emptied. The
// relay is the real one from LOBBY_RELAY_BIN, started by the test on a free loopback port, or a bare loopback listener
// that counts connections. The tests that need the relay skip only when LOBBY_RELAY_BIN is unset, and fail when it
// names no file. Nothing here reads or writes a real file or reaches a real host.
const fixtures = path.join(__dirname, "../fixtures/microapps");
const BIN = process.env.LOBBY_RELAY_BIN;
const LOADED = { timeout: 15_000 };
const HOST_URL = "lobby-app://m-session-probe/_lobby/host.html";
const PAGE_URL = "lobby-app://m-session-probe/page.html";
const NOT_ALLOWED = "This call is not allowed from this page.";
const DECLINED = { ok: false, reason: "Opening a session was not allowed." };
const NAME = "Host";

// host.js keeps every event and every answer it gets, and answers each message with the same data, back to its sender.
const HOST_JS = `window.got = { joins: [], leaves: [], messages: [], sent: [] };
const host = window.lobby.host;
host.onJoin((person) => window.got.joins.push(person));
host.onLeave((participant) => window.got.leaves.push(participant));
host.onMessage((from, data) => {
  window.got.messages.push({ from, data });
  host.send(from, { echo: data }).then((result) => window.got.sent.push(result));
});
`;

let temps: string[] = [];
let relays: ChildProcess[] = [];
let userData: string;
let microapps: string;
let claudeSettings: string;
let asked: string;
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
  claudeSettings = path.join(temp("lobby-e2e-claude-"), "settings.json");
  asked = path.join(temp("lobby-e2e-asked-"), "asked");
  fs.writeFileSync(path.join(userData, "board.json"), JSON.stringify({ widgets: [] }));
  probe({});
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  for (const child of relays) child.kill();
  relays = [];
  // Removed only after the app has exited: Chromium writes the profile during its own shutdown.
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps = [];
});

// Asks the OS for a free loopback port.
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

const accepts = (port: number) => new Promise<boolean>((resolve) => {
  const socket = net.connect(port, "127.0.0.1");
  socket.once("connect", () => {
    socket.destroy();
    resolve(true);
  });
  socket.once("error", () => resolve(false));
});

// The real relay, on a free loopback port, until the test ends.
async function startRelay(): Promise<string> {
  if (!BIN || !fs.existsSync(BIN)) throw new Error("LOBBY_RELAY_BIN names no file");
  const port = await freePort();
  relays.push(spawn(BIN, [], { env: { ...process.env, LOBBY_RELAY_LISTEN: `127.0.0.1:${port}` }, stdio: "ignore" }));
  await expect.poll(() => accepts(port), { timeout: 10_000 }).toBe(true);
  return `ws://127.0.0.1:${port}`;
}

// A loopback listener standing in at the relay's address. It answers nothing and counts every connection.
async function countingListener(): Promise<{ relay: string; connections(): number; close(): Promise<void> }> {
  let count = 0;
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    count += 1;
    sockets.add(socket);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  return {
    relay: `ws://127.0.0.1:${port}`,
    connections: () => count,
    close: () => new Promise((resolve) => {
      for (const socket of sockets) socket.destroy();
      server.close(() => resolve());
    }),
  };
}

// This test's copy of session-probe: its manifest with the fields given, its host.js, and a page script if given.
function probe(fields: Record<string, unknown>, opts: { hostJs?: string; pageJs?: string; dir?: string } = {}): void {
  const dir = opts.dir ?? path.join(microapps, "session-probe");
  const manifest = path.join(dir, "lobby.json");
  fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest, "utf8")), ...fields }));
  fs.writeFileSync(path.join(dir, "host.js"), opts.hostJs ?? HOST_JS);
  if (opts.pageJs !== undefined) {
    fs.writeFileSync(path.join(dir, "page.js"), opts.pageJs);
    fs.writeFileSync(path.join(dir, "page.html"), fs.readFileSync(path.join(dir, "page.html"), "utf8")
      .replace("</head>", "<script src=\"page.js\" defer></script>\n</head>"));
  }
}

const writeSessions = (relay: string) =>
  fs.writeFileSync(path.join(userData, "sessions.json"), JSON.stringify({ relay, discovery: "", name: NAME }), { mode: 0o600 });

// answer "dialog": no stand-in, so Lobby's real dialog asks.
async function launch(answer: "allow" | "not-now" | "dialog", grants: Record<string, Record<string, boolean>> = { "session-probe": { "shared-sessions": true } }): Promise<Page> {
  fs.writeFileSync(path.join(userData, "grants.json"), JSON.stringify(grants));
  app = await launchLobby({
    args: ["."],
    env: {
      ...process.env,
      LOBBY_USER_DATA: userData,
      LOBBY_MICROAPPS_DIR: microapps,
      LOBBY_CLAUDE_SETTINGS: claudeSettings,
      ...(answer === "dialog" ? {} : { LOBBY_TEST_SESSION_ANSWER: answer }),
      LOBBY_TEST_SESSION_ASKED: asked,
      LOBBY_TEST_RELAY_LOOPBACK: "1",
      LOBBY_E2E_SESSIONS: "1",
    },
  });
  const board = await app.firstWindow();
  await expect.poll(() => board.evaluate(() => typeof (window as unknown as { lobbyBoard?: unknown }).lobbyBoard), LOADED).toBe("object");
  return board;
}

const askedLines = () => (fs.existsSync(asked) ? fs.readFileSync(asked, "utf8").split("\n").filter(Boolean) : []);

type Run = (name: string, input?: unknown) => Promise<{ ok: boolean; value?: unknown; reason?: string }>;
const run = (board: Page, name: string, input?: unknown) =>
  board.evaluate(([n, i]) => (window as unknown as { lobbyBoard: { run: Run } }).lobbyBoard.run(n as string, i), [name, input] as const);

// session-probe's full page, opened by the board's command and found by the address it loaded.
async function openPage(board: Page): Promise<Page> {
  expect(await run(board, "open_microapp", { id: "session-probe" })).toMatchObject({ ok: true });
  let found: Page | undefined;
  await expect.poll(() => {
    found = app!.windows().find((p) => !p.isClosed() && p.url() === PAGE_URL);
    return found !== undefined;
  }, LOADED).toBe(true);
  await found!.waitForLoadState("load");
  return found!;
}

// The page's window.lobby.shared, and its callbacks' calls kept on its window. undefined is kept as "undefined", which
// the page's values never are.
type Result = { ok: true } | { ok: false; reason: string };
const inPage = <T>(page: Page | Frame, code: string): Promise<T> => page.evaluate(code) as Promise<T>;
const listenIn = (page: Page) => inPage(page, `(() => {
  window.heard = { messages: [], changes: [] };
  window.lobby.shared.onMessage((data) => window.heard.messages.push(data));
  window.lobby.shared.onChange((now) => window.heard.changes.push(now === undefined ? "undefined" : now));
})()`);
const heard = (page: Page) => inPage<{ messages: unknown[]; changes: unknown[] }>(page, "window.heard");
const open = (page: Page) => inPage<Result>(page, "window.lobby.shared.open()");
const current = (page: Page) => inPage<unknown>(page, "window.lobby.shared.current().then((now) => now === undefined ? \"undefined\" : now)");
const leave = (page: Page) => inPage<unknown>(page, "window.lobby.shared.leave().then((v) => v === undefined ? \"undefined\" : v)");

// The host page's contents, found by the address it loaded.
const hostContents = () => app!.evaluate(({ webContents }, url) =>
  webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL() === url)?.id, HOST_URL);
const contentsGone = (id: number) => app!.evaluate(({ webContents }, wcId) => {
  const c = webContents.fromId(wcId);
  return c === undefined || c.isDestroyed();
}, id);

// Code run in the host page's own world, where host.js runs.
const inHost = <T>(code: string): Promise<T> => app!.evaluate(({ webContents }, [url, js]) => {
  const c = webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL() === url);
  if (!c) throw new Error("no host page");
  return c.executeJavaScript(js as string);
}, [HOST_URL, code] as const) as Promise<T>;
const hostGot = () => inHost<{ joins: unknown[]; leaves: unknown[]; messages: unknown[]; sent: unknown[] }>("window.got");

// A registered handler called by hand, as if the frame of the contents at the address had sent it.
const byHand = (channel: string, url: string, ...args: unknown[]) => app!.evaluate(({ ipcMain, webContents }, [ch, u, a]) => {
  const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (event: unknown, ...args: unknown[]) => unknown> })._invokeHandlers;
  const senderFrame = webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL() === u)!.mainFrame;
  return Promise.resolve().then(() => handlers.get(ch as string)!({ senderFrame }, ...(a as unknown[])))
    .then((value) => ({ accepted: value === undefined ? "undefined" : value }), (e: Error) => ({ refused: e.message }));
}, [channel, url, args] as const);

// The settings view, opened from the board, and one of its calls: window.lobbySettings in the view, or a registered
// handler called by hand with the view's frame for the one that takes a dropped file.
async function settingsView(board: Page): Promise<number> {
  await board.evaluate(() => (window as unknown as { lobbyBoard: { openSettings(): void } }).lobbyBoard.openSettings());
  let id: number | undefined;
  await expect.poll(async () => {
    id = await app!.evaluate(({ webContents }, url) => webContents.getAllWebContents().find((w) => w.getURL().startsWith(url))?.id,
      "lobby-app://settings/");
    if (id === undefined) return "none";
    return app!.evaluate(({ webContents }, wcId) => webContents.fromId(wcId)!.executeJavaScript("typeof window.lobbySettings"), id)
      .catch(() => "loading");
  }, LOADED).toBe("object");
  return id!;
}
const inSettings = <T>(id: number, code: string): Promise<T> =>
  app!.evaluate(({ webContents }, [wcId, js]) => webContents.fromId(wcId as number)!.executeJavaScript(js as string), [id, code] as const) as Promise<T>;
const importDropped = (id: number, folder: string) => app!.evaluate(({ ipcMain, webContents }, [wcId, dir]) => {
  const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (event: unknown, ...args: unknown[]) => unknown> })._invokeHandlers;
  return handlers.get("settings:import-dropped-folder")!({ senderFrame: webContents.fromId(wcId as number)!.mainFrame }, dir);
}, [id, folder] as const) as Promise<{ token?: string; refusal?: string }>;

test("the first open asks, and Not now opens nothing and no socket", async () => {
  test.setTimeout(60_000);
  const listener = await countingListener();
  try {
    writeSessions(listener.relay);
    const board = await launch("not-now");
    const page = await openPage(board);

    expect(await open(page)).toEqual(DECLINED);
    expect(askedLines()).toEqual(["asked"]);
    expect(listener.connections()).toBe(0);
    expect(await hostContents()).toBeUndefined();
    expect(await current(page)).toBe("undefined");
    // Declined, so nothing was kept: the next open asks again, and still nothing connects.
    expect(await open(page)).toEqual(DECLINED);
    expect(askedLines()).toEqual(["asked", "asked"]);
    expect(listener.connections()).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(userData, "sessions.json"), "utf8")).openAllowed).toBeUndefined();
  } finally {
    await listener.close();
  }
});

test("the first open asks in Lobby's own dialog: Not now opens nothing, Allow opens it", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(90_000);
  writeSessions(await startRelay());
  const board = await launch("dialog");
  const page = await openPage(board);
  const asks = () => app!.windows().filter((w) => !w.isClosed() && w.url().startsWith("lobby-app://ask/"));
  const dialog = async () => {
    await expect.poll(() => asks().length, LOADED).toBe(1);
    const w = asks()[0];
    await expect(w.locator("#a-title")).toHaveText(/wants to open sessions that other people can join\.$/, LOADED);
    return w;
  };

  const declined = open(page);
  let w = await dialog();
  await expect(w.locator("#a-session-actions")).toBeVisible();
  await w.locator("#a-not-now").click();
  expect(await declined).toEqual(DECLINED);
  expect(await hostContents()).toBeUndefined();

  // Watched from inside the dialog's page as soon as its document is ready, by what changes, not on a timer, so the
  // state the dialog first shows its title in is the one seen: [ms, title shown, Allow disabled].
  await app!.evaluate(({ app: electron }) => {
    electron.on("web-contents-created", (_event, contents) => {
      contents.on("dom-ready", () => {
        if (!contents.getURL().startsWith("lobby-app://ask/")) return;
        void contents.executeJavaScript(`(() => {
          const seen = window.armSeen = [];
          const note = () => { const yes = document.getElementById("a-open"); seen.push([performance.now(), document.getElementById("a-title").textContent !== "", yes.disabled]); };
          note();
          new MutationObserver(note).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["disabled"] });
        })()`);
      });
    });
  });
  const opened = open(page);
  w = await dialog();
  await expect(w.locator("#a-open")).toHaveText("Allow");
  await expect(w.locator("#a-open")).toBeEnabled(LOADED);
  const seen = await w.evaluate(() => (window as unknown as { armSeen: [number, boolean, boolean][] }).armSeen);
  const shown = seen.find(([, titled]) => titled);
  const armed = seen.find(([, titled, disabled]) => titled && !disabled);
  expect(shown?.[2]).toBe(true);
  expect(armed![0] - shown![0]).toBeGreaterThan(300);
  expect(armed![0] - shown![0]).toBeLessThan(1_500);
  await w.locator("#a-open").click();
  expect(await opened).toEqual({ ok: true });
  expect(await current(page)).toMatchObject({ role: "host" });
  // (the system's own dialog never showed: every ask was Lobby's window, and it's gone)
  await expect.poll(() => asks().length, LOADED).toBe(0);
});

test("copyInvitation copies the host's invitation only right after a click, and never returns it", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(60_000);
  writeSessions(await startRelay());
  const board = await launch("allow");
  const page = await openPage(board);
  const copy = () => inPage<Result>(page, "window.lobby.shared.copyInvitation()");
  // (run with no user gesture, as a page's own code is: Playwright's evaluate counts as a click)
  const noClick = <T>(code: string) => app!.evaluate(({ webContents }, [url, js]) =>
    webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL() === url)!.executeJavaScript(js as string, false), [PAGE_URL, code] as const) as Promise<T>;
  await app!.evaluate(({ clipboard }) => clipboard.writeText("before"));
  expect(await copy()).toEqual({ ok: false, reason: "This microapp is not in a session." });
  expect(await open(page)).toEqual({ ok: true });
  // (no click: refused in the preload, the clipboard untouched)
  await expect.poll(() => noClick("navigator.userActivation.isActive"), LOADED).toBe(false);
  expect(await noClick("window.lobby.shared.copyInvitation()")).toEqual({ ok: false, reason: "The invitation is copied only right after the person clicks or presses a key." });
  expect(await app!.evaluate(({ clipboard }) => clipboard.readText())).toBe("before");
  await page.locator("body").click();
  expect(await copy()).toEqual({ ok: true });
  const text = await app!.evaluate(({ clipboard }) => clipboard.readText());
  expect(text).not.toBe("before");
  expect(await app!.evaluate(() =>
    (globalThis as unknown as { lobbyE2eSessions: { invitation(id: string): string | undefined } }).lobbyE2eSessions.invitation("session-probe"))).toBe(text);
});

test("Allow starts host.js and current() says host", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(60_000);
  writeSessions(await startRelay());
  const board = await launch("allow");
  const page = await openPage(board);

  expect(await open(page)).toEqual({ ok: true });
  expect(askedLines()).toEqual(["asked"]);
  expect(await hostContents()).toBeDefined();
  expect(await inHost("typeof window.got")).toBe("object");
  const now = await current(page) as Record<string, unknown>;
  expect(now).toEqual({ role: "host", you: 0, state: "live", people: [{ participant: 0, name: NAME }], path: "relay" });
  expect(Object.keys(now).sort()).toEqual(["path", "people", "role", "state", "you"]);
  expect(await inHost("window.lobby.host.people()")).toEqual([{ participant: 0, name: NAME }]);
});

test("a second open does not ask again", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(90_000);
  writeSessions(await startRelay());
  let board = await launch("allow");
  let page = await openPage(board);

  expect(await open(page)).toEqual({ ok: true });
  expect(askedLines()).toEqual(["asked"]);
  expect(await leave(page)).toBe("undefined");
  expect(await open(page)).toEqual({ ok: true });
  expect(askedLines()).toEqual(["asked"]);
  // While a session is open, another open is refused in the service's words, and nobody is asked.
  expect(await open(page)).toEqual({ ok: false, reason: "That microapp is already in a session." });
  expect(askedLines()).toEqual(["asked"]);
  expect(await leave(page)).toBe("undefined");

  // The yes is kept in sessions.json, so a new run of Lobby does not ask either.
  await app!.close();
  board = await launch("allow");
  page = await openPage(board);
  expect(await open(page)).toEqual({ ok: true });
  expect(askedLines()).toEqual(["asked"]);
  expect((fs.statSync(path.join(userData, "sessions.json")).mode & 0o777)).toBe(0o600);
});

test("the first open with relay-only off keeps the address notice once allowed", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(90_000);
  writeSessions(await startRelay());
  const saved = () => JSON.parse(fs.readFileSync(path.join(userData, "sessions.json"), "utf8"));
  let board = await launch("not-now");
  let page = await openPage(board);

  // The open and the notice are one dialog, and Not now keeps neither.
  expect(await open(page)).toEqual(DECLINED);
  expect(askedLines()).toEqual(["asked"]);
  expect(saved()).not.toHaveProperty("hostNoticeSeen");
  expect(saved()).not.toHaveProperty("openAllowed");

  await app!.close();
  board = await launch("allow");
  page = await openPage(board);
  expect(await open(page)).toEqual({ ok: true });
  expect(askedLines()).toEqual(["asked", "asked"]);
  expect(saved().hostNoticeSeen).toBe(true);
  expect((fs.statSync(path.join(userData, "sessions.json")).mode & 0o777)).toBe(0o600);
  expect(await leave(page)).toBe("undefined");
  expect(await open(page)).toEqual({ ok: true });
  expect(askedLines()).toEqual(["asked", "asked"]);
});

test("switching shared-sessions off and on, an update, and a remove each make the next open ask again", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(150_000);
  writeSessions(await startRelay());
  // session-probe is imported from a folder of its own, not shipped, so it can be updated and removed.
  const source = path.join(temp("lobby-e2e-source-"), "session-probe");
  fs.renameSync(path.join(microapps, "session-probe"), source);
  const board = await launch("allow", {});
  const view = await settingsView(board);

  // A change to the installed microapps reloads the board page (decision 22 of the stage 3 plan), so the board is
  // driven again only once the new document's lobbyBoard is back.
  const reloadsBoard = async <T>(change: () => Promise<T>): Promise<T> => {
    await board.evaluate(() => { (window as unknown as { beforeReload: boolean }).beforeReload = true; });
    const result = await change();
    await expect.poll(() => board.evaluate(() => typeof (window as unknown as { beforeReload?: boolean }).beforeReload).catch(() => "loading"), LOADED)
      .toBe("undefined");
    await expect.poll(() => board.evaluate(() => typeof (window as unknown as { lobbyBoard?: unknown }).lobbyBoard).catch(() => "loading"), LOADED)
      .toBe("object");
    return result;
  };
  const importProbe = async () => {
    const staged = await importDropped(view, source);
    expect(staged.refusal).toBeUndefined();
    expect(await reloadsBoard(() => inSettings(view, `window.lobbySettings.approveImport(${JSON.stringify(staged.token)}, ["shared-sessions"])`)))
      .toEqual({ ok: true, id: "session-probe" });
  };
  // One open and leave from the full page; how many times the person has been asked by then.
  const openAndLeave = async () => {
    const page = await openPage(board);
    expect(await open(page)).toEqual({ ok: true });
    expect(await leave(page)).toBe("undefined");
    return askedLines().length;
  };

  await importProbe();
  expect(await openAndLeave()).toBe(1);
  expect(await openAndLeave()).toBe(1);

  // The switch off and on again.
  await inSettings(view, `window.lobbySettings.setPermission("session-probe", "shared-sessions", false)`);
  await inSettings(view, `window.lobbySettings.setPermission("session-probe", "shared-sessions", true)`);
  expect(await openAndLeave()).toBe(2);
  expect(await openAndLeave()).toBe(2);

  // An update to a changed version.
  probe({ version: "1.0.1" }, { dir: source });
  const update = await inSettings<{ token?: string; refusal?: string }>(view, `window.lobbySettings.checkForUpdate("session-probe")`);
  expect(update.refusal).toBeUndefined();
  expect(await reloadsBoard(() => inSettings(view, `window.lobbySettings.approveImport(${JSON.stringify(update.token)}, ["shared-sessions"])`)))
    .toEqual({ ok: true, id: "session-probe" });
  expect(await openAndLeave()).toBe(3);
  expect(await openAndLeave()).toBe(3);

  // Removed, then imported afresh.
  expect(await reloadsBoard(() => inSettings(view, `window.lobbySettings.removeMicroapp("session-probe")`))).toEqual({ ok: true });
  expect(JSON.parse(fs.readFileSync(path.join(userData, "sessions.json"), "utf8")).openAllowed).toEqual({});
  // Its page is closed, but goes only once its unload handlers have run (ADR 0093). Until then openPage would find it in
  // place of the new one.
  await expect.poll(() => app!.windows().some((p) => !p.isClosed() && p.url() === PAGE_URL), LOADED).toBe(false);
  await importProbe();
  expect(await openAndLeave()).toBe(4);
  expect(await openAndLeave()).toBe(4);
});

test("a message from the page reaches host.js and its answer reaches the page", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(60_000);
  writeSessions(await startRelay());
  const board = await launch("allow");
  const page = await openPage(board);
  await listenIn(page);
  expect(await open(page)).toEqual({ ok: true });

  expect(await inPage(page, `window.lobby.shared.send({ text: "from the page", n: [1, 2] })`)).toEqual({ ok: true });
  await expect.poll(async () => (await heard(page)).messages, LOADED).toEqual([{ echo: { text: "from the page", n: [1, 2] } }]);
  expect((await hostGot()).messages).toEqual([{ from: 0, data: { text: "from the page", n: [1, 2] } }]);
  expect((await hostGot()).sent).toEqual([{ ok: true }]);
  expect(await inPage(page, `window.lobby.shared.send("fast one", { fast: true })`)).toEqual({ ok: true });
  await expect.poll(async () => (await heard(page)).messages.length, LOADED).toBe(2);

  // Refused before anything is sent: a value that is not JSON, and options that are not valid.
  expect(await inPage(page, `window.lobby.shared.send({ when: new Date() })`)).toEqual({ ok: false, reason: "The value is not JSON." });
  expect(await byHand("lobby:shared-send", PAGE_URL, { n: Number.NaN })).toEqual({ accepted: { ok: false, reason: "The value is not JSON." } });
  expect(await byHand("lobby:shared-send", PAGE_URL, "x", { fast: "yes" })).toEqual({ accepted: { ok: false, reason: "The options are not valid." } });
  expect(await byHand("lobby:host-send", HOST_URL, -1, "x")).toEqual({ accepted: { ok: false, reason: "A message goes to a participant's number or to \"all\"." } });
  expect(await byHand("lobby:host-send", HOST_URL, 1.5, "x")).toEqual({ accepted: { ok: false, reason: "A message goes to a participant's number or to \"all\"." } });
  expect((await hostGot()).messages).toHaveLength(2);
});

test("shared is refused from the host page and host from the page, each also when the call is sent by hand", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(60_000);
  writeSessions(await startRelay());
  const board = await launch("allow");
  const page = await openPage(board);
  expect(await open(page)).toEqual({ ok: true });

  expect(await inHost(`window.lobby.shared.open().then(() => "resolved", (e) => e.message)`)).toContain(NOT_ALLOWED);
  expect(await inHost(`window.lobby.shared.current().then(() => "resolved", (e) => e.message)`)).toContain(NOT_ALLOWED);
  expect(await inPage(page, "typeof window.lobby.host")).toBe("undefined");
  expect(await inHost("Object.keys(window.lobby.host).sort()")).toEqual(["end", "onJoin", "onLeave", "onMessage", "people", "project", "remove", "send"]);

  const HOST = ["lobby:host-people", "lobby:host-project", "lobby:host-send", "lobby:host-remove", "lobby:host-end"];
  const SHARED = ["lobby:shared-open", "lobby:shared-current", "lobby:shared-send", "lobby:shared-leave"];
  for (const channel of HOST) expect(await byHand(channel, PAGE_URL, 0, "x"), channel).toEqual({ refused: NOT_ALLOWED });
  for (const channel of SHARED) expect(await byHand(channel, HOST_URL, "x"), channel).toEqual({ refused: NOT_ALLOWED });
  expect(askedLines()).toEqual(["asked"]);

  // The same handlers, from the matching frames. The two that end the session go last.
  expect(await byHand("lobby:shared-open", PAGE_URL)).toEqual({ accepted: { ok: false, reason: "That microapp is already in a session." } });
  expect(await byHand("lobby:shared-current", PAGE_URL)).toMatchObject({ accepted: { role: "host" } });
  expect(await byHand("lobby:shared-send", PAGE_URL, "x")).toEqual({ accepted: { ok: true } });
  expect(await byHand("lobby:host-people", HOST_URL)).toEqual({ accepted: [{ participant: 0, name: NAME }] });
  expect(await byHand("lobby:host-send", HOST_URL, "all", "x")).toEqual({ accepted: { ok: true } });
  expect(await byHand("lobby:host-remove", HOST_URL, 7)).toEqual({ accepted: "undefined" });
  const contents = (await hostContents())!;
  expect(await byHand("lobby:host-end", HOST_URL)).toEqual({ accepted: "undefined" });
  await expect.poll(() => contentsGone(contents), LOADED).toBe(true);
  expect(await current(page)).toBe("undefined");
  expect(await byHand("lobby:shared-leave", PAGE_URL)).toEqual({ accepted: "undefined" });
});

test("open from a page loaded for a tool call is refused", async () => {
  test.setTimeout(60_000);
  const listener = await countingListener();
  try {
    writeSessions(listener.relay);
    // session-probe's page serves one tool, which tries to open a session; tool-user's widget calls it while
    // session-probe has no page open, so the call loads its page unseen.
    probe({ tools: [{ name: "try_open", description: "Tries to open a session.", inputSchema: { type: "object", properties: {} } }] }, {
      pageJs: `document.modelContext.registerTool({ name: "try_open", execute: () => window.lobby.shared.open()
  .then((resolved) => ({ resolved }), (e) => ({ rejected: e.message })) });\n`,
    });
    const userManifest = path.join(microapps, "tool-user", "lobby.json");
    fs.writeFileSync(userManifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(userManifest, "utf8")),
      uses: [{ microapp: "session-probe", tools: ["try_open"] }] }));
    fs.writeFileSync(path.join(userData, "board.json"), JSON.stringify({ widgets: [{ id: "tool-user", size: "small" }] }));
    const board = await launch("allow", { "session-probe": { "shared-sessions": true }, "tool-user": { "uses:session-probe": true } });
    await expect(board.frameLocator("iframe[data-microapp=\"tool-user\"]").locator("body[data-done=yes]")).toBeAttached(LOADED);
    const frame = (await (await board.locator("iframe[data-microapp=\"tool-user\"]").elementHandle())!.contentFrame())!;

    const outcome = await frame.evaluate(() => (window as unknown as { lobby: { tools: { call(m: string, t: string, i: unknown): Promise<unknown> } } })
      .lobby.tools.call("session-probe", "try_open", {}));
    expect(outcome).toMatchObject({ rejected: expect.stringContaining(NOT_ALLOWED) });
    expect(app!.windows().some((p) => !p.isClosed() && p.url() === PAGE_URL)).toBe(false);
    expect(askedLines()).toEqual([]);
    expect(listener.connections()).toBe(0);
    expect(await hostContents()).toBeUndefined();
  } finally {
    await listener.close();
  }
});

test("no page and no host.js can read the session's key", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(60_000);
  const relay = await startRelay();
  writeSessions(relay);
  const board = await launch("allow");
  const page = await openPage(board);
  await listenIn(page);
  const returned: unknown[] = [];
  const keep = async <T>(value: Promise<T>) => {
    const v = await value;
    returned.push(v);
    return v;
  };

  expect(await keep(open(page))).toEqual({ ok: true });
  const invitation = await app!.evaluate(() =>
    (globalThis as unknown as { lobbyE2eSessions: { invitation(id: string): string | undefined } }).lobbyE2eSessions.invitation("session-probe"));
  expect(invitation).toMatch(/^lobby:join#/);
  const inside = JSON.parse(Buffer.from(invitation!.slice("lobby:join#".length), "base64url").toString("utf8")) as
    { relay: string; session: string; key: string };
  expect(inside.relay).toBe(relay);
  const key = Buffer.from(inside.key, "base64url");
  expect(key).toHaveLength(32);
  const secrets = [invitation!, invitation!.slice("lobby:join#".length), inside.key, key.toString("base64"), key.toString("hex"),
    inside.session, relay, relay.slice("ws://".length)];

  await keep(current(page));
  await keep(inPage(page, `window.lobby.shared.send({ text: "hello" })`));
  await expect.poll(async () => (await heard(page)).messages.length, LOADED).toBe(1);
  await keep(inHost("window.lobby.host.people()"));
  await keep(inHost(`window.lobby.host.send("all", { to: "everyone" })`));
  await keep(inHost(`window.lobby.host.send(0, { to: "the host's page" })`));
  await keep(inHost(`window.lobby.host.remove(3).then((v) => v === undefined ? "undefined" : v)`));
  await expect.poll(async () => (await heard(page)).messages.length, LOADED).toBe(3);
  const serialized = (code: (js: string) => Promise<unknown>) =>
    code("JSON.stringify(window.lobby, (_k, v) => typeof v === \"function\" ? String(v) : v)");
  const pageLobby = await serialized((js) => inPage(page, js));
  const hostLobby = await serialized((js) => inHost(js));
  const hostEvents = await hostGot();
  expect(await keep(leave(page))).toBe("undefined");
  await expect.poll(async () => (await heard(page)).changes.at(-1), LOADED).toBe("undefined");
  await keep(current(page));

  const haystack = JSON.stringify({ returned, pageEvents: await heard(page), hostEvents, pageLobby, hostLobby });
  expect(haystack).toContain("everyone");
  expect(haystack).toContain("onMessage");
  for (const secret of secrets) expect(haystack.includes(secret), secret.slice(0, 12)).toBe(false);
});

test("leave ends the session and current() is undefined", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(60_000);
  writeSessions(await startRelay());
  const board = await launch("allow");
  const page = await openPage(board);
  await listenIn(page);
  expect(await open(page)).toEqual({ ok: true });
  const contents = (await hostContents())!;
  await expect.poll(async () => (await heard(page)).changes, LOADED)
    .toEqual([{ role: "host", you: 0, state: "live", people: [{ participant: 0, name: NAME }], path: "relay" }]);

  expect(await leave(page)).toBe("undefined");
  expect(await current(page)).toBe("undefined");
  await expect.poll(async () => (await heard(page)).changes.at(-1), LOADED).toBe("undefined");
  await expect.poll(() => contentsGone(contents), LOADED).toBe(true);
  expect(await hostContents()).toBeUndefined();
  // Leaving again does nothing.
  expect(await leave(page)).toBe("undefined");
});

test("a packaged app never takes the test answer", () => {
  expect(testSessionSettings(true, { LOBBY_TEST_SESSION_ANSWER: "allow", LOBBY_TEST_RELAY_LOOPBACK: "1" })).toBeUndefined();
  expect(testSessionSettings(true, { LOBBY_TEST_SESSION_ANSWER: "not-now", LOBBY_TEST_SESSION_ASKED: "/tmp/asked" })).toBeUndefined();
  expect(testSessionSettings(false, { LOBBY_TEST_SESSION_ANSWER: "allow", LOBBY_TEST_RELAY_LOOPBACK: "1" }))
    .toEqual({ answer: "allow", allowLoopback: true });
});
