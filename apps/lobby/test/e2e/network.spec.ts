import { execFileSync } from "node:child_process";
import fs from "node:fs";
import https from "node:https";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Frame, type Page } from "@playwright/test";
import { launchLobby } from "./launch-lobby";

// Every test gets temp folders of its own, as state.spec.ts does, and a certificate made for it with the system
// openssl. Made-up names are mapped by a test-only resolver rule, either to a local HTTPS server that the one
// certificate is trusted for, or to a public documentation address (TEST-NET-3), both read only by an app that is
// not packaged. Lobby refuses a granted name that resolves to this machine, so a request that Lobby lets through
// to a public address is recorded and cancelled by the test before it is sent: no socket is opened. Nothing here
// reaches a real outside host.
const fixtures = path.join(__dirname, "../fixtures/microapps");
const LOADED = { timeout: 15_000 };
const HOSTS = ["granted.example.com", "off.example.com", "undeclared.example.com"];
const SETTINGS_URL = "lobby-app://settings/";
const LOOPBACK = "127.0.0.1";
const PUBLIC = "203.0.113.7";

let temps: string[] = [];
let userData: string;
let microapps: string;
let claudeSettings: string;
let certFile: string;
let server: https.Server;
let port: number;
let seen: { host: string; path: string }[];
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
  claudeSettings = path.join(temp("lobby-e2e-claude-"), "settings.json");
  fs.writeFileSync(path.join(userData, "board.json"), JSON.stringify({ widgets: [{ id: "net-probe", size: "small" }] }));
  fs.writeFileSync(path.join(userData, "grants.json"), JSON.stringify({
    "net-probe": { "domain:granted.example.com": true, "domain:off.example.com": false },
  }));

  // A missing openssl fails the test: it is never skipped.
  const certs = temp("lobby-e2e-cert-");
  certFile = path.join(certs, "cert.pem");
  const keyFile = path.join(certs, "key.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", keyFile, "-out", certFile, "-days", "1",
    "-subj", "/CN=lobby-e2e", "-addext", `subjectAltName=${[...HOSTS.map((h) => `DNS:${h}`), "IP:127.0.0.1"].join(",")}`], { stdio: "ignore" });

  // The page's origin is opaque, so every answer allows any origin. Each request is recorded by its Host and path.
  seen = [];
  server = https.createServer({ key: fs.readFileSync(keyFile), cert: fs.readFileSync(certFile) }, (request, response) => {
    seen.push({ host: request.headers.host ?? "", path: request.url ?? "" });
    const script = request.url === "/run.js";
    response.writeHead(200, { "access-control-allow-origin": "*", "content-type": script ? "text/javascript" : "text/plain" });
    response.end(script ? "window.ran = true;" : "from the local server");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  // Removed only after the app has exited: Chromium writes the profile during its own shutdown.
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps = [];
});

// Unless a test says otherwise, the granted name is public and the other two are the local server, so a request
// for either that got out would be recorded there.
async function launch(granted = PUBLIC): Promise<Page> {
  const address: Record<string, string> = { "granted.example.com": granted, "off.example.com": LOOPBACK, "undeclared.example.com": LOOPBACK };
  app = await launchLobby({
    args: ["."],
    env: {
      ...process.env, LOBBY_USER_DATA: userData, LOBBY_MICROAPPS_DIR: microapps, LOBBY_CLAUDE_SETTINGS: claudeSettings,
      LOBBY_TEST_HOST_RULES: HOSTS.map((h) => `MAP ${h} ${address[h]}:${port}`).join(", "),
      LOBBY_TEST_CERT: certFile,
    },
  });
  const page = await app.firstWindow();
  // Every request to a made-up name that reaches the send stage, which comes after Lobby's own checks and before
  // any socket. One to the public address is cancelled there; one to the local server is let through.
  await app.evaluate(({ session }, [hosts, toPublic]) => {
    const sent: string[] = [];
    (globalThis as unknown as { sent: string[] }).sent = sent;
    session.defaultSession.webRequest.onBeforeSendHeaders((details, callback) => {
      let host = "";
      try {
        host = new URL(details.url).host;
      } catch {
        // Not an address: not one of ours.
      }
      if (!(hosts as string[]).includes(host)) return callback({});
      sent.push(details.url);
      callback({ cancel: (toPublic as string[]).includes(host) });
    });
  }, [HOSTS, HOSTS.filter((h) => address[h] === PUBLIC)] as const);
  return page;
}

