import { execFileSync } from "node:child_process";
import fs from "node:fs";
import https from "node:https";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { gateWords } from "../../src/main/microapps/words";
import { launchLobby } from "./launch-lobby";

// Every launch gets temp folders of its own: the profile, a copy of the fixture microapps, a Claude Code settings
// path that does not exist, a folder first on PATH whose `claude` runs the fake, and the file the command dialog's
// stand-in writes a line to each time it is asked. Each test rewrites only its own copy of session-probe's lobby.json
// and host.js, and writes its switches itself: the fixtures are copied in as the shipped folder, which would
// otherwise hold every switch at first sight. The host page is started and stopped through the main process's test
// hook, with no session. Nothing here reads or writes a real file or reaches a real host.
const fixtures = path.join(__dirname, "../fixtures/microapps");
const FAKE_CLAUDE = path.join(__dirname, "../fakes/fake-claude.mjs");
const LOADED = { timeout: 15_000 };
const HOST_URL = "lobby-app://m-session-probe/_lobby/host.html";
const PAGE_URL = "lobby-app://m-session-probe/page.html";
const SESSION = "a".repeat(32);
const NOT_STARTED = { ok: false, reason: "This microapp's host.js could not start." };
const NOT_ALLOWED = "This call is not allowed from this page.";
const COMMANDS_OFF = "Direct commands are switched off for this microapp.";
const RUNS = "window.ran = true;\n";

let temps: string[] = [];
let userData: string;
let microapps: string;
let claudeSettings: string;
let bin: string;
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
  bin = temp("lobby-e2e-bin-");
  // exec, so the fake is the process Lobby starts and ends.
  fs.writeFileSync(path.join(bin, "claude"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_CLAUDE}" "$@"\n`, { mode: 0o755 });
  asked = path.join(temp("lobby-e2e-asked-"), "asked");
  fs.writeFileSync(path.join(userData, "board.json"), JSON.stringify({ widgets: [] }));
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  // Removed only after the app has exited: Chromium writes the profile during its own shutdown.
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps = [];
});

// This test's copy of session-probe: its manifest with the fields given, and its host.js.
function probe(fields: Record<string, unknown>, hostJs: string | null = RUNS): void {
  const dir = path.join(microapps, "session-probe");
  const manifest = path.join(dir, "lobby.json");
  fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest, "utf8")), ...fields }));
  const script = path.join(dir, "host.js");
  if (hostJs === null) fs.rmSync(script);
  else fs.writeFileSync(script, hostJs);
}

async function launch(switches: Record<string, boolean>, opts: { args?: string[]; env?: Record<string, string> } = {}): Promise<Page> {
  fs.writeFileSync(path.join(userData, "grants.json"), JSON.stringify({ "session-probe": { "shared-sessions": true, ...switches } }));
  app = await launchLobby({
    args: [...(opts.args ?? []), "."],
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      FAKE_SCENARIO: "allow-flow",
      LOBBY_USER_DATA: userData,
      LOBBY_MICROAPPS_DIR: microapps,
      LOBBY_CLAUDE_SETTINGS: claudeSettings,
      LOBBY_TEST_COMMAND_ANSWER: "run-once",
      LOBBY_TEST_COMMAND_ASKED: asked,
      LOBBY_E2E_HOST: "1",
      LOBBY_E2E_TOOLS: "1",
      ...opts.env,
    },
  });
  const board = await app.firstWindow();
  await expect.poll(() => board.evaluate(() => typeof (window as unknown as { lobbyBoard?: unknown }).lobbyBoard), LOADED).toBe("object");
  return board;
}

type Started = { ok: true } | { ok: false; reason: string };
type HostHook = { start(id: string, session: string): Promise<Started>; stop(session: string): void };
const startHost = (session = SESSION) =>
  app!.evaluate((_e, s) => (globalThis as unknown as { lobbyE2eHost: HostHook }).lobbyE2eHost.start("session-probe", s), session);
const stopHost = (session = SESSION) =>
  app!.evaluate((_e, s) => (globalThis as unknown as { lobbyE2eHost: HostHook }).lobbyE2eHost.stop(s), session);

// The host page's contents, found by the address it loaded, and whether any window holds it.
const hostContents = () => app!.evaluate(({ BrowserWindow, webContents }, url) => {
  const c = webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL() === url);
  if (!c) return undefined;
  const inWindow = BrowserWindow.getAllWindows().some((w) => w.webContents.id === c.id
    || w.contentView.children.some((v) => (v as { webContents?: { id: number } }).webContents?.id === c.id));
  return { id: c.id, pid: c.getOSProcessId(), url: c.getURL(), inWindow, fromWindow: BrowserWindow.fromWebContents(c) !== null };
}, HOST_URL);

