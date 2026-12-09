import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Frame, type Page } from "@playwright/test";
import { launchLobby } from "./launch-lobby";
import { painted } from "./widget-frame";

// The glance as it ships: every launch loads the repository's own microapps folder, with a temp profile and a Claude
// Code settings path that does not exist. Nothing here reads or writes a real one. That settings file never exists, so
// Claude Code's hooks always read as not installed and the widget's empty sentence is "No harness is connected".
const shipped = path.join(__dirname, "../../../../microapps");
const glanceDir = path.join(shipped, "glance");
const hooks = path.join(__dirname, "../fixtures/claude-code/hooks");
const SITE = "lobby-app://m-glance";
const PAGE = `${SITE}/page.html`;
const SETTINGS = "lobby-app://settings/";
const FIRST_FEED = { timeout: 15_000 }; // the first state() can spend up to 5 s looking up the claude program
const NO_HARNESS = "No harness is connected";
const SWITCHED_OFF = "Lobby's access to your sessions is switched off for this microapp";

let temps: string[] = [];
let userData: string;
let app: ElectronApplication | undefined;
let problems: string[] = [];

const temp = (prefix: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
};

test.beforeEach(() => {
  userData = temp("lobby-e2e-");
  problems = [];
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  // Removed only after the app has exited: Chromium writes the profile during its own shutdown.
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps = [];
});

const ours = (url: string) => url.startsWith(SITE);

// Policy violations and failed requests of the glance's widget frame and its full page.
function watch(page: Page): void {
  page.on("console", (m) => {
    if (/Content Security Policy|Refused to/i.test(m.text()) && (m.text().includes(SITE) || ours(m.location().url))) {
      problems.push(`console: ${m.text()}`);
    }
  });
  page.on("requestfailed", (r) => { if (ours(r.frame().url()) || ours(r.url())) problems.push(`failed: ${r.url()}`); });
  page.on("response", (r) => { if (r.status() >= 400 && (ours(r.frame().url()) || ours(r.url()))) problems.push(`${r.status()}: ${r.url()}`); });
}

async function launch(): Promise<Page> {
  app = await launchLobby({
    args: ["."],
    env: {
      ...process.env,
      LOBBY_USER_DATA: userData,
      LOBBY_MICROAPPS_DIR: shipped,
      LOBBY_CLAUDE_SETTINGS: path.join(temp("lobby-e2e-claude-"), "settings.json"),
    },
  });
  // Every window from the start, so a full page is watched from its first load.
  app.on("window", watch);
  const board = await app.firstWindow();
  for (const page of app.windows()) if (page !== board) watch(page);
  watch(board);
  return board;
}

const writeBoard = (size: "small" | "medium") =>
  fs.writeFileSync(path.join(userData, "board.json"), JSON.stringify({ widgets: [{ id: "glance", size }] }));

const widget = (page: Page) => page.frameLocator('iframe[data-microapp="glance"]');

async function frameOf(page: Page): Promise<Frame> {
  const handle = await page.locator('iframe[data-microapp="glance"]').elementHandle();
  const frame = await handle?.contentFrame();
  if (!frame) throw new Error("no frame for the glance");
  return frame;
}

// The widget's first drawn state: its sentence, which its script writes once the first sessions read has answered.
async function firstDrawn(page: Page, sentence = NO_HARNESS): Promise<void> {
  await expect(widget(page).getByText(sentence)).toBeVisible(FIRST_FEED);
}

async function ingestUrl(): Promise<string> {
  const conf = path.join(userData, "ingest-claude-code.conf");
  await expect.poll(() => (fs.existsSync(conf) ? fs.readFileSync(conf, "utf8") : ""), FIRST_FEED)
    .toMatch(/^url = "http:\/\/127\.0\.0\.1:\d+\/hooks\/claude-code\/[0-9a-f]{64}"\n?$/);
  return /"(.*)"/.exec(fs.readFileSync(conf, "utf8"))![1]!;
}

const fixture = (name: string) => JSON.parse(fs.readFileSync(path.join(hooks, `${name}.json`), "utf8")) as Record<string, unknown>;

