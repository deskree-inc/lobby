import dgram from "node:dgram";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Frame, type Page } from "@playwright/test";
import { launchLobby } from "./launch-lobby";

// What a microapp could reach with its outside addresses off, in the real app (ADR 0110, threat-model row 106). A name
// looked up is enough to carry words out, and neither a page's policy nor the network guard sees one, so what counts is
// Chromium's own log of every name it was asked for. The made-up names are under example.com, and none is asked for unless
// a test fails.
const fixtures = path.join(__dirname, "../fixtures/microapps");
const LOADED = { timeout: 15_000 };
const PAGE_URL = "lobby-app://m-peer-probe/page.html";
const SETTLE_MS = 1000;

let temps: string[] = [];
let userData: string;
let microapps: string;
let far: dgram.Socket | undefined;
let app: ElectronApplication | undefined;

const temp = (prefix: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
};
const settle = () => new Promise((resolve) => setTimeout(resolve, SETTLE_MS));

test.beforeEach(() => {
  userData = temp("lobby-e2e-");
  microapps = path.join(temp("lobby-e2e-microapps-"), "microapps");
  fs.cpSync(fixtures, microapps, { recursive: true });
  fs.writeFileSync(path.join(userData, "board.json"), JSON.stringify({ widgets: [{ id: "peer-probe", size: "small" }] }));
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  if (far) await new Promise<void>((resolve) => far!.close(() => resolve()));
  far = undefined;
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps = [];
});

async function launch(granted: boolean, rules?: string): Promise<{ board: Page; widget: () => Promise<Frame>; page: Page }> {
  fs.writeFileSync(path.join(userData, "grants.json"), JSON.stringify({ "peer-probe": { "domain:granted.example.com": granted } }));
  app = await launchLobby({ args: [...(rules === undefined ? [] : [`--host-resolver-rules=${rules}`]), "."], env: { ...process.env, LOBBY_USER_DATA: userData, LOBBY_MICROAPPS_DIR: microapps,
    LOBBY_CLAUDE_SETTINGS: path.join(temp("lobby-e2e-claude-"), "settings.json") } });
  const board = await app.firstWindow();
  const holder = board.locator('iframe[data-microapp="peer-probe"]');
  await expect(holder.contentFrame().locator("body[data-done=yes]")).toBeAttached(LOADED);
  await board.evaluate(() => (window as unknown as { lobbyBoard: { run(n: string, i: unknown): Promise<unknown> } }).lobbyBoard
    .run("open_microapp", { id: "peer-probe", where: "inside" }));
  const pages = () => app!.windows().filter((p) => !p.isClosed() && p.url() === PAGE_URL);
  await expect.poll(() => pages().length, LOADED).toBe(1);
  await expect(pages()[0]!.locator("body[data-done=yes]")).toBeAttached(LOADED);
  return { board, widget: async () => (await (await holder.elementHandle())!.contentFrame())!, page: pages()[0]! };
}

// Input as the mouse gives it, sent to the page's own contents.
const mouse = (type: "mouseMove" | "mouseDown" | "mouseUp") => app!.evaluate(({ webContents }, [url, type]) => {
  webContents.getAllWebContents().find((w) => w.getURL() === url)!.sendInputEvent({ type, x: 40, y: 40, ...(type === "mouseMove" ? {} : { button: "left", clickCount: 1 }) } as Electron.MouseInputEvent);
}, [PAGE_URL, type] as const);