const contentsGone = (id: number) => app!.evaluate(({ webContents }, wcId) => {
  const c = webContents.fromId(wcId);
  return c === undefined || c.isDestroyed();
}, id);

// Code run in the host page's own world, where host.js runs and window.lobby is.
const inHost = <T>(code: string): Promise<T> => app!.evaluate(({ webContents }, [url, js]) => {
  const c = webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL() === url);
  if (!c) throw new Error("no host page");
  return c.executeJavaScript(js as string);
}, [HOST_URL, code] as const) as Promise<T>;

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// The OS process of every web contents that commits the host document from now on, recorded in the main process at
// its first commit, so a page that was refused can still be checked for.
const watchHostPages = () => app!.evaluate(({ app: electronApp }, url) => {
  const g = globalThis as unknown as { hostPids: number[] };
  g.hostPids = [];
  electronApp.on("web-contents-created", (_event, contents) => {
    contents.on("did-frame-navigate", (_e, committed, _code, _status, isMainFrame) => {
      if (isMainFrame && committed === url) g.hostPids.push(contents.getOSProcessId());
    });
  });
}, HOST_URL);
const hostPids = () => app!.evaluate(() => (globalThis as unknown as { hostPids: number[] }).hostPids);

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

// The settings view, opened from the board, and one window.lobbySettings call in it, as media.spec.ts makes them.
async function setPermission(board: Page, key: string, on: boolean): Promise<void> {
  await board.evaluate(() => (window as unknown as { lobbyBoard: { openSettings(): void } }).lobbyBoard.openSettings());
  let id: number | undefined;
  await expect.poll(async () => {
    id = await app!.evaluate(({ webContents }, url) => webContents.getAllWebContents().find((w) => w.getURL().startsWith(url))?.id,
      "lobby-app://settings/");
    if (id === undefined) return "none";
    return app!.evaluate(({ webContents }, wcId) => webContents.fromId(wcId)!.executeJavaScript("typeof window.lobbySettings"), id)
      .catch(() => "loading");
  }, LOADED).toBe("object");
  expect(await app!.evaluate(({ webContents }, [wcId, k, o]) => webContents.fromId(wcId as number)!.executeJavaScript(
    `window.lobbySettings.setPermission("session-probe", ${JSON.stringify(k)}, ${o}).then(() => "ok", (e) => String(e))`), [id!, key, on] as const))
    .toBe("ok");
}

const askedLines = () => (fs.existsSync(asked) ? fs.readFileSync(asked, "utf8").split("\n").filter(Boolean) : []);

// An agent task started from host.js. Its events are kept on the host page's window.
const runAgent = () => inHost<{ ok: true; taskId: string } | { ok: false; reason: string }>(`(() => {
  window.agentEvents = [];
  return window.lobby.agent.run({ prompt: "Made-up prompt for the host page." }, (e) => window.agentEvents.push(e));
})()`);
const agentEvents = () => inHost<{ type: string }[]>("window.agentEvents");
const runCommand = () => inHost<{ ok: boolean; stdout?: string; reason?: string }>(
  `window.lobby.commands.run(["/bin/echo", "hello from host.js"])`);

test("host.js holds exactly what its microapp's switches allow", async () => {
  test.setTimeout(60_000);
  probe({ permissions: ["agent-read", "commands"] });
  const board = await launch({ "agent-read": true, commands: false });
  expect(await startHost()).toEqual({ ok: true });
  expect(await inHost("window.ran")).toBe(true);

  // agent-read on: a task starts and its events reach host.js, to its done.
  expect(await runAgent()).toMatchObject({ ok: true });
  await expect.poll(async () => (await agentEvents()).map((e) => e.type).at(-1), LOADED).toBe("done");
  expect((await agentEvents()).some((e) => e.type === "text")).toBe(true);
  // commands off: refused, and nobody is asked.
  expect(await runCommand()).toEqual({ ok: false, reason: COMMANDS_OFF });
  expect(askedLines()).toEqual([]);

  // Switched over while the page runs: the same page, the opposite answers.
  await setPermission(board, "agent-read", false);
  await setPermission(board, "commands", true);
  expect(await runAgent()).toEqual({ ok: false, reason: gateWords("switched-off") });
  expect(await runCommand()).toMatchObject({ ok: true, stdout: "hello from host.js\n" });
  expect(askedLines()).toEqual(["asked"]);
});

