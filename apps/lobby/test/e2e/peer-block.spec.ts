import dgram from "node:dgram";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Frame, type Page } from "@playwright/test";
import { launchLobby } from "./launch-lobby";

// A microapp's own peer connections, in the real app (ADR 0097, threat-model row 63). The far end is a UDP socket of the
// test's own on this machine: the page is given it as an address-discovery service, as a relay whose user name is the
// page's own text, and as the other side of a connection the page made up, whose name travels in clear in every check.
// What counts is what arrives there, whatever the page is told: with the switch off nothing does, and the same attempts
// from the same page with the switch on do, so silence is Lobby's doing and not this machine's. Nothing leaves it.
const fixtures = path.join(__dirname, "../fixtures/microapps");
const LOADED = { timeout: 15_000 };
const PAGE_URL = "lobby-app://m-peer-probe/page.html";
// Long enough for the first packets of an attempt: with the switch on they arrive within a few milliseconds.
const SETTLE_MS = 1500;

let temps: string[] = [];
let sockets: dgram.Socket[] = [];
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
  // The script an iframe inside the page runs: the first of the page's attempts, from a document of its own.
  fs.writeFileSync(path.join(microapps, "peer-probe", "inner.js"), `
    const at = document.currentScript.src.split("?")[1];
    parent.postMessage("ran", "*");
    setTimeout(async () => {
      const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:" + at }] });
      pc.createDataChannel("x");
      await pc.setLocalDescription(await pc.createOffer());
    }, 100);`);
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  for (const socket of sockets) await new Promise<void>((resolve) => socket.close(() => resolve()));
  sockets = [];
  // Removed only after the app has exited: Chromium writes the profile during its own shutdown.
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps = [];
});

// An address of this machine the page's engine will send to: it skips loopback, so the first other one there is.
const here = Object.values(os.networkInterfaces()).flat().find((i) => i && !i.internal && i.family === "IPv4")?.address;

async function farEnd(): Promise<{ at: string; packets: Buffer[] }> {
  const socket = dgram.createSocket("udp4");
  const packets: Buffer[] = [];
  socket.on("message", (packet) => packets.push(packet));
  await new Promise<void>((resolve) => socket.bind(0, here, resolve));
  sockets.push(socket);
  return { at: `${here}:${(socket.address() as AddressInfo).port}`, packets };
}

async function launch(opts: { permissions: string[]; grants: Record<string, boolean>; board?: boolean }): Promise<Page> {
  const file = path.join(microapps, "peer-probe", "lobby.json");
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), permissions: opts.permissions }));
  fs.writeFileSync(path.join(userData, "board.json"), JSON.stringify({ widgets: opts.board ? [{ id: "peer-probe", size: "small" }] : [] }));
  fs.writeFileSync(path.join(userData, "grants.json"), JSON.stringify({ "peer-probe": opts.grants }));
  app = await launchLobby({
    args: ["--use-fake-device-for-media-stream", "."],
    env: { ...process.env, LOBBY_USER_DATA: userData, LOBBY_MICROAPPS_DIR: microapps,
      LOBBY_CLAUDE_SETTINGS: path.join(temp("lobby-e2e-claude-"), "settings.json") },
  });
  const board = await app.firstWindow();
  await expect.poll(() => board.evaluate(() => typeof (window as unknown as { lobbyBoard?: unknown }).lobbyBoard)).toBe("object");
  return board;
}

const fullPages = () => app!.windows().filter((p) => !p.isClosed() && p.url() === PAGE_URL);

async function openPage(board: Page): Promise<Page> {
  await board.evaluate(() => (window as unknown as { lobbyBoard: { run(n: string, i: unknown): Promise<unknown> } }).lobbyBoard
    .run("open_microapp", { id: "peer-probe", where: "inside" }));
  await expect.poll(() => fullPages().length, LOADED).toBe(1);
  await expect(fullPages()[0]!.locator("body[data-done=yes]")).toBeAttached(LOADED);
  return fullPages()[0]!;
}

// Every attempt at once, each at a far end of its own. Gives what arrived at each: nothing, packets, or packets that
// carry the page's own words.
async function attempts(where: Page | Frame): Promise<Record<string, "nothing" | "packets" | "the page's words">> {
  const ends = { discovery: await farEnd(), relay: await farEnd(), madeUp: await farEnd() };
  await where.evaluate(async ([discovery, relay, madeUp]) => {
    const offer = async (iceServers: RTCIceServer[]) => {
      const pc = new RTCPeerConnection({ iceServers });
      pc.createDataChannel("x");
      await pc.setLocalDescription(await pc.createOffer());
    };
    const forge = async (at: string) => {
      const [ip, port] = at.split(":");
      const a = new RTCPeerConnection(), b = new RTCPeerConnection();
      a.createDataChannel("x");
      const offered = await a.createOffer();
      await a.setLocalDescription(offered);
      await b.setRemoteDescription(offered);
      const { sdp } = await b.createAnswer();
      await a.setRemoteDescription({ type: "answer", sdp: sdp!.replace(/a=ice-ufrag:.*/g, "a=ice-ufrag:PAGEWORDS") });
      await a.addIceCandidate({ candidate: `candidate:1 1 udp 2122260223 ${ip} ${port} typ host ufrag PAGEWORDS`, sdpMid: "0", sdpMLineIndex: 0 });
    };
    await Promise.all([
      offer([{ urls: `stun:${discovery}` }]),
      offer([{ urls: `turn:${relay}`, username: "PAGEWORDS", credential: "x" }]),
      forge(madeUp!),
    ]);
  }, [ends.discovery.at, ends.relay.at, ends.madeUp.at] as const);
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  return Object.fromEntries(Object.entries(ends).map(([name, { packets }]) =>
    [name, packets.length === 0 ? "nothing" : packets.some((p) => p.includes("PAGEWORDS")) ? "the page's words" : "packets"]));
}