test("no name a widget or a full page gives is looked up, from a link in it, from a frame inside it, or under the pointer", async () => {
  const { widget, page } = await launch(false);
  const net = path.join(temp("lobby-e2e-net-"), "net.json");
  await app!.evaluate(({ session }, file) => session.defaultSession.netLog.startLogging(file), net);
  // Lobby's own lookup, answered on this machine, so a log with nothing in it isn't taken for silence.
  await app!.evaluate(({ session }) => session.defaultSession.resolveHost("lobbys-own.localhost").catch(() => undefined));
  for (const [where, name] of [[await widget(), "widget"], [page, "page"]] as const) {
    await where.evaluate((name) => {
      const hints = (at: string) => ["dns-prefetch", "preconnect"].map((rel) => `<link rel="${rel}" href="https://${rel}-${at}-marker.example.com">`).join("");
      document.head.insertAdjacentHTML("beforeend", `<meta http-equiv="x-dns-prefetch-control" content="on">${hints(name)}`);
      const inner = document.createElement("iframe");
      inner.srcdoc = hints(`${name}-inner`);
      document.body.append(inner);
    }, name);
  }
  await page.evaluate(() => {
    const link = document.createElement("a");
    link.href = "https://pointer-marker.example.com/";
    link.target = "_blank";
    link.textContent = "A link";
    link.style.cssText = "position: fixed; inset: 0; font-size: 60px";
    document.body.append(link);
  });
  for (const type of ["mouseMove", "mouseDown", "mouseUp"] as const) await mouse(type);
  await settle();
  await app!.evaluate(({ session }) => session.defaultSession.netLog.stopLogging());
  const log = fs.readFileSync(net, "utf8");
  expect(log.includes("lobbys-own.localhost")).toBe(true);
  expect([...new Set(log.match(/[a-z-]+-marker\.example\.com/g) ?? [])]).toEqual([]);
});

test("a full page that tries to leave its site is loaded again, and is still its microapp's", async () => {
  const { page } = await launch(false);
  for (const to of ["https://outside.example.com/", "lobby-app://m-net-probe/widget.html"]) {
    // Loaded again once in ten seconds, so a page that leaves as it loads doesn't load for ever.
    if (to !== "https://outside.example.com/") await new Promise((resolve) => setTimeout(resolve, 10_000));
    await page.evaluate("window.before = true");
    await app!.evaluate(({ webContents }, [url, to]) => {
      void webContents.getAllWebContents().find((w) => w.getURL() === url)!.executeJavaScript(`location.href = ${JSON.stringify(to)}`).catch(() => undefined);
    }, [PAGE_URL, to] as const);
    await expect.poll(() => app!.evaluate(({ webContents }, url) => webContents.getAllWebContents().find((w) => w.getURL() === url)
      ?.executeJavaScript("window.before === undefined && document.body?.dataset.done === 'yes' && window.lobby.state.get('x').then(() => 'answered', String)").catch(() => "loading"), PAGE_URL), LOADED).toBe("answered");
  }
});

test("a domain switched off while the microapp is open is out of its reach at once, WebTransport included", async () => {
  far = dgram.createSocket("udp4");
  let packets = 0;
  far.on("message", () => { packets += 1; });
  await new Promise<void>((resolve) => far!.bind(0, "127.0.0.1", resolve));
  const { board, widget, page } = await launch(true, `MAP granted.example.com 127.0.0.1:${(far.address() as AddressInfo).port}`);
  const reach = async (where: Page | Frame) => {
    packets = 0;
    await where.evaluate(() => { new WebTransport("https://granted.example.com/").ready.catch(() => undefined); }).catch(() => undefined);
    await settle();
    return packets > 0;
  };
  expect(await reach(page)).toBe(true);
  expect(await reach(await widget())).toBe(true);

  await page.evaluate("window.before = true");
  await (await widget()).evaluate("window.before = true");
  await board.evaluate(() => (window as unknown as { lobbyBoard: { openSettings(): Promise<unknown> } }).lobbyBoard.openSettings());
  await expect.poll(() => app!.windows().some((w) => w.url() === "lobby-app://settings/")).toBe(true);
  const settings = app!.windows().find((w) => w.url() === "lobby-app://settings/")!;
  await settings.waitForLoadState("load");
  await settings.evaluate(() => (window as unknown as { lobbySettings: { setPermission(id: string, key: string, on: boolean): Promise<unknown> } })
    .lobbySettings.setPermission("peer-probe", "domain:granted.example.com", false));

  for (const where of [async () => page, widget]) {
    await expect.poll(async () => (await where()).evaluate("window.before === undefined && document.body.dataset.done === 'yes'").catch(() => false), LOADED).toBe(true);
  }
  // The connections the old documents had say goodbye first.
  await expect.poll(async () => { packets = 0; await settle(); return packets; }, LOADED).toBe(0);
  expect(await reach(page)).toBe(false);
  expect(await reach(await widget())).toBe(false);
});