const sent = () => app!.evaluate(() => (globalThis as unknown as { sent: string[] }).sent);

async function probe(page: Page): Promise<Frame> {
  await expect(page.frameLocator('iframe[data-microapp="net-probe"]').locator("body[data-done=yes]")).toBeAttached(LOADED);
  const frame = await (await page.locator('iframe[data-microapp="net-probe"]').elementHandle())?.contentFrame();
  if (!frame) throw new Error("no frame for net-probe");
  // Each violation of the page's own policy, so a test can tell the header's refusal from the guard's.
  await frame.evaluate(() => {
    const w = window as unknown as { violations: string[] };
    w.violations = [];
    addEventListener("securitypolicyviolation", (e) => w.violations.push(`${e.effectiveDirective} ${e.blockedURI}`));
  });
  return frame;
}

type Outcome = { body: string } | { rejected: string };
const fetchIn = (frame: Frame, url: string): Promise<Outcome> => frame.evaluate((u) =>
  fetch(u, { cache: "no-store" }).then((r) => r.text()).then((body) => ({ body }), (e: Error) => ({ rejected: String(e) })), url);

const violations = (frame: Frame) => frame.evaluate(() => (window as unknown as { violations: string[] }).violations);
const hostsSeen = () => seen.map((r) => r.host);

// The granted fetch is let through by the page's policy and Lobby's guard to the send stage, where the test
// cancels it: a name that resolves to a public address cannot reach the local server (the orchestrator's
// instruction for this round, which replaces "resolves with the server's body").
test("a granted domain can be fetched, and a declared domain that is switched off, an undeclared one and 127.0.0.1 cannot", async () => {
  const frame = await probe(await launch());

  expect(await fetchIn(frame, "https://granted.example.com/data")).toEqual({ rejected: expect.stringContaining("TypeError") });
  expect(await sent()).toEqual(["https://granted.example.com/data"]);

  for (const url of ["https://off.example.com/data", "https://undeclared.example.com/data", `https://127.0.0.1:${port}/data`]) {
    expect(await fetchIn(frame, url), url).toEqual({ rejected: expect.stringContaining("TypeError") });
  }
  // The page's own policy refused each of the three before any request was made.
  await expect.poll(() => violations(frame)).toEqual([
    "connect-src https://off.example.com/data",
    "connect-src https://undeclared.example.com/data",
    `connect-src https://127.0.0.1:${port}/data`,
  ]);
  expect(hostsSeen()).not.toContain("off.example.com");
  expect(hostsSeen()).not.toContain("undeclared.example.com");
  expect(hostsSeen().filter((h) => h.startsWith("127.0.0.1"))).toEqual([]);
  expect(seen).toEqual([]);
  expect(await sent()).toEqual(["https://granted.example.com/data"]);
});

test("a script from a granted domain does not run", async () => {
  const frame = await probe(await launch());

  const outcome = await frame.evaluate(() => new Promise<string>((resolve) => {
    const script = document.createElement("script");
    script.src = "https://granted.example.com/run.js";
    script.addEventListener("load", () => resolve("load"));
    script.addEventListener("error", () => resolve("error"));
    document.body.append(script);
  }));
  expect(outcome).toBe("error");
  expect(await frame.evaluate(() => (window as unknown as { ran?: boolean }).ran)).toBeUndefined();
  await expect.poll(() => violations(frame)).toEqual(["script-src-elem https://granted.example.com/run.js"]);
  expect(seen.map((r) => r.path)).not.toContain("/run.js");
  expect(seen).toEqual([]);
});