const NOTHING = { discovery: "nothing", relay: "nothing", madeUp: "nothing" };

test("with no switch, nothing a widget or a full page tries by a peer connection leaves it", async () => {
  test.skip(here === undefined, "This machine has no address but loopback.");
  const board = await launch({ permissions: [], grants: {}, board: true });
  const widget = board.locator('iframe[data-microapp="peer-probe"]');
  await expect(widget.contentFrame().locator("body[data-done=yes]")).toBeAttached(LOADED);
  expect(await attempts((await (await widget.elementHandle())!.contentFrame())!)).toEqual(NOTHING);
  expect(await attempts(await openPage(board))).toEqual(NOTHING);
});

test("the camera's and the microphone's switches give no peer connection, also to a page with its own origin", async () => {
  test.skip(here === undefined, "This machine has no address but loopback.");
  const board = await launch({ permissions: ["camera", "microphone", "peer-connections"], grants: { camera: true, microphone: true } });
  const page = await openPage(board);
  expect(await page.evaluate("self.origin")).toBe("lobby-app://m-peer-probe");
  expect(await attempts(page)).toEqual(NOTHING);
});

test("with the switch on, a full page's peer connections work, and its widget and a document it loads itself still have none", async () => {
  test.skip(here === undefined, "This machine has no address but loopback.");
  const board = await launch({ permissions: ["peer-connections"], grants: { "peer-connections": true }, board: true });
  const widget = board.locator('iframe[data-microapp="peer-probe"]');
  await expect(widget.contentFrame().locator("body[data-done=yes]")).toBeAttached(LOADED);
  const page = await openPage(board);
  expect(await attempts(page)).toMatchObject({ discovery: "packets", madeUp: "the page's words" });
  expect(await attempts((await (await widget.elementHandle())!.contentFrame())!)).toEqual(NOTHING);
  // A document the page loads by itself is not Lobby's load of it, so it has no peer connection.
  await page.evaluate("location.reload()").catch(() => undefined);
  await expect(page.locator("body[data-done=yes]")).toBeAttached(LOADED);
  expect(await attempts(page)).toEqual(NOTHING);
});

test("switched on, an open page loads again and may connect; switched off, it is closed", async () => {
  test.skip(here === undefined, "This machine has no address but loopback.");
  const board = await launch({ permissions: ["peer-connections"], grants: { "peer-connections": false } });
  const page = await openPage(board);
  expect(await attempts(page)).toEqual(NOTHING);

  await board.evaluate(() => (window as unknown as { lobbyBoard: { openSettings(): Promise<unknown> } }).lobbyBoard.openSettings());
  await expect.poll(() => app!.windows().some((w) => w.url() === "lobby-app://settings/")).toBe(true);
  const settings = app!.windows().find((w) => w.url() === "lobby-app://settings/")!;
  await settings.waitForLoadState("load");
  const set = (on: boolean) => settings.evaluate((v) =>
    (window as unknown as { lobbySettings: { setPermission(id: string, key: string, on: boolean): Promise<unknown> } }).lobbySettings.setPermission("peer-probe", "peer-connections", v), on);

  await page.evaluate("window.before = true");
  await set(true);
  await expect.poll(() => page.evaluate("window.before === undefined && document.body.dataset.done === 'yes'").catch(() => false), LOADED).toBe(true);
  expect(await attempts(page)).toMatchObject({ discovery: "packets", madeUp: "the page's words" });

  await set(false);
  await expect.poll(() => fullPages().length, LOADED).toBe(0);
});

test("a frame made inside the page has no way out either, and only its own microapp ends when it tries", async () => {
  test.skip(here === undefined, "This machine has no address but loopback.");
  const board = await launch({ permissions: [], grants: {} });
  const page = await openPage(board);
  const far = await farEnd();
  const ran = await page.evaluate((at) => new Promise((resolve) => {
    addEventListener("message", (e) => resolve(e.data), { once: true });
    const frame = document.createElement("iframe");
    frame.srcdoc = `<script src="lobby-app://m-peer-probe/inner.js?${at}"></` + "script>";
    document.body.append(frame);
  }), far.at);
  expect(ran).toBe("ran");
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  expect(far.packets).toHaveLength(0);
  // On Electron 45.5.0 the engine ends the process of a page whose inner frame tries. Lobby's own page goes on.
  expect(await board.evaluate("1 + 1")).toBe(2);
});
