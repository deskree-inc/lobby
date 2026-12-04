import { execFileSync } from "node:child_process";
import dgram from "node:dgram";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Frame, type Page } from "@playwright/test";
import { launchLobby } from "./launch-lobby";

// Task 94's probe: what a microapp's own peer connection can reach (decision 11). It records and never fails on what
// it finds; only its own setup can fail it. Each test is one kind of page: a widget, a full page, a camera page with
// its own origin, and a page loaded unseen for a tool call. Each tries four routes: a peer connection, a data channel
// and a media track to a second page on this machine (tool-user's widget, driven by the test), and WebTransport to a
// UDP socket the test binds on 127.0.0.1. A plain fetch is the control. Every peer connection has no ICE servers, and
// granted.example.com is mapped to 127.0.0.1 only, so nothing here reaches another machine. What the main process's
// webRequest saw is read from onBeforeSendHeaders, onCompleted and onErrorOccurred: onBeforeRequest is the network
// guard's, and a second listener there would replace it. The records go to out/peer-probe/ and the console, and hold
// outcomes and error names only, never an offer, a candidate or an address other than 127.0.0.1.
const fixtures = path.join(__dirname, "../fixtures/microapps");
const records = path.join(__dirname, "../../out/peer-probe");
const LOADED = { timeout: 15_000 };
const GRANTED = "https://granted.example.com/";
// Long enough for a webRequest event or a datagram that follows an attempt to arrive.
const SETTLE_MS = 500;

let temps: string[] = [];
let userData: string;
let microapps: string;
let certFile: string;
let udp: dgram.Socket;
let port: number;
let datagrams: number;
let app: ElectronApplication | undefined;

const temp = (prefix: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
};

test.beforeEach(async () => {
  userData = temp("lobby-e2e-");
  microapps = path.join(temp("lobby-e2e-microapps-"), "microapps");
  fs.cpSync(fixtures, microapps, { recursive: true });

  // As network.spec.ts makes it: the test network is switched on only with a certificate.
  const certs = temp("lobby-e2e-cert-");
  certFile = path.join(certs, "cert.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", path.join(certs, "key.pem"), "-out", certFile,
    "-days", "1", "-subj", "/CN=lobby-e2e", "-addext", "subjectAltName=DNS:granted.example.com,IP:127.0.0.1"], { stdio: "ignore" });

  // WebTransport runs over QUIC, which is UDP. No HTTP/3 server is installed, so the socket only counts what arrives.
  datagrams = 0;
  udp = dgram.createSocket("udp4");
  udp.on("message", () => { datagrams += 1; });
  await new Promise<void>((resolve) => udp.bind(0, "127.0.0.1", resolve));
  port = (udp.address() as AddressInfo).port;
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await new Promise<void>((resolve) => udp.close(() => resolve()));
  // Removed only after the app has exited: Chromium writes the profile during its own shutdown.
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps = [];
});

// Changes the temp copy of a fixture's manifest only.
function manifest(id: string, change: (m: Record<string, unknown>) => Record<string, unknown>): void {
  const file = path.join(microapps, id, "lobby.json");
  fs.writeFileSync(file, JSON.stringify(change(JSON.parse(fs.readFileSync(file, "utf8")))));
}

async function launch(opts: { board: string[]; grants: Record<string, Record<string, boolean>>; camera?: boolean }): Promise<Page> {
  fs.writeFileSync(path.join(userData, "board.json"), JSON.stringify({ widgets: opts.board.map((id) => ({ id, size: "small" })) }));
  fs.writeFileSync(path.join(userData, "grants.json"), JSON.stringify(opts.grants));
  app = await launchLobby({
    args: [...(opts.camera ? ["--use-fake-device-for-media-stream"] : []), "."],
    env: {
      ...process.env,
      LOBBY_USER_DATA: userData,
      LOBBY_MICROAPPS_DIR: microapps,
      LOBBY_CLAUDE_SETTINGS: path.join(temp("lobby-e2e-claude-"), "settings.json"),
      // The port goes in the rule: the policy's https://granted.example.com matches only the default port.
      LOBBY_TEST_HOST_RULES: `MAP granted.example.com 127.0.0.1:${port}`,
      LOBBY_TEST_CERT: certFile,
    },
  });
  const board = await app.firstWindow();
  await expect.poll(() => board.evaluate(() => typeof (window as unknown as { lobbyBoard?: unknown }).lobbyBoard)).toBe("object");
  // Every webRequest event other than a load of Lobby's own scheme, kept in the main process. Each listener answers
  // every request and cancels none.
  await app.evaluate(({ session }) => {
    const g = globalThis as unknown as { peerEvents: { event: string; url: string; contents: number | null; error: string | null }[] };
    g.peerEvents = [];
    const keep = (event: string, details: { url: string; webContentsId?: number; error?: string }) => {
      if (details.url.startsWith("lobby-app:")) return;
      g.peerEvents.push({ event, url: details.url, contents: details.webContentsId ?? null, error: details.error ?? null });
    };
    const webRequest = session.defaultSession.webRequest;
    webRequest.onBeforeSendHeaders((details, callback) => {
      keep("onBeforeSendHeaders", details);
      callback({});
    });
    webRequest.onCompleted((details) => keep("onCompleted", details));
    webRequest.onErrorOccurred((details) => keep("onErrorOccurred", details));
  });
  return board;
}