test("a domain switched off while the page runs loads the widget again, and is refused at its next fetch", async () => {
  const page = await launch();
  const frame = await probe(page);
  await fetchIn(frame, "https://granted.example.com/first");
  expect(await sent()).toEqual(["https://granted.example.com/first"]);

  // Switched off through the settings view's own call, as settings-view.spec.ts makes it. The widget loads again, so its
  // policy no longer names the domain (ADR 0110). What the guard does in between is network-guard.test.ts's.
  await frame.evaluate("window.before = true");
  await page.evaluate(() => (window as unknown as { lobbyBoard: { openSettings(): void } }).lobbyBoard.openSettings());
  let id: number | undefined;
  await expect.poll(async () => {
    id = await app!.evaluate(({ webContents }, url) => webContents.getAllWebContents().find((w) => w.getURL().startsWith(url))?.id, SETTINGS_URL);
    if (id === undefined) return "none";
    return app!.evaluate(({ webContents }, wcId) => webContents.fromId(wcId)!.executeJavaScript("typeof window.lobbySettings"), id)
      .catch(() => "loading");
  }, LOADED).toBe("object");
  expect(await app!.evaluate(({ webContents }, wcId) => webContents.fromId(wcId)!.executeJavaScript(
    `window.lobbySettings.setPermission("net-probe", "domain:granted.example.com", false).then(() => "ok", (e) => String(e))`), id!)).toBe("ok");

  await expect.poll(async () => (await page.locator('iframe[data-microapp="net-probe"]').elementHandle().then((h) => h!.contentFrame()))!
    .evaluate("window.before === undefined && document.body.dataset.done === 'yes'").catch(() => false), LOADED).toBe(true);
  const again = await probe(page);
  expect(await fetchIn(again, "https://granted.example.com/second")).toEqual({ rejected: expect.stringContaining("TypeError") });
  await expect.poll(() => violations(again)).toEqual(["connect-src https://granted.example.com/second"]);
  expect(await sent()).toEqual(["https://granted.example.com/first"]);
  expect(seen).toEqual([]);
});

test("a granted domain whose name resolves to 127.0.0.1 is refused, and the local server records no request", async () => {
  const frame = await probe(await launch(LOOPBACK));

  expect(await fetchIn(frame, "https://granted.example.com/data")).toEqual({ rejected: expect.stringContaining("TypeError") });
  // The page's policy allowed it, so it was the guard's look-up that refused it, before the send stage.
  expect(await violations(frame)).toEqual([]);
  expect(await sent()).toEqual([]);
  expect(seen).toEqual([]);
});

test("an outside request from a frame that cannot be named is refused", async () => {
  const frame = await probe(await launch());
  // A nested frame inside the widget holds the widget's own policy, so its policy lets the granted domain out.
  await frame.evaluate(() => new Promise<void>((resolve) => {
    const nested = document.createElement("iframe");
    nested.srcdoc = "<p>nested</p>";
    nested.addEventListener("load", () => resolve());
    document.body.append(nested);
  }));
  const nested = frame.childFrames()[0];
  if (!nested) throw new Error("no nested frame in the net-probe's widget");
  await nested.evaluate(() => {
    const w = window as unknown as { violations: string[] };
    w.violations = [];
    addEventListener("securitypolicyviolation", (e) => w.violations.push(`${e.effectiveDirective} ${e.blockedURI}`));
  });

  expect(await fetchIn(nested, "https://granted.example.com/nested")).toEqual({ rejected: expect.stringContaining("TypeError") });
  expect(await violations(nested)).toEqual([]);
  expect(await sent()).toEqual([]);
  // The widget's own frame is still let through.
  await fetchIn(frame, "https://granted.example.com/own");
  expect(await sent()).toEqual(["https://granted.example.com/own"]);
  expect(seen).toEqual([]);
});
