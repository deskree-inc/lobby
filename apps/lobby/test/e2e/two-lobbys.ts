import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, type ElectronApplication, type Page } from "@playwright/test";
import { launchLobby } from "./launch-lobby";
import { SHOWN } from "./settings-shown";

// Two Lobbys and the real relay on one machine, for sessions.spec.ts, and any number of them for eight.ts. The relay is
// the one LOBBY_RELAY_BIN names, on a free loopback port, and a pass-through of the test's own (Node's net) sits in front
// of it on another, so a test can cut every connection, swap the relay for one that remembers nothing, or stop it, while
// every app keeps one relay address: the pass-through's. Each app gets temp folders of its own: the profile, a copy of
// the fixture microapps, a Claude Code settings path that does not exist, the file the first-open dialog's stand-in
// writes to, a home folder, and a folder first on PATH whose `claude` runs the fake. The host has session-probe, with shared-sessions
// on; the guest does not have it. Both have relay-only on unless a test opts out for either, with
// startTwoLobbys({ host: { relayOnly: false } }) or the same for guest; an app with it off may then go direct to the
// other through its transport page. The discovery address is always empty, so a direct attempt offers only this
// machine's own addresses. Everything binds 127.0.0.1, and nothing here reads or writes a real file or reaches a real
// host.
const fixtures = path.join(__dirname, "../fixtures/microapps");
const FAKE_CLAUDE = path.join(__dirname, "../fakes/fake-claude.mjs");
export const BIN = process.env.LOBBY_RELAY_BIN;
export const LOADED = { timeout: 15_000 };
export const PROBE = "session-probe";
export const HOST_URL = "lobby-app://m-session-probe/_lobby/host.html";
export const PAGE_URL = "lobby-app://m-session-probe/page.html";

export interface Lobby {
  name: string;
  app: ElectronApplication;
  board: Page;
  userData: string;
  env: Record<string, string>;                     // what it was launched with, for a second start with a link
  closed: boolean;
}

export interface Lobbys {
  lobbies: Lobby[];
  relay: string;                                   // the pass-through's address, the only one any app is given
  accepted(): number;                              // every connection the pass-through has taken, from any app
  cut(ms: number): Promise<void>;                  // resolves once it forwards again
  restartRelay(): Promise<void>;
  stopRelay(): Promise<void>;
  closeApp(lobby: Lobby): Promise<void>;
  close(): Promise<void>;
}

export interface TwoLobbys extends Omit<Lobbys, "lobbies"> {
  host: Lobby;
  guest: Lobby;
}

// One app to start: its name, whether it has session-probe with shared-sessions on, and whether relay-only is on.
export interface LobbySpec { name: string; probe: boolean; relayOnly: boolean }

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

// The real relay on a free loopback port, once it accepts connections.
export async function startRelay(): Promise<{ child: ChildProcess; port: number }> {
  if (!BIN || !fs.existsSync(BIN)) throw new Error("LOBBY_RELAY_BIN names no file");
  const port = await freePort();
  const child = spawn(BIN, [], { env: { ...process.env, LOBBY_RELAY_LISTEN: `127.0.0.1:${port}` }, stdio: "ignore" });
  await expect.poll(() => accepts(port), { timeout: 10_000 }).toBe(true);
  return { child, port };
}

const stopped = (child: ChildProcess) => new Promise<void>((resolve) => {
  if (child.exitCode !== null || child.signalCode !== null) return resolve();
  child.once("exit", () => resolve());
  child.kill();
});

