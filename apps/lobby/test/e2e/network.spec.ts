import { execFileSync } from "node:child_process";
import fs from "node:fs";
import https from "node:https";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type ElectronApplication, type Frame, type Page } from "@playwright/test";

// Every test gets temp folders of its own, as state.spec.ts does, and a certificate made for it with the system
// openssl. Three made-up names are mapped to a local HTTPS server by a test-only resolver rule, and that one
// certificate is trusted by a test-only check, both read only by an app that is not packaged. Nothing here
// reaches a real outside host.
const fixtures = path.join(__dirname, "../fixtures/microapps");
const LOADED = { timeout: 15_000 };
const HOSTS = ["granted.example.com", "off.example.com", "undeclared.example.com"];
const SETTINGS_URL = "lobby-app://settings/";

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

async function launch(): Promise<Page> {
  app = await electron.launch({
    args: ["."],
    env: {
      ...process.env, LOBBY_USER_DATA: userData, LOBBY_MICROAPPS_DIR: microapps, LOBBY_CLAUDE_SETTINGS: claudeSettings,
      LOBBY_TEST_HOST_RULES: HOSTS.map((h) => `MAP ${h} 127.0.0.1:${port}`).join(", "),
      LOBBY_TEST_CERT: certFile,
    },
  });
  return app.firstWindow();
}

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

test("a granted domain can be fetched, and a declared domain that is switched off, an undeclared one and 127.0.0.1 cannot", async () => {
  const frame = await probe(await launch());

  expect(await fetchIn(frame, "https://granted.example.com/data")).toEqual({ body: "from the local server" });
  expect(seen).toEqual([{ host: "granted.example.com", path: "/data" }]);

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
  expect(seen).toHaveLength(1);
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

test("a domain switched off while the page runs is refused at its next fetch", async () => {
  const page = await launch();
  const frame = await probe(page);
  expect(await fetchIn(frame, "https://granted.example.com/first")).toEqual({ body: "from the local server" });

  // Switched off through the settings view's own call, as settings-view.spec.ts makes it. The widget is not reloaded.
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

  expect(await fetchIn(frame, "https://granted.example.com/second")).toEqual({ rejected: expect.stringContaining("TypeError") });
  // The page's policy still lists the domain, so it was the main process's guard that refused the fetch.
  expect(await violations(frame)).toEqual([]);
  expect(seen).toEqual([{ host: "granted.example.com", path: "/first" }]);
});