async function postHook(payload: Record<string, unknown>): Promise<void> {
  const response = await fetch(await ingestUrl(), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  expect(response.status).toBe(200);
}

type Run = (name: string, input?: unknown) => Promise<{ ok: boolean; value?: unknown; reason?: string }>;
const run = (board: Page, name: string, input?: unknown) =>
  board.evaluate(([n, i]) => (window as unknown as { lobbyBoard: { run: Run } }).lobbyBoard.run(n as string, i), [name, input] as const);

// The Playwright page at an address, once it has loaded.
async function pageOf(url: string): Promise<Page> {
  let found: Page | undefined;
  await expect.poll(() => {
    found = app!.windows().find((p) => !p.isClosed() && p.url().startsWith(url));
    return found !== undefined;
  }).toBe(true);
  await found!.waitForLoadState("load");
  return found!;
}

const setClipboard = (text: string) => app!.evaluate(({ clipboard }, t) => clipboard.writeText(t), text);
const getClipboard = () => app!.evaluate(({ clipboard }) => clipboard.readText());

test("a first start shows the Needs you widget on the board", async () => {
  const board = await launch();
  await expect(board.locator('iframe[data-microapp="calendar"]')).toBeAttached(FIRST_FEED);
  await expect(board.locator('iframe[data-microapp="glance"]')).toBeAttached();
  await expect(widget(board).getByText("Needs you", { exact: true })).toBeVisible();
  await firstDrawn(board);

  // A terminal turn end: no session_title, so the session is finished. No test wrote a grant, so it reached the widget
  // through the grant a shipped microapp holds from first sight.
  await postHook(fixture("Stop"));
  await expect(widget(board).locator(".x-session").filter({ hasText: "Finished" })).toBeVisible();
  await expect(widget(board).locator(".x-session .c-pill.finished")).toHaveText("Finished");
  expect(problems).toEqual([]);
});

test("a PermissionRequest fixture posted by the forwarding script shows as Waiting with the tool's name within 500 ms, and SessionEnd removes it", async () => {
  writeBoard("medium");
  const board = await launch();
  await ingestUrl();
  // The address file is the app's; the script that reads it is copied beside it, as the installer does on connect.
  const script = path.join(userData, "hook-forward.sh");
  fs.copyFileSync(path.join(__dirname, "../../resources/hook-forward.sh"), script);
  fs.chmodSync(script, 0o700);
  await firstDrawn(board);

  execFileSync("/bin/sh", [script, "claude-code"], { input: fs.readFileSync(path.join(hooks, "PermissionRequest.json")) });
  // The script has exited: the row must reach the widget within 500 ms.
  await expect(widget(board).locator(".x-session").filter({ hasText: "Waiting" }).filter({ hasText: "Write" })).toBeVisible({ timeout: 500 });

  execFileSync("/bin/sh", [script, "claude-code"], { input: fs.readFileSync(path.join(hooks, "SessionEnd.json")) });
  await expect(widget(board).locator(".x-session")).toHaveCount(0);
  expect(problems).toEqual([]);
});

test("a Stop fixture with a session_title shows as Idle with Waiting for your next message", async () => {
  writeBoard("medium");
  const board = await launch();
  await firstDrawn(board);
  await postHook({ ...fixture("Stop"), session_title: "Tidy the glance stylesheet" });
  const row = widget(board).locator(".x-session").filter({ hasText: "Tidy the glance stylesheet" });
  await expect(row).toBeVisible();
  await expect(row.locator(".c-pill.idle")).toHaveText("Idle");
  await expect(row.getByText("Waiting for your next message")).toBeVisible();
  expect(problems).toEqual([]);
});

test("no tool input from the fixture is anywhere in the widget's text", async () => {
  writeBoard("medium");
  const board = await launch();
  await firstDrawn(board);
  const pathMarker = "lobby-e2e-tool-input-path-marker";
  const contentMarker = "lobby-e2e-tool-input-content-marker";
  await postHook({
    ...fixture("PermissionRequest"),
    cwd: "/tmp/lobby-e2e/tool-input-project",
    tool_input: { file_path: `/tmp/lobby-e2e/${pathMarker}.txt`, content: contentMarker },
  });
  await expect(widget(board).locator(".x-session").filter({ hasText: "tool-input-project" }).filter({ hasText: "Write" })).toBeVisible();
  const html = await (await frameOf(board)).evaluate(() => document.documentElement.outerHTML);
  expect(html).toContain("tool-input-project");
  expect(html).not.toContain(pathMarker);
  expect(html).not.toContain(contentMarker);
  expect(problems).toEqual([]);
});

test("a title of <img src=x onerror=alert(1)> shows as those characters and adds no element", async () => {
  writeBoard("medium");
  const board = await launch();
  const dialogs: string[] = [];
  board.on("dialog", (d) => {
    dialogs.push(d.message());
    void d.dismiss();
  });
  await firstDrawn(board);
  const title = "<img src=x onerror=alert(1)>";
  await postHook({ ...fixture("Stop"), session_title: title });
  await expect(widget(board).locator(".x-session .title")).toHaveText(title);
  const frame = await frameOf(board);
  expect(await frame.evaluate(() => document.querySelectorAll("img").length)).toBe(0);
  expect(dialogs).toEqual([]);
  expect(problems).toEqual([]);
});

test("Copy resume command puts claude --resume <sessionId> on the clipboard", async () => {
  writeBoard("medium");
  const board = await launch();
  await firstDrawn(board);
  await setClipboard("lobby-e2e-known-value");
  const id = "glance-copy-Session_01";
  await postHook({ ...fixture("PermissionRequest"), session_id: id });
  const row = widget(board).locator(".x-session").filter({ hasText: "Waiting" });
  await expect(row).toBeVisible();
  await painted(board, "glance");
  await row.getByRole("button", { name: "Copy resume command" }).click();
  await expect.poll(getClipboard).toBe(`claude --resume ${id}`);
  expect(problems).toEqual([]);
});

test("with no harness connected the widget says so, and its button opens settings", async () => {
  writeBoard("medium");
  const board = await launch();
  await firstDrawn(board);
  await expect(widget(board).locator(".x-session")).toHaveCount(0);
  await painted(board, "glance");
  await widget(board).getByRole("button", { name: "Open settings" }).click();
  await pageOf(SETTINGS);
  expect(problems).toEqual([]);
});

test("the full page lists every session with its status, harness, origin and folder, stale ones marked", async () => {
  const now = Date.now();
  const sessions = [
    { harness: "claude-code", sessionId: "glance-stale-01", origin: "outside", status: "running", cwd: "/tmp/lobby-e2e/project-a" },
    { harness: "claude-code", sessionId: "glance-idle-02", origin: "lobby", status: "idle", cwd: "/tmp/lobby-e2e/project-b", title: "Started from a task" },
    { harness: "codex", sessionId: "glance-codex-03", origin: "outside", status: "finished", cwd: "/tmp/lobby-e2e/project-c" },
  ];
  fs.writeFileSync(path.join(userData, "snapshot.json"), JSON.stringify(sessions.map((s, i) => ({
    key: `${s.harness}:${s.sessionId}`, ...s, lastEventAt: now - i * 1000,
  }))));
  const board = await launch();
  await expect.poll(() => board.evaluate(() => typeof (window as unknown as { lobbyBoard?: unknown }).lobbyBoard)).toBe("object");
  expect(await run(board, "open_microapp", { id: "glance" })).toMatchObject({ ok: true });
  const page = await pageOf(PAGE);

  const expected = [
    { cwd: "/tmp/lobby-e2e/project-a", pill: "stale", label: "Stale", harness: "Claude Code", origin: "Outside Lobby", title: "project-a" },
    { cwd: "/tmp/lobby-e2e/project-b", pill: "idle", label: "Idle", harness: "Claude Code", origin: "Started in Lobby", title: "Started from a task" },
    { cwd: "/tmp/lobby-e2e/project-c", pill: "finished", label: "Finished", harness: "Codex", origin: "Outside Lobby", title: "project-c" },
  ];
  await expect(page.locator(".x-session")).toHaveCount(expected.length, FIRST_FEED);
  for (const e of expected) {
    const row = page.locator(".x-session").filter({ has: page.locator(".mono", { hasText: e.cwd }) });
    await expect(row).toHaveCount(1);
    await expect(row.locator(".title")).toHaveText(e.title);
    await expect(row.locator(`.c-pill.${e.pill}`)).toHaveText(e.label);
    await expect(row.locator(".c-tag")).toHaveText(e.harness);
    await expect(row.locator(".origin")).toHaveText(e.origin);
    await expect(row.locator(".mono")).toHaveText(e.cwd);
  }
  // Newest first.
  await expect(page.locator(".x-session .mono")).toHaveText(expected.map((e) => e.cwd));
  expect(problems).toEqual([]);
});

test("with the sessions permission switched off the widget says access is switched off and shows no session", async () => {
  writeBoard("medium");
  fs.writeFileSync(path.join(userData, "grants.json"), JSON.stringify({ glance: { sessions: false } }));
  const board = await launch();
  await firstDrawn(board, SWITCHED_OFF);
  const title = "A session the glance may not see";
  await postHook({ ...fixture("Stop"), session_title: title });
  await expect(widget(board).getByText(SWITCHED_OFF)).toBeVisible();
  await expect(widget(board).locator(".x-session")).toHaveCount(0);
  await expect(widget(board).getByText(title)).toHaveCount(0);
  expect(problems).toEqual([]);
});

test("the glance's files are loaded with no build step: the folder holds no generated file", async () => {
  expect(fs.readdirSync(glanceDir).sort()).toEqual(["glance.css", "lobby.json", "page.html", "page.js", "rows.js", "widget.html", "widget.js"]);
  writeBoard("medium");
  const board = await launch();
  await expect(board.locator('iframe[data-microapp="glance"]')).toHaveAttribute("src", `${SITE}/widget.html`);
  await firstDrawn(board);
  const frame = await frameOf(board);
  // The scripts that ran (the widget drew, so its module and the one it imports did) are the folder's own files, byte
  // for byte: the one module the page names, and the rows it imports.
  expect(await frame.evaluate(() => [...document.querySelectorAll("script")].map((s) => `${s.type} ${s.src}`)))
    .toEqual([`module ${SITE}/widget.js`]);
  for (const file of ["widget.js", "rows.js"]) {
    expect(await frame.evaluate((f) => fetch(f).then((r) => r.text()), file)).toBe(fs.readFileSync(path.join(glanceDir, file), "utf8"));
  }
  expect(problems).toEqual([]);
});