// Bytes both ways between each client and the relay's port. With no port, or while cut, a new client is closed at once.
// accepted() counts every client connection it has taken.
export async function passThrough(): Promise<{
  port: number; target(port: number | undefined): void; cut(ms: number): Promise<void>; accepted(): number; close(): Promise<void>;
}> {
  let target: number | undefined;
  let cutting = false;
  let accepted = 0;
  const sockets = new Set<net.Socket>();
  const held = (socket: net.Socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
  };
  const server = net.createServer((client) => {
    accepted++;
    held(client);
    if (cutting || target === undefined) return client.destroy();
    const relay = net.connect(target, "127.0.0.1");
    held(relay);
    client.on("close", () => relay.destroy());
    relay.on("close", () => client.destroy());
    client.pipe(relay);
    relay.pipe(client);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const destroyAll = () => {
    for (const socket of [...sockets]) socket.destroy();
  };
  return {
    port: (server.address() as net.AddressInfo).port,
    target: (port) => {
      target = port;
    },
    cut: (ms) => {
      cutting = true;
      destroyAll();
      return new Promise((resolve) => setTimeout(() => {
        cutting = false;
        resolve();
      }, ms));
    },
    accepted: () => accepted,
    close: () => new Promise((resolve) => {
      destroyAll();
      server.close(() => resolve());
    }),
  };
}

// The relay and its pass-through, then the apps, one after the other: parallel launches raced Electron's first-run
// unpacking (playwright.config.ts).
export async function startLobbys(specs: LobbySpec[]): Promise<Lobbys> {
  const temps: string[] = [];
  const lobbies: Lobby[] = [];
  const temp = (prefix: string) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    temps.push(dir);
    return dir;
  };
  let relayProcess: ChildProcess | undefined;
  const pass = await passThrough();
  const relay = `ws://127.0.0.1:${pass.port}`;

  const closeApp = async (lobby: Lobby) => {
    if (lobby.closed) return;
    lobby.closed = true;
    await lobby.app.close();
  };
  const close = async () => {
    for (const lobby of lobbies) await closeApp(lobby);
    await pass.close();
    if (relayProcess) await stopped(relayProcess);
    // Removed only after the apps have exited: Chromium writes the profile during its own shutdown.
    for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  };

  async function launch({ name, probe, relayOnly }: LobbySpec): Promise<Lobby> {
    const userData = temp("lobby-e2e-");
    const microapps = path.join(temp("lobby-e2e-microapps-"), "microapps");
    fs.cpSync(fixtures, microapps, { recursive: true });
    const claudeSettings = path.join(temp("lobby-e2e-claude-"), "settings.json");
    const asked = path.join(temp("lobby-e2e-asked-"), "asked");
    const bin = temp("lobby-e2e-bin-");
    const home = temp("lobby-e2e-home-");
    // exec, so the fake is the process Lobby starts and ends.
    fs.writeFileSync(path.join(bin, "claude"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_CLAUDE}" "$@"\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(userData, "board.json"), JSON.stringify({ widgets: [] }));
    fs.writeFileSync(path.join(userData, "sessions.json"), JSON.stringify({ relay, discovery: "", name, relayOnly }), { mode: 0o600 });
    if (probe) {
      fs.writeFileSync(path.join(userData, "grants.json"), JSON.stringify({ [PROBE]: { "shared-sessions": true } }));
    } else {
      fs.rmSync(path.join(microapps, PROBE), { recursive: true });
      fs.writeFileSync(path.join(userData, "grants.json"), JSON.stringify({}));
    }
    const env: Record<string, string> = {
      ...process.env as Record<string, string>,
      HOME: home,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      LOBBY_USER_DATA: userData,
      LOBBY_MICROAPPS_DIR: microapps,
      LOBBY_CLAUDE_SETTINGS: claudeSettings,
      LOBBY_TEST_SESSION_ANSWER: "allow",
      LOBBY_TEST_SESSION_ASKED: asked,
      LOBBY_TEST_RELAY_LOOPBACK: "1",
      LOBBY_E2E_SESSIONS: "1",
    };
    const app = await launchLobby({ args: ["."], env });
    const lobby: Lobby = { name, app, board: await app.firstWindow(), userData, env, closed: false };
    lobbies.push(lobby);
    await expect.poll(() => lobby.board.evaluate(() => typeof (window as unknown as { lobbyBoard?: unknown }).lobbyBoard), LOADED).toBe("object");
    // Every ending of session-probe's session is kept from here on, so a test can read its words.
    await hook(lobby, "watch", PROBE);
    return lobby;
  }

  try {
    const first = await startRelay();
    relayProcess = first.child;
    pass.target(first.port);
    for (const spec of specs) await launch(spec);
    return {
      lobbies: [...lobbies], relay,
      accepted: () => pass.accepted(),
      cut: (ms) => pass.cut(ms),
      // The old relay goes, and with it every connection through the pass-through; the new one knows no session.
      restartRelay: async () => {
        pass.target(undefined);
        if (relayProcess) await stopped(relayProcess);
        const next = await startRelay();
        relayProcess = next.child;
        pass.target(next.port);
      },
      stopRelay: async () => {
        pass.target(undefined);
        if (relayProcess) await stopped(relayProcess);
      },
      closeApp,
      close,
    };
  } catch (e) {
    await close();
    throw e;
  }
}

// The host with session-probe and the guest without it, each with relay-only on unless the test turns it off.
export async function startTwoLobbys(opts: { host?: { relayOnly?: boolean }; guest?: { relayOnly?: boolean } } = {}): Promise<TwoLobbys> {
  const { lobbies: [host, guest], ...rest } = await startLobbys([
    { name: "Host", probe: true, relayOnly: opts.host?.relayOnly ?? true },
    { name: "Guest", probe: false, relayOnly: opts.guest?.relayOnly ?? true },
  ]);
  return { ...rest, host, guest };
}

// ---- the direct path's transport page (transport.ts), seen from one app's main process

const TRANSPORT_URL = "lobby-app://transport/";

// How many transport pages the app holds: one while any of its sessions has a peer, none otherwise.
export const transportPages = (lobby: Lobby) => lobby.app.evaluate(({ webContents }, url) =>
  webContents.getAllWebContents().filter((c) => !c.isDestroyed() && c.getURL().startsWith(url)).length, TRANSPORT_URL);

// Stops the app's direct connections by closing its transport page's contents, the way a page that goes away does.
export const stopDirect = (lobby: Lobby) => lobby.app.evaluate(({ webContents }, url) => {
  for (const c of webContents.getAllWebContents()) if (!c.isDestroyed() && c.getURL().startsWith(url)) c.close();
}, TRANSPORT_URL);

// ---- the main process's test hook (test-sessions.ts)

type Hook = { invitation(id: string): string | undefined; watch(id: string): void; ended(id: string): string | undefined };
export const hook = <K extends keyof Hook>(lobby: Lobby, name: K, id: string) => lobby.app.evaluate((_modules, [n, i]) =>
  (globalThis as unknown as { lobbyE2eSessions: Hook }).lobbyE2eSessions[n as K](i as string), [name, id] as const) as Promise<ReturnType<Hook[K]>>;

// ---- what shared.spec.ts does, for one of the two apps

type Run = (name: string, input?: unknown) => Promise<{ ok: boolean; value?: unknown; reason?: string }>;
const run = (board: Page, name: string, input?: unknown) =>
  board.evaluate(([n, i]) => (window as unknown as { lobbyBoard: { run: Run } }).lobbyBoard.run(n as string, i), [name, input] as const);

const pageOf = (lobby: Lobby) => lobby.app.windows().find((p) => !p.isClosed() && p.url() === PAGE_URL);

// session-probe's full page, opened by the board's command and found by the address it loaded. The board loads again
// when a microapp is installed, so the command is sent again until it is answered and the page is there.
export async function openPage(lobby: Lobby): Promise<Page> {
  await expect(async () => {
    await expect.poll(() => lobby.board.evaluate(() => typeof (window as unknown as { lobbyBoard?: unknown }).lobbyBoard), LOADED).toBe("object");
    expect(await run(lobby.board, "open_microapp", { id: PROBE })).toMatchObject({ ok: true });
    await expect.poll(() => pageOf(lobby) !== undefined, LOADED).toBe(true);
  }).toPass(LOADED);
  const found = pageOf(lobby)!;
  await found.waitForLoadState("load");
  return found;
}
export const hasPage = (lobby: Lobby) => pageOf(lobby) !== undefined;

// The page's window.lobby.shared, and its callbacks' calls kept on its window. undefined is kept as "undefined", which
// the page's values never are.
export type Result = { ok: true } | { ok: false; reason: string };
export const inPage = <T>(page: Page, code: string): Promise<T> => page.evaluate(code) as Promise<T>;
export const listenIn = (page: Page) => inPage(page, `(() => {
  window.heard = { messages: [], changes: [] };
  window.lobby.shared.onMessage((data) => window.heard.messages.push(data));
  window.lobby.shared.onChange((now) => window.heard.changes.push(now === undefined ? "undefined" : now));
})()`);
export const heard = (page: Page) => inPage<{ messages: unknown[]; changes: unknown[] }>(page, "window.heard");
export const open = (page: Page) => inPage<Result>(page, "window.lobby.shared.open()");
export const current = (page: Page) => inPage<unknown>(page, "window.lobby.shared.current().then((now) => now === undefined ? \"undefined\" : now)");
export const send = (page: Page, data: unknown) => inPage<Result>(page, `window.lobby.shared.send(${JSON.stringify(data)})`);

// The host page's contents, found by the address it loaded, and code run in its own world, where host.js runs.
export const hostContents = (lobby: Lobby) => lobby.app.evaluate(({ webContents }, url) =>
  webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL() === url)?.id, HOST_URL);
export const inHost = <T>(lobby: Lobby, code: string): Promise<T> => lobby.app.evaluate(({ webContents }, [url, js]) => {
  const c = webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL() === url);
  if (!c) throw new Error("no host page");
  return c.executeJavaScript(js as string);
}, [HOST_URL, code] as const) as Promise<T>;

// The settings view, opened from the board, and code run in it, where window.lobbySettings is.
export async function settingsView(lobby: Lobby): Promise<number> {
  await lobby.board.evaluate(() => (window as unknown as { lobbyBoard: { openSettings(): void } }).lobbyBoard.openSettings());
  return shownSettings(lobby);
}
// The settings view once it is on screen. Before that its page is still starting, and puts the join step back as it
// was: what a test did there sooner is lost.
export async function shownSettings(lobby: Lobby): Promise<number> {
  let id: number | undefined;
  await expect.poll(async () => {
    id = await lobby.app.evaluate(({ webContents }, url) =>
      webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL().startsWith(url))?.id, "lobby-app://settings/");
    return id === undefined ? false : inSettings<boolean>(lobby, id, SHOWN).catch(() => false);
  }, LOADED).toBe(true);
  return id!;
}
export const inSettings = <T>(lobby: Lobby, id: number, code: string): Promise<T> =>
  lobby.app.evaluate(({ webContents }, [wcId, js]) => webContents.fromId(wcId as number)!.executeJavaScript(js as string), [id, code] as const) as Promise<T>;