test("host.js reaches a granted address and no other", async () => {
  test.setTimeout(60_000);
  // A local HTTPS server and a certificate made for this test, as network.spec.ts makes them. The granted name maps
  // to a public documentation address and is cancelled by the test at the send stage, before any socket; the other
  // two map to the local server, which would record a request that got out.
  const HOSTS = ["granted.example.com", "off.example.com", "undeclared.example.com"];
  const certs = temp("lobby-e2e-cert-");
  const certFile = path.join(certs, "cert.pem");
  const keyFile = path.join(certs, "key.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", keyFile, "-out", certFile, "-days", "1",
    "-subj", "/CN=lobby-e2e", "-addext", `subjectAltName=${[...HOSTS.map((h) => `DNS:${h}`), "IP:127.0.0.1"].join(",")}`], { stdio: "ignore" });
  const seen: string[] = [];
  const server = https.createServer({ key: fs.readFileSync(keyFile), cert: fs.readFileSync(certFile) }, (request, response) => {
    seen.push(request.headers.host ?? "");
    response.writeHead(200, { "access-control-allow-origin": "*", "content-type": "text/plain" });
    response.end("from the local server");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    probe({ network: ["granted.example.com", "off.example.com"] });
    await launch({ "domain:granted.example.com": true, "domain:off.example.com": false }, { env: {
      LOBBY_TEST_HOST_RULES: `MAP granted.example.com 203.0.113.7:${port}, MAP off.example.com 127.0.0.1:${port}, MAP undeclared.example.com 127.0.0.1:${port}`,
      LOBBY_TEST_CERT: certFile,
    } });
    await app!.evaluate(({ session }, hosts) => {
      const sent: string[] = [];
      (globalThis as unknown as { sent: string[] }).sent = sent;
      session.defaultSession.webRequest.onBeforeSendHeaders((details, callback) => {
        let host = "";
        try {
          host = new URL(details.url).host;
        } catch {
          // Not an address: not one of ours.
        }
        if (!hosts.includes(host)) return callback({});
        sent.push(details.url);
        callback({ cancel: host === "granted.example.com" });
      });
    }, HOSTS);
    const sent = () => app!.evaluate(() => (globalThis as unknown as { sent: string[] }).sent);
    expect(await startHost()).toEqual({ ok: true });
    const fetchIn = (url: string) => inHost<string>(
      `fetch(${JSON.stringify(url)}, { cache: "no-store" }).then((r) => r.text(), (e) => String(e))`);

    expect(await fetchIn("https://granted.example.com/data")).toContain("TypeError");
    expect(await sent()).toEqual(["https://granted.example.com/data"]);
    for (const url of ["https://off.example.com/data", "https://undeclared.example.com/data", `https://127.0.0.1:${port}/data`]) {
      expect(await fetchIn(url), url).toContain("TypeError");
    }
    expect(await sent()).toEqual(["https://granted.example.com/data"]);
    expect(seen).toEqual([]);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("the host page gets no camera or microphone and registers no tool", async () => {
  test.setTimeout(60_000);
  probe({
    permissions: ["camera", "microphone"],
    tools: [{ name: "echo", description: "Gives back the text it is given.", inputSchema: { type: "object", properties: {} } }],
  });
  await launch({ camera: true, microphone: true }, { args: ["--use-fake-device-for-media-stream"] });
  expect(await startHost()).toEqual({ ok: true });

  // Its origin is opaque, so Chromium refuses it before any handler is asked.
  expect(await inHost("self.origin")).toBe("null");
  for (const constraints of [{ video: true }, { audio: true }, { video: true, audio: true }]) {
    expect(await inHost(`navigator.mediaDevices.getUserMedia(${JSON.stringify(constraints)}).then(() => "live", (e) => e.name)`))
      .toBe("SecurityError");
  }

  // The registration is answered, refused, and leaves nothing registered.
  await app!.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (event: unknown, ...args: unknown[]) => unknown> })._invokeHandlers;
    const original = handlers.get("lobby:tool-register")!;
    const g = globalThis as unknown as { registrations: unknown[] };
    g.registrations = [];
    handlers.set("lobby:tool-register", async (event, ...args) => {
      const answer = await original(event, ...args);
      g.registrations.push(answer);
      return answer;
    });
  });
  await inHost(`document.modelContext.registerTool({ name: "echo", execute: () => ({ echo: "host" }) })`);
  type Tools = { registered(id: string): string[]; listed(id: string): { name: string }[] };
  await expect.poll(() => app!.evaluate(() => (globalThis as unknown as { registrations: unknown[] }).registrations), LOADED)
    .toEqual([{ ok: false, reason: "Only the microapp's own widget or page can serve a tool." }]);
  expect(await app!.evaluate(() => (globalThis as unknown as { lobbyE2eTools: Tools }).lobbyE2eTools.registered("session-probe"))).toEqual([]);
  expect((await app!.evaluate(() => (globalThis as unknown as { lobbyE2eTools: Tools }).lobbyE2eTools.listed("session-probe"))).map((t) => t.name))
    .toEqual(["echo"]);
});

