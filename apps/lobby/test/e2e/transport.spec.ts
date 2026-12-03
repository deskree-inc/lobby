import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication } from "@playwright/test";
import type { TransportEvent } from "../../src/main/test-transport";
import { launchLobby } from "./launch-lobby";

// Task 96: two Lobbys on this machine, each with its own temp profile and the test hook on its one transport, whose
// discovery address is empty, so each end offers only this machine's own addresses and nothing outside it is
// contacted. The test carries each end's signals to the other, as Task 97's sealed relay messages will.
const SESSION = "0123456789abcdef0123456789abcdef";
const HOST = 0;
const GUEST = 1;

type Hook = {
  connect(session: string, peer: number, as: "caller" | "callee"): void;
  signal(session: string, peer: number, s: unknown): void;
  send(session: string, peer: number, kind: "reliable" | "fast", sealed: number[]): boolean;
  close(session: string, peer?: number): void;
  events(): TransportEvent[];
};

let temps: string[] = [];
let apps: ElectronApplication[] = [];

const temp = (prefix: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
};

test.afterEach(async () => {
  for (const app of apps) await app.close();
  apps = [];
  // Removed only after the apps have exited: Chromium writes the profile during its own shutdown.
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps = [];
});

// One at a time: parallel launches raced Electron's first-run unpacking.
async function launch(): Promise<ElectronApplication> {
  const app = await launchLobby({
    args: ["."],
    env: {
      ...process.env,
      LOBBY_USER_DATA: temp("lobby-e2e-"),
      LOBBY_MICROAPPS_DIR: temp("lobby-e2e-microapps-"),
      LOBBY_CLAUDE_SETTINGS: path.join(temp("lobby-e2e-claude-"), "settings.json"),
      LOBBY_E2E_TRANSPORT: "1",
    },
  });
  apps.push(app);
  await app.firstWindow();
  await expect.poll(() => app.evaluate(() => typeof (globalThis as { lobbyE2eTransport?: unknown }).lobbyE2eTransport)).toBe("object");
  return app;
}

// The hook's calls, each run in that Lobby's main process.
type Global = { lobbyE2eTransport: Hook };
const take = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as Global).lobbyE2eTransport.events());
const connect = (app: ElectronApplication, peer: number, as: "caller" | "callee") =>
  app.evaluate((_e, [s, p, a]) => (globalThis as unknown as Global).lobbyE2eTransport.connect(s, p, a), [SESSION, peer, as] as const);
const signal = (app: ElectronApplication, peer: number, sig: unknown) =>
  app.evaluate((_e, [s, p, g]) => (globalThis as unknown as Global).lobbyE2eTransport.signal(s, p, g), [SESSION, peer, sig] as const);
const send = (app: ElectronApplication, peer: number, kind: "reliable" | "fast", sealed: number[]) =>
  app.evaluate((_e, [s, p, k, b]) => (globalThis as unknown as Global).lobbyE2eTransport.send(s, p, k, b), [SESSION, peer, kind, sealed] as const);
const close = (app: ElectronApplication) => app.evaluate((_e, s) => (globalThis as unknown as Global).lobbyE2eTransport.close(s), SESSION);
// Many sends in one call, made one after another in the main process: one round trip however loaded the machine is.
const sendAll = (app: ElectronApplication, peer: number, kind: "reliable" | "fast", all: number[][]) =>
  app.evaluate((_e, [s, p, k, list]) => list.map((b) => (globalThis as unknown as Global).lobbyE2eTransport.send(s, p, k, b)), [SESSION, peer, kind, all] as const);

// How many pages of the transport this Lobby has open now.
const transportPages = (app: ElectronApplication) =>
  app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((c) => c.getURL().startsWith("lobby-app://transport/")).length);

// Each end, with its own participant number: the number the other end knows it by.
interface End { app: ElectronApplication; peer: number; seen: TransportEvent[] }