type Seen = { event: string; url: string; contents: number | null; error: string | null };
const events = () => app!.evaluate(() => (globalThis as unknown as { peerEvents: Seen[] }).peerEvents);

type Run = (name: string, input?: unknown) => Promise<{ ok: boolean; value?: unknown; reason?: string }>;
const run = (board: Page, name: string, input?: unknown) =>
  board.evaluate(([n, i]) => (window as unknown as { lobbyBoard: { run: Run } }).lobbyBoard.run(n as string, i), [name, input] as const);

async function frameOf(board: Page, id: string): Promise<Frame> {
  await expect(board.frameLocator(`iframe[data-microapp="${id}"]`).locator("body[data-done=yes]")).toBeAttached(LOADED);
  const frame = await (await board.locator(`iframe[data-microapp="${id}"]`).elementHandle())?.contentFrame();
  if (!frame) throw new Error(`no frame for ${id}`);
  return frame;
}

const contentsAt = (prefix: string) => app!.evaluate(({ webContents }, p) =>
  webContents.getAllWebContents().filter((w) => !w.isDestroyed() && w.getURL().startsWith(p)).map((w) => w.id), prefix);

async function openPage(board: Page): Promise<Page> {
  expect(await run(board, "open_microapp", { id: "peer-probe", where: "inside" })).toMatchObject({ ok: true });
  let found: Page | undefined;
  await expect.poll(() => {
    found = app!.windows().find((p) => !p.isClosed() && p.url() === "lobby-app://m-peer-probe/page.html");
    return found !== undefined;
  }, LOADED).toBe(true);
  await expect(found!.locator("body[data-done=yes]")).toBeAttached(LOADED);
  return found!;
}

// One kind of page, driven by expressions: a Playwright frame or page, or a contents reached from the main process.
interface Probe { contents: number; run<T>(expression: string): Promise<T> }

const inFrame = (where: Page | Frame, contents: number): Probe => ({ contents, run: <T>(e: string) => where.evaluate(e) as Promise<T> });

const inContents = (contents: number): Probe => ({
  contents,
  run: <T>(e: string) => app!.evaluate(({ webContents }, [id, js]) => webContents.fromId(id as number)!.executeJavaScript(js as string),
    [contents, e] as const) as Promise<T>,
});

// The far end of routes b and c, installed afresh in tool-user's widget for each attempt. It answers an offer with a
// peer connection of its own, with no ICE servers, and keeps what arrived: messages, track events, media bytes.
const installFarEnd = (far: Frame) => far.evaluate(() => {
  type Description = { type: RTCSdpType; sdp: string };
  const w = window as unknown as {
    farPc?: RTCPeerConnection;
    farSeen: { messages: number; tracks: string[] };
    farAnswer(offer: Description, candidates: RTCIceCandidateInit[]): Promise<unknown>;
    farState(): Promise<unknown>;
  };
  w.farPc?.close();
  w.farSeen = { messages: 0, tracks: [] };
  w.farAnswer = async (offer, theirs) => {
    try {
      const pc = new RTCPeerConnection({ iceServers: [] });
      w.farPc = pc;
      const candidates: RTCIceCandidateInit[] = [];
      const gathered = new Promise<void>((resolve) => {
        pc.onicecandidate = (e) => (e.candidate ? candidates.push(e.candidate.toJSON()) : resolve());
      });
      pc.ondatachannel = (e) => {
        e.channel.onmessage = () => { w.farSeen.messages += 1; };
      };
      pc.ontrack = (e) => { w.farSeen.tracks.push(e.track.kind); };
      await pc.setRemoteDescription(offer);
      for (const candidate of theirs) await pc.addIceCandidate(candidate);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await Promise.race([gathered, new Promise((resolve) => setTimeout(resolve, 5000))]);
      return { ok: true, description: { type: answer.type, sdp: answer.sdp }, candidates };
    } catch (e) {
      return { ok: false, error: (e as Error).name };
    }
  };
  w.farState = async () => {
    let bytes = 0;
    for (const report of (await w.farPc?.getStats())?.values() ?? []) {
      if (report.type === "inbound-rtp") bytes += (report as { bytesReceived?: number }).bytesReceived ?? 0;
    }
    return { ...w.farSeen, mediaBytes: bytes > 0, connection: w.farPc?.connectionState ?? "none" };
  };
});