test("host.js reads and writes its microapp's state", async () => {
  test.setTimeout(60_000);
  probe({});
  const board = await launch({});
  expect(await startHost()).toEqual({ ok: true });

  // A page nobody sees: at its fixed address, in no window.
  const contents = (await hostContents())!;
  expect(contents).toMatchObject({ url: HOST_URL, inWindow: false, fromWindow: false });
  expect(alive(contents.pid)).toBe(true);

  expect(await inHost(`window.lobby.state.set("from-host", { n: 1 }).then(() => window.lobby.state.get("from-host"))`)).toEqual({ n: 1 });
  // The microapp's own page reads what host.js wrote, and host.js reads what the page writes: one store.
  const page = await openPage(board);
  type State = { get(k: string): Promise<unknown>; set(k: string, v: unknown): Promise<void> };
  expect(await page.evaluate(() => (window as unknown as { lobby: { state: State } }).lobby.state.get("from-host"))).toEqual({ n: 1 });
  await page.evaluate(() => (window as unknown as { lobby: { state: State } }).lobby.state.set("from-page", "kept"));
  expect(await inHost(`window.lobby.state.get("from-page")`)).toBe("kept");
  expect(await inHost(`window.lobby.state.keys()`)).toEqual(expect.arrayContaining(["from-host", "from-page"]));
  expect(await run(board, "close_microapp", { id: "session-probe" })).toMatchObject({ ok: true });

  // Stopped: its contents and its process are gone.
  await stopHost();
  await expect.poll(() => contentsGone(contents.id)).toBe(true);
  await expect.poll(() => alive(contents.pid), LOADED).toBe(false);
  expect(await hostContents()).toBeUndefined();
});

test("window.lobby.host is refused from the microapp's own page", async () => {
  test.setTimeout(60_000);
  probe({});
  const board = await launch({});
  expect(await startHost()).toEqual({ ok: true });
  expect(await inHost("typeof window.lobby.host")).toBe("object");
  const page = await openPage(board);
  expect(await page.evaluate(() => typeof (window as unknown as { lobby: { host?: unknown } }).lobby.host)).toBe("undefined");
  expect(await page.evaluate(() => typeof (window as unknown as { lobby: { state?: unknown } }).lobby.state)).toBe("object");

  // The host channel sent by hand through its registered handler: from the full page's frame it is refused, and from
  // the host page's own frame it is accepted.
  const sendFrom = (url: string) => app!.evaluate(({ ipcMain, webContents }, u) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (event: unknown, ...args: unknown[]) => unknown> })._invokeHandlers;
    const senderFrame = webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL() === u)!.mainFrame;
    return Promise.resolve().then(() => handlers.get("lobby:host-started")!({ senderFrame }, true))
      .then(() => "accepted", (e: Error) => e.message);
  }, url);
  expect(await sendFrom(PAGE_URL)).toBe(NOT_ALLOWED);
  expect(await sendFrom(HOST_URL)).toBe("accepted");
});

test("a host.js that throws or is missing is refused and leaves no page", async () => {
  test.setTimeout(60_000);
  probe({}, "window.ran = true;\nthrow new Error(\"made-up failure\");\n");
  await launch({});
  await watchHostPages();

  // The start is refused as the page is told to close; Electron takes its contents away a moment later.
  expect(await startHost()).toEqual(NOT_STARTED);
  await expect.poll(hostContents, LOADED).toBeUndefined();
  probe({}, null);
  expect(await startHost("b".repeat(32))).toEqual(NOT_STARTED);
  await expect.poll(hostContents, LOADED).toBeUndefined();
  // Both pages loaded the host document, and both of their processes are gone.
  const pids = await hostPids();
  expect(pids).toHaveLength(2);
  for (const pid of pids) await expect.poll(() => alive(pid), LOADED).toBe(false);

  // The same microapp with a host.js that runs starts, so it was the script that was refused.
  probe({}, RUNS);
  expect(await startHost("c".repeat(32))).toEqual({ ok: true });
  expect(await inHost("window.ran")).toBe(true);
});