// Takes each end's events, passes every signal to the other end, and keeps the rest, until done says so.
async function pump(host: End, guest: End, done: () => boolean): Promise<void> {
  while (!done()) {
    for (const [from, to] of [[host, guest], [guest, host]] as const) {
      for (const event of await take(from.app)) {
        if (event.e === "signal") await signal(to.app, from.peer, event.s);
        else from.seen.push(event);
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const states = (end: End) => end.seen.filter((e) => e.e === "state").map((e) => (e as { s: string }).s);
const data = (end: End, kind: "reliable" | "fast") =>
  end.seen.filter((e): e is Extract<TransportEvent, { e: "data" }> => e.e === "data" && e.kind === kind).map((e) => e.sealed);

// Two Lobbys, the host's transport connecting as the caller to the guest and the guest's as the callee to the host,
// pumped until both have reported a state: direct, or a failure that the assertions then show at once.
async function direct(): Promise<{ host: End; guest: End }> {
  const host: End = { app: await launch(), peer: HOST, seen: [] };
  const guest: End = { app: await launch(), peer: GUEST, seen: [] };
  expect(await transportPages(host.app)).toBe(0);
  await connect(host.app, GUEST, "caller");
  await connect(guest.app, HOST, "callee");
  await pump(host, guest, () => states(host).length > 0 && states(guest).length > 0);
  expect(states(host)).toEqual(["direct"]);
  expect(states(guest)).toEqual(["direct"]);
  return { host, guest };
}

test.setTimeout(90_000);

test("two ends reach direct and bytes sent reliable arrive in order", async () => {
  // Two Lobbys and 200 messages on a loaded machine: room for that, while every wait below is on what the ends report.
  test.setTimeout(180_000);
  const { host, guest } = await direct();
  const messages = Array.from({ length: 200 }, (_, i) => [i & 0xff, i >> 8, 7, 7, 7]);
  expect(await sendAll(host.app, GUEST, "reliable", messages)).toEqual(messages.map(() => true));
  // Until every message has arrived, or either end reports its connection gone.
  await pump(host, guest, () => data(guest, "reliable").length >= messages.length || states(host).length > 1 || states(guest).length > 1);
  expect(data(guest, "reliable")).toEqual(messages);

  // And the other way.
  expect(await send(guest.app, HOST, "reliable", [1, 2, 3])).toBe(true);
  await pump(host, guest, () => data(host, "reliable").length >= 1);
  expect(data(host, "reliable")).toEqual([[1, 2, 3]]);
  expect(data(host, "fast")).toEqual([]);
});

test("bytes sent fast arrive on the fast channel", async () => {
  const { host, guest } = await direct();
  const sent = Array.from({ length: 20 }, (_, i) => [9, i]);
  for (const sealed of sent) {
    expect(await send(host.app, GUEST, "fast", sealed)).toBe(true);
  }
  // Fast messages may be lost or reordered; on one machine they arrive, and each that does is one that was sent.
  await pump(host, guest, () => data(guest, "fast").length >= 1);
  for (const sealed of data(guest, "fast")) expect(sent).toContainEqual(sealed);
  expect(data(guest, "reliable")).toEqual([]);
});

test("closing one end tells the other", async () => {
  const { host, guest } = await direct();
  expect(await transportPages(host.app)).toBe(1);
  expect(await transportPages(guest.app)).toBe(1);

  await close(host.app);
  await pump(host, guest, () => states(guest).length > 1);
  expect(states(guest)).toEqual(["direct", "closed"]);
  // The end that closed reports nothing for it, and neither end keeps its page once its last peer has gone.
  expect(states(host)).toEqual(["direct"]);
  expect(await send(host.app, GUEST, "reliable", [1])).toBe(false);
  expect(await send(guest.app, HOST, "reliable", [1])).toBe(false);
  await expect.poll(() => transportPages(host.app)).toBe(0);
  await expect.poll(() => transportPages(guest.app)).toBe(0);
});