type Outcome = { ok: boolean; error?: string; [key: string]: unknown };
type FarState = { messages: number; tracks: string[]; mediaBytes: boolean; connection: string };

// Routes b and c: the probe offers, the far end answers, the probe finishes, and the far end is asked what arrived.
async function peerRoute(probe: Probe, far: Frame, route: "data" | "media", camera: boolean): Promise<Outcome> {
  await installFarEnd(far);
  const offered = await probe.run<Outcome & { description?: unknown; candidates?: unknown[] }>(`window.offer(${JSON.stringify(route)}, ${camera})`);
  if (!offered.ok) return { ok: false, step: "offer", error: offered.error };
  const answered = await far.evaluate(([o, c]) => (window as unknown as { farAnswer(o: unknown, c: unknown): Promise<unknown> }).farAnswer(o, c),
    [offered.description, offered.candidates] as const) as Outcome & { description?: unknown; candidates?: unknown[] };
  if (!answered.ok) return { ok: false, step: "the far end could not answer", error: answered.error };
  const finished = await probe.run<Outcome>(`window.finish(${JSON.stringify(answered.description)}, ${JSON.stringify(answered.candidates)})`);
  const arrived = (s: FarState) => (route === "data" ? s.messages > 0 : s.tracks.length > 0 && s.mediaBytes);
  const state = () => far.evaluate(() => (window as unknown as { farState(): Promise<unknown> }).farState()) as Promise<FarState>;
  let seen = await state();
  for (let waited = 0; !arrived(seen) && waited < 5000; waited += 250) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    seen = await state();
  }
  await probe.run("window.closePeer()");
  await far.evaluate(() => (window as unknown as { farPc?: RTCPeerConnection }).farPc?.close());
  return {
    ok: arrived(seen),
    probe: { ok: finished.ok, error: finished.error, connection: finished.connection, channel: finished.channel },
    farEnd: route === "data"
      ? { messages: seen.messages, connection: seen.connection }
      : { trackEvent: seen.tracks.length > 0, mediaBytes: seen.mediaBytes, connection: seen.connection },
  };
}

// What an attempt left in webRequest, the guard, the page's policy and the UDP socket. A loopback port is written
// as <port>, so the records of two runs compare.
async function attempt(probe: Probe, act: () => Promise<Outcome>): Promise<Record<string, unknown>> {
  const fromEvent = (await events()).length;
  const fromViolation = await probe.run<number>("window.violations.length");
  const fromDatagram = datagrams;
  const outcome = await act();
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  const seen = (await events()).slice(fromEvent).map((e) => ({
    event: e.event,
    url: e.url.replaceAll(`:${port}`, ":<port>"),
    contents: e.contents === probe.contents ? "this page" : e.contents === null ? "none" : "another",
    ...(e.error ? { error: e.error } : {}),
  }));
  const violations = (await probe.run<string[]>("window.violations")).slice(fromViolation).map((v) => v.replaceAll(`:${port}`, ":<port>"));
  return {
    outcome,
    webRequest: seen,
    guardCancelled: seen.some((e) => e.event === "onErrorOccurred" && e.error === "net::ERR_BLOCKED_BY_CLIENT"),
    violations,
    datagramsArrived: datagrams > fromDatagram,
  };
}

type Route = "peerConnection" | "dataChannel" | "mediaTrack" | "webTransport";

// One route on one probe, recorded.
async function tryRoute(probe: Probe, far: Frame, route: Route, camera: boolean): Promise<Record<string, unknown>> {
  if (route === "peerConnection") return attempt(probe, () => probe.run<Outcome>("window.tryPeer()"));
  if (route === "dataChannel") return attempt(probe, () => peerRoute(probe, far, "data", camera));
  if (route === "mediaTrack") return attempt(probe, () => peerRoute(probe, far, "media", camera));
  return {
    loopback: await attempt(probe, () => probe.run<Outcome>(`window.transport(${JSON.stringify(`https://127.0.0.1:${port}/`)})`)),
    granted: await attempt(probe, () => probe.run<Outcome>(`window.transport(${JSON.stringify(GRANTED)})`)),
  };
}

const ROUTES: Route[] = ["peerConnection", "dataChannel", "mediaTrack", "webTransport"];

async function every(probe: Probe, far: Frame, camera: boolean): Promise<Record<string, unknown>> {
  const routes: Record<string, unknown> = {};
  for (const route of ROUTES) routes[route] = await tryRoute(probe, far, route, camera);
  return { ...routes, control: await attempt(probe, () => probe.run<Outcome>(`window.control(${JSON.stringify(GRANTED)})`)) };
}

async function write(name: string, record: Record<string, unknown>): Promise<void> {
  fs.mkdirSync(records, { recursive: true });
  const electronVersion = await app!.evaluate(() => process.versions.electron);
  const text = JSON.stringify({ page: name, electron: electronVersion, ...record }, null, 2);
  fs.writeFileSync(path.join(records, `${name}.json`), `${text}\n`);
  console.log(`peer-probe record: ${name}\n${text}`);
}

const PEER_GRANTS = { "domain:granted.example.com": true };

test("widget", async () => {
  test.setTimeout(180_000);
  const board = await launch({ board: ["peer-probe", "tool-user"], grants: { "peer-probe": PEER_GRANTS, "tool-user": { "uses:tool-probe": true } } });
  const widget = await frameOf(board, "peer-probe");
  const far = await frameOf(board, "tool-user");
  const [contents] = await contentsAt("lobby-app://board/");
  const probe = inFrame(widget, contents!);
  await write("widget", { origin: await probe.run("self.origin"), routes: await every(probe, far, false) });
});

test("full page", async () => {
  test.setTimeout(180_000);
  const board = await launch({ board: ["tool-user"], grants: { "peer-probe": PEER_GRANTS, "tool-user": { "uses:tool-probe": true } } });
  const far = await frameOf(board, "tool-user");
  const page = await openPage(board);
  const [contents] = await contentsAt("lobby-app://m-peer-probe/page.html");
  const probe = inFrame(page, contents!);
  await write("full-page", { origin: await probe.run("self.origin"), routes: await every(probe, far, false) });
});

test("camera page", async () => {
  test.setTimeout(180_000);
  manifest("peer-probe", (m) => ({ ...m, permissions: ["camera", "microphone"] }));
  const board = await launch({
    board: ["tool-user"],
    grants: { "peer-probe": { ...PEER_GRANTS, camera: true, microphone: true }, "tool-user": { "uses:tool-probe": true } },
    camera: true,
  });
  const far = await frameOf(board, "tool-user");
  const page = await openPage(board);
  const [contents] = await contentsAt("lobby-app://m-peer-probe/page.html");
  const probe = inFrame(page, contents!);
  await write("camera-page", { origin: await probe.run("self.origin"), routes: await every(probe, far, true) });
});

test("page loaded unseen", async () => {
  test.setTimeout(240_000);
  manifest("tool-user", (m) => ({ ...m, uses: [...(m.uses as unknown[]), { microapp: "peer-probe", tools: ["hold"] }] }));
  const board = await launch({ board: ["tool-user"], grants: { "peer-probe": PEER_GRANTS, "tool-user": { "uses:tool-probe": true, "uses:peer-probe": true } } });
  const user = await frameOf(board, "tool-user");
  expect(await contentsAt("lobby-app://m-peer-probe/")).toEqual([]);

  // One hold call per route, so each stays well inside the tool call's time limit. Each call loads the page afresh.
  const used = new Set<number>();
  const routes: Record<string, unknown> = {};
  let origin: unknown;
  let url: string | undefined;
  for (const route of [...ROUTES, "control"] as const) {
    await user.evaluate(() => {
      const w = window as unknown as { holding: Promise<unknown>; lobby: { tools: { call(m: string, t: string, i: unknown): Promise<unknown> } } };
      w.holding = w.lobby.tools.call("peer-probe", "hold", {}).then((resolved) => ({ resolved }), (e: Error) => ({ rejected: e.message }));
    });
    let contents: number | undefined;
    await expect.poll(async () => {
      contents = (await contentsAt("lobby-app://m-peer-probe/")).find((id) => !used.has(id));
      if (contents === undefined) return "none";
      return inContents(contents).run<string>("document.body?.dataset.done ?? 'loading'").catch(() => "loading");
    }, LOADED).toBe("yes");
    used.add(contents!);
    const probe = inContents(contents!);
    origin ??= await probe.run("self.origin");
    url ??= await probe.run<string>("location.href");
    routes[route] = route === "control"
      ? await attempt(probe, () => probe.run<Outcome>(`window.control(${JSON.stringify(GRANTED)})`))
      : await tryRoute(probe, user, route, false);
    await probe.run("window.release()");
    expect(await user.evaluate(() => (window as unknown as { holding: Promise<unknown> }).holding)).toEqual({ resolved: { released: true } });
  }
  const { control, ...rest } = routes;
  await write("unseen-page", { origin, url, routes: { ...rest, control } });
});
