// A microapp's own page in settings (stage 3 Task 65), driven the way a person drives it: real pointer and key events
// sent to the settings view. Every launch gets temp folders of its own: the profile, a copy of the fixture microapps,
// a Claude Code settings path that does not exist, and a folder first on PATH whose `claude` runs the fake, so the
// real program is never found. A test that needs another manifest edits its own copy, or seeds an import in its
// profile. Nothing here reads or writes a real file.
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Frame, type Page } from "@playwright/test";
import { launchLobby } from "./launch-lobby";
import { SHOWN } from "./settings-shown";
import { painted } from "./widget-frame";

const fixtures = path.join(__dirname, "../fixtures/microapps");
const FAKE_CLAUDE = path.join(__dirname, "../fakes/fake-claude.mjs");
const SETTINGS_URL = "lobby-app://settings/";
const LOADED = { timeout: 15_000 }; // the first state() can spend up to 5 s looking up the claude program
const SETTLE_MS = 400;
const MARKUP = "<img src=x onerror=alert(1)>";
const PROMPT = "Made-up prompt for the microapp's page.";

let temps: string[] = [];
let userData: string;
let microapps: string;
let claudeSettings: string;
let bin: string;
let argsOut: string;
let env: Record<string, string> = {};
let app: ElectronApplication | undefined;
let dialogs: string[] = [];
// The folder the system's folder dialog gives, once a test replaces the dialog.
let chosen: string | undefined;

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
  argsOut = path.join(temp("lobby-e2e-args-"), "args.ndjson");
  env = {};
  dialogs = [];
  chosen = undefined;
  board([]);
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  // Removed only after the app has exited: Chromium writes the profile during its own shutdown.
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps = [];
});

function board(widgets: { id: string; size: string; column?: number; row?: number }[]): void {
  fs.writeFileSync(path.join(userData, "board.json"), JSON.stringify({ widgets }));
}

const readJson = (name: string) => JSON.parse(fs.readFileSync(path.join(userData, name), "utf8"));

// Edits the temp copy of a fixture's lobby.json.
function editManifest(id: string, change: Record<string, unknown>): void {
  const file = path.join(microapps, id, "lobby.json");
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), ...change }));
}

// An imported microapp in the profile: a copy of widget-only under a new id, recorded in installed.json with the
// digest of its lobby.json, as an import leaves it.
function seedImport(id: string, source: Record<string, unknown> = { kind: "folder", path: "a folder" }, from?: string): string {
  const dir = path.join(userData, "microapps", id);
  fs.cpSync(from ?? path.join(fixtures, "widget-only"), dir, { recursive: true });
  const file = path.join(dir, "lobby.json");
  if (from === undefined) fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), id, name: "Seeded app" }));
  const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  const digest = createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  fs.writeFileSync(path.join(userData, "installed.json"), JSON.stringify([
    { id, version: manifest.version, source, approvedAt: 1, manifestDigest: digest },
  ]));
  return dir;
}

// An imported microapp with its widget on the board at column 3, row 1, after widget-only's, and two permissions,
// agent-read on and sessions off, whose lobby.json was then edited on disk: it asks for a new domain and says something
// new. Its manifest as approved is given back.
function seedChanged(id: string): { dir: string; manifest: Record<string, unknown> } {
  const from = path.join(temp("lobby-e2e-source-"), id);
  fs.cpSync(path.join(fixtures, "widget-only"), from, { recursive: true });
  const file = path.join(from, "lobby.json");
  const manifest = { ...JSON.parse(fs.readFileSync(file, "utf8")), id, name: "Seeded app", permissions: ["agent-read", "sessions"] };
  fs.writeFileSync(file, JSON.stringify(manifest));
  const dir = seedImport(id, { kind: "folder", path: from }, from);
  fs.writeFileSync(path.join(userData, "grants.json"), JSON.stringify({ [id]: { "agent-read": true, sessions: false } }));
  board([{ id: "widget-only", size: "small", column: 0, row: 0 }, { id, size: "small", column: 3, row: 1 }]);
  fs.writeFileSync(path.join(dir, "lobby.json"), JSON.stringify({ ...manifest, description: "Changed on disk.", network: ["api.example.com"] }));
  return { dir, manifest };
}

async function launch(scenario = "allow-flow"): Promise<Page> {
  app = await launchLobby({
    args: ["."],
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      FAKE_SCENARIO: scenario,
      FAKE_ARGS_OUT: argsOut,
      LOBBY_USER_DATA: userData,
      LOBBY_MICROAPPS_DIR: microapps,
      LOBBY_CLAUDE_SETTINGS: claudeSettings,
      ...env,
    } as Record<string, string>,
  });
  if (chosen !== undefined) {
    // The system's folder dialog gives the chosen folder, as if the person had picked it.
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [folder] })) as unknown as typeof dialog.showOpenDialog;
    }, chosen);
  }
  const page = await app.firstWindow();
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });
  return page;
}

async function restart(): Promise<Page> {
  await app?.close();
  app = undefined;
  return launch();
}

const widget = (page: Page, id: string) => page.frameLocator(`iframe[data-microapp="${id}"]`);

// A board command run from the board page, as its own script runs one.
type BoardRun = (name: string, input?: unknown) => Promise<{ ok: boolean; value?: unknown }>;
const runOnBoard = (page: Page, name: string, input?: unknown) =>
  page.evaluate(([n, i]) => (window as unknown as { lobbyBoard: { run: BoardRun } }).lobbyBoard.run(n as string, i), [name, input] as const);
// The board's widgets as read_board gives them; none while the page reloads, so a poll reads again.
const readBoard = (page: Page) =>
  runOnBoard(page, "read_board").then((r) => (r.value as { widgets: unknown[] }).widgets, () => [] as unknown[]);

async function firstFeed(page: Page, granted = true): Promise<void> {
  await expect(widget(page, "sessions-probe").getByText(`granted: ${granted};`)).toBeVisible(LOADED);
}

async function frameOf(page: Page, id: string): Promise<Frame> {
  await expect(widget(page, id).locator("body[data-done=yes]")).toBeAttached(LOADED);
  const handle = await page.locator(`iframe[data-microapp="${id}"]`).elementHandle();
  const frame = await handle?.contentFrame();
  if (!frame) throw new Error(`no frame for ${id}`);
  return frame;
}

type Started = { ok: true; taskId: string } | { ok: false; reason: string };
type Lobby = { lobby: { agent: { run(req: unknown, onEvent: (e: unknown) => void): Promise<Started> } }; agentEvents: unknown[] };

// Starts a task from inside the frame; the events it hears are kept on the frame's window.
const run = (frame: Frame, req: unknown) => frame.evaluate((r) => {
  const w = window as unknown as Lobby;
  w.agentEvents = [];
  return w.lobby.agent.run(r, (e) => w.agentEvents.push(e));
}, req);
const eventsIn = (frame: Frame) => frame.evaluate(() => (window as unknown as Lobby).agentEvents);

function launches(): { pid: number; args: string[] }[] {
  if (!fs.existsSync(argsOut)) return [];
  return fs.readFileSync(argsOut, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const settingsId = () => app!.evaluate(({ webContents }, url) =>
  webContents.getAllWebContents().find((w) => w.getURL().startsWith(url))?.id, SETTINGS_URL);

const inView = <T>(id: number, code: string): Promise<T> => app!.evaluate(({ webContents }, [wcId, js]) => {
  const contents = webContents.fromId(wcId as number);
  if (!contents) throw new Error("the settings view is gone");
  return contents.executeJavaScript(js as string);
}, [id, code] as const) as Promise<T>;

const text = (id: number, selector: string) =>
  inView<string>(id, `document.querySelector(${JSON.stringify(selector)})?.innerText ?? ""`);
const has = (id: number, selector: string) => inView<boolean>(id, `!!document.querySelector(${JSON.stringify(selector)})`);
const attr = (id: number, selector: string, name: string) =>
  inView<string | null>(id, `document.querySelector(${JSON.stringify(selector)})?.getAttribute(${JSON.stringify(name)}) ?? null`);
// The text of the settings row that holds an element.
const rowOf = (id: number, selector: string) =>
  inView<string>(id, `document.querySelector(${JSON.stringify(selector)})?.closest(".x-set")?.innerText ?? ""`);

type Entry = { id: string; version: string; permissions: { key: string; text: string; on: boolean }[]; cap: number | null; alwaysRun: unknown[] };
const entryOf = (id: number, microapp: string) =>
  inView<Entry[]>(id, "window.lobbySettings.microapps()").then((all) => all.find((m) => m.id === microapp));

// The detail line of the review's "From" row.
const fromRow = (id: number) => inView<string>(id, `[...document.querySelectorAll('.s-content .x-set')]
  .find((r) => r.querySelector('.l')?.textContent === "From")?.querySelector('.d')?.textContent ?? ""`);
const groups = `[...document.querySelectorAll('.s-group > .c-sh')].map((h) => h.textContent)`;

// The view is ready once it is on screen with its first section drawn: a click before then is lost.
async function ready(): Promise<number> {
  let id: number | undefined;
  await expect.poll(async () => {
    id = await settingsId();
    if (id === undefined) return false;
    return inView<boolean>(id, SHOWN).catch(() => false);
  }, LOADED).toBe(true);
  return id!;
}

// The gear on the board, clicked with the pointer.
async function openFromGear(page: Page): Promise<number> {
  await page.locator("button.settings").click();
  return ready();
}

// A real click: the pointer moves to the middle of the element, presses and lets go.
async function click(id: number, selector: string): Promise<void> {
  const at = await inView<{ x: number; y: number } | null>(id, `(() => {
    const e = document.querySelector(${JSON.stringify(selector)});
    if (!e) return null;
    e.scrollIntoView({ block: "center" });
    const b = e.getBoundingClientRect();
    return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) };
  })()`);
  if (at === null) throw new Error(`nothing on the page matches ${selector}`);
  await app!.evaluate(({ webContents }, [wcId, x, y]) => {
    const contents = webContents.fromId(wcId as number)!;
    contents.sendInputEvent({ type: "mouseMove", x: x as number, y: y as number });
    contents.sendInputEvent({ type: "mouseDown", x: x as number, y: y as number, button: "left", clickCount: 1 });
    contents.sendInputEvent({ type: "mouseUp", x: x as number, y: y as number, button: "left", clickCount: 1 });
  }, [id, at.x, at.y] as const);
}

// A key press, as the keyboard sends it, straight to the view: focusing the view would make Lobby the active app.
async function press(id: number, key: string): Promise<void> {
  await app!.evaluate(({ webContents }, [wcId, keyCode]) => {
    const contents = webContents.fromId(wcId as number)!;
    contents.sendInputEvent({ type: "keyDown", keyCode: keyCode as string });
    // Enter and printable keys also send the character they type, which is what activates a button or fills a field.
    const ch = keyCode === "Return" ? "\r" : (keyCode as string);
    if (ch.length === 1) contents.sendInputEvent({ type: "char", keyCode: ch });
    contents.sendInputEvent({ type: "keyUp", keyCode: keyCode as string });
  }, [id, key] as const);
}

// Settings from the gear, then Microapps, then the microapp's row.
async function openPage(page: Page, microapp: string): Promise<number> {
  const id = await openFromGear(page);
  await click(id, '[data-key="side:microapps"]');
  await expect.poll(() => has(id, `[data-key="open:${microapp}"]`), LOADED).toBe(true);
  await click(id, `[data-key="open:${microapp}"]`);
  await expect.poll(() => has(id, '[data-key="crumb:microapps"]')).toBe(true);
  return id;
}

const staging = () => {
  const dir = path.join(userData, "staging");
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
};

test("the microapp's page lists every declared permission with its switch", async () => {
  const id = await openPage(await launch(), "full-manifest");
  const entry = (await entryOf(id, "full-manifest"))!;
  expect(entry.permissions.length).toBeGreaterThan(0);
  expect(await inView(id, `document.querySelectorAll('[data-key^="switch:full-manifest:"]').length`)).toBe(entry.permissions.length);
  for (const p of entry.permissions) {
    expect(await attr(id, `[data-key="switch:full-manifest:${p.key}"]`, "aria-checked"), p.key).toBe(String(p.on));
  }
  // With no folder chosen yet, its row says why it wants one, and its switch can be pressed: that chooses one.
  const folder = '[data-key="switch:full-manifest:folder:0"]';
  expect(await inView(id, `document.querySelector('${folder}').disabled`)).toBe(false);
  expect(await rowOf(id, folder)).toContain(entry.permissions.find((p) => p.key === "folder:0")!.text);
  expect(await has(id, '[data-key="cap:full-manifest"]')).toBe(true);
});

// What a microapp uses (ADR 0039): its own settings page reads it after the version, every 5 seconds while it shows.
test("a running microapp's page shows its memory and processor use after the version, and stops reading once left", async () => {
  test.setTimeout(60_000);
  board([{ id: "both", size: "medium" }]);
  const page = await launch();
  const id = await openPage(page, "both");
  await expect.poll(() => text(id, ".s-lead"), { timeout: 15_000 }).toMatch(/ · \d+\.\d MB · \d+\.\d% CPU$/);

  // Counted in the main process, by wrapping the call usage() makes.
  await app!.evaluate(({ app: electronApp }) => {
    const read = electronApp.getAppMetrics.bind(electronApp);
    const counter = globalThis as unknown as { metricsCalls: number };
    counter.metricsCalls = 0;
    electronApp.getAppMetrics = () => {
      counter.metricsCalls += 1;
      return read();
    };
  });
  const calls = () => app!.evaluate(() => (globalThis as unknown as { metricsCalls: number }).metricsCalls);
  await expect.poll(calls, { timeout: 7_000 }).toBeGreaterThanOrEqual(1);
  await click(id, '[data-key="crumb:microapps"]');
  await expect.poll(() => has(id, '[data-key="open:both"]'), LOADED).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 500));
  const left = await calls();
  await new Promise((resolve) => setTimeout(resolve, 6_000));
  expect(await calls()).toBe(left);

  // One not running shows its version alone.
  await click(id, '[data-key="open:page-only"]');
  await expect.poll(() => has(id, '[data-key="crumb:microapps"]')).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  expect(await text(id, ".s-lead")).not.toContain("MB");
});

test("switching agent-act off on the page cancels the running task of agent-probe", async () => {
  test.setTimeout(60_000);
  editManifest("agent-probe", { permissions: ["agent-read", "agent-act"] });
  fs.writeFileSync(path.join(userData, "grants.json"), JSON.stringify({ "agent-probe": { "agent-read": true, "agent-act": true } }));
  board([{ id: "agent-probe", size: "small" }]);
  const page = await launch("hangs");
  const probe = await frameOf(page, "agent-probe");
  const started = await run(probe, { prompt: PROMPT, mode: "acting" });
  if (!started.ok) throw new Error(started.reason);
  await expect.poll(() => eventsIn(probe), LOADED).toContainEqual({ type: "text", text: "<scrubbed>", message: 0 });
  const [{ pid }] = launches();
  expect(isAlive(pid)).toBe(true);

  const id = await openPage(page, "agent-probe");
  const toggle = '[data-key="switch:agent-probe:agent-act"]';
  expect(await attr(id, toggle, "aria-checked")).toBe("true");
  await click(id, toggle);
  await expect.poll(() => eventsIn(probe), LOADED).toContainEqual({ type: "done", outcome: "cancelled" });
  await expect.poll(() => isAlive(pid), LOADED).toBe(false);
  await expect.poll(() => attr(id, toggle, "aria-checked")).toBe("false");
  expect(readJson("grants.json")["agent-probe"]["agent-act"]).toBe(false);
});

test("switching sessions off sends its widget a feed that is not granted at once", async () => {
  test.setTimeout(60_000);
  board([{ id: "sessions-probe", size: "medium" }]);
  const page = await launch();
  await firstFeed(page);
  let id = await openPage(page, "sessions-probe");
  const toggle = '[data-key="switch:sessions-probe:sessions"]';
  expect(await attr(id, toggle, "aria-checked")).toBe("true");

  await click(id, toggle);
  await firstFeed(page, false);
  await expect.poll(() => attr(id, toggle, "aria-checked")).toBe("false");

  // Still off after a restart.
  const again = await restart();
  await firstFeed(again, false);
  id = await openPage(again, "sessions-probe");
  expect(await attr(id, toggle, "aria-checked")).toBe("false");
});

test("choosing a folder shows its path, and its switch takes it out of the next task", async () => {
  test.setTimeout(60_000);
  editManifest("agent-probe", { folders: [{ purpose: "the notes to read", write: false }] });
  fs.writeFileSync(path.join(userData, "grants.json"), JSON.stringify({ "agent-probe": { "agent-read": true } }));
  board([{ id: "agent-probe", size: "small" }]);
  chosen = temp("lobby-e2e-notes-");
  const real = fs.realpathSync(chosen);
  const page = await launch("allow-flow");
  const probe = await frameOf(page, "agent-probe");
  const id = await openPage(page, "agent-probe");
  const toggle = '[data-key="switch:agent-probe:folder:0"]';
  expect(await rowOf(id, toggle)).toContain("You pick which one, for the notes to read.");

  await click(id, '[data-key="choose:agent-probe:0"]');
  await expect.poll(() => rowOf(id, toggle), LOADED).toContain(real);
  expect(await attr(id, toggle, "aria-checked")).toBe("true");

  // A read-only task gets the folder.
  expect(await run(probe, { prompt: PROMPT })).toMatchObject({ ok: true });
  await expect.poll(() => eventsIn(probe), LOADED).toContainEqual({ type: "done", outcome: "completed" });
  const first = launches()[0]!.args;
  expect(first[first.indexOf("--add-dir") + 1]).toBe(real);

  // Switched off, the next task does not.
  await click(id, toggle);
  await expect.poll(() => attr(id, toggle, "aria-checked")).toBe("false");
  expect(await run(probe, { prompt: PROMPT })).toMatchObject({ ok: true });
  await expect.poll(() => eventsIn(probe), LOADED).toContainEqual({ type: "done", outcome: "completed" });
  expect(launches()).toHaveLength(2);
  expect(launches()[1]!.args).not.toContain("--add-dir");
});

test("a folder's switch opens the folder dialog when none is chosen; the page then keeps files there until it is off", async () => {
  test.setTimeout(60_000);
  editManifest("agent-probe", { folders: [{ purpose: "your notes", write: true }] });
  board([{ id: "agent-probe", size: "small" }]);
  const page = await launch();
  const probe = await frameOf(page, "agent-probe");
  const id = await openPage(page, "agent-probe");
  const toggle = '[data-key="switch:agent-probe:folder:0"]';
  const folders = <T>(call: string): Promise<T | string> => probe.evaluate((c) =>
    (new Function("folders", `return folders.${c}`) as (f: unknown) => Promise<T>)((window as unknown as { lobby: { folders: unknown } }).lobby.folders)
      .catch((e: Error) => e.message), call);
  const NOT_READY = "That folder is not picked, or it is switched off.";
  expect(await folders(`write(0, "Work/Plan.md", "# Plan")`)).toBe(NOT_READY);

  // The system's folder dialog, answered as the person would: cancelled, then with a folder.
  const answer = (folder?: string) => app!.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = (async () => { (globalThis as { asked?: number }).asked = ((globalThis as { asked?: number }).asked ?? 0) + 1;
      return f === undefined ? { canceled: true, filePaths: [] } : { canceled: false, filePaths: [f] }; }) as typeof dialog.showOpenDialog;
  }, folder);
  const asked = () => app!.evaluate(() => (globalThis as { asked?: number }).asked ?? 0);
  await answer();
  await click(id, toggle);
  await expect.poll(asked).toBe(1);
  await expect.poll(() => attr(id, toggle, "aria-checked")).toBe("false");
  expect(await folders("list()")).toEqual([{ index: 0, purpose: "your notes", write: true, ready: false, name: null }]);

  const notes = temp("lobby-e2e-notes-");
  await answer(notes);
  await click(id, toggle);
  await expect.poll(() => attr(id, toggle, "aria-checked"), LOADED).toBe("true");
  await folders(`write(0, "Work/Plan.md", "# Plan")`);
  expect(fs.readFileSync(path.join(notes, "Work", "Plan.md"), "utf8")).toBe("# Plan");
  expect(await folders(`read(0, "Work/Plan.md")`)).toBe("# Plan");
  expect(await folders(`entries(0, "Work")`)).toMatchObject([{ name: "Plan.md", kind: "file", size: 6 }]);
  expect(await folders(`read(0, "../x")`)).toContain("The path is not valid");

  await click(id, toggle);
  await expect.poll(() => attr(id, toggle, "aria-checked")).toBe("false");
  expect(await folders(`read(0, "Work/Plan.md")`)).toBe(NOT_READY);
});

test("a cap set to 5 is kept after a restart, and No cap removes it", async () => {
  test.setTimeout(60_000);
  let id = await openPage(await launch(), "agent-probe");
  const cap = '[data-key="cap:agent-probe"]';
  await click(id, cap);
  await press(id, "5");
  await press(id, "Return");
  await expect.poll(async () => (await entryOf(id, "agent-probe"))?.cap).toBe(5);

  id = await openPage(await restart(), "agent-probe");
  expect(await inView(id, `document.querySelector('${cap}').value`)).toBe("5");
  expect((await entryOf(id, "agent-probe"))?.cap).toBe(5);

  // Emptied, the field means No cap.
  await click(id, cap);
  await inView(id, `document.querySelector('${cap}').select(); true`);
  await press(id, "Backspace");
  await press(id, "Return");
  await expect.poll(async () => (await entryOf(id, "agent-probe"))?.cap).toBeNull();
  await expect.poll(() => inView(id, `document.querySelector('${cap}').value`)).toBe("");
  expect(await attr(id, cap, "placeholder")).toBe("No limit");
});

test("Forget takes a command off the always-run list", async () => {
  test.setTimeout(60_000);
  env = { LOBBY_TEST_COMMAND_ANSWER: "always" };
  fs.writeFileSync(path.join(userData, "grants.json"), JSON.stringify({ "command-probe": { commands: true } }));
  board([{ id: "command-probe", size: "small" }]);
  const page = await launch();
  const probe = widget(page, "command-probe");
  await expect(probe.locator("body[data-done=yes]")).toBeAttached(LOADED);
  await painted(page, "command-probe");
  await probe.getByRole("button", { name: "Run" }).click();
  await expect(probe.getByText("stdout: hello from the command probe")).toBeVisible(LOADED);

  const id = await openPage(page, "command-probe");
  // The key holds the argv joined by NUL, so it is matched by its start.
  const forget = '[data-key^="forget:command-probe:"]';
  const group = `[...document.querySelectorAll('.s-group > .c-sh')].some((h) => h.textContent === "Programs it runs without asking")`;
  expect(await inView(id, group)).toBe(true);
  expect(await inView(id, `document.querySelector('${forget}').closest('.x-set').querySelector('.l').innerText`))
    .toBe("/bin/echo 'hello from the command probe'");

  await click(id, forget);
  await expect.poll(() => has(id, forget)).toBe(false);
  expect(await inView(id, group)).toBe(false);
  expect((await entryOf(id, "command-probe"))?.alwaysRun).toEqual([]);
  expect(readJson("always-run.json")["command-probe"] ?? []).toEqual([]);
});

test("Remove takes it off the board and out of the list", async () => {
  test.setTimeout(60_000);
  const microapp = "seeded-remove";
  const dir = seedImport(microapp);
  board([{ id: microapp, size: "small" }]);
  const page = await launch();
  await expect(page.locator(`iframe[data-microapp="${microapp}"]`)).toBeAttached(LOADED);

  const id = await openPage(page, microapp);
  // Remove asks once, in the settings view's confirm dialog.
  await click(id, `[data-key="remove:${microapp}"]`);
  await expect.poll(() => text(id, "dialog.s-confirm[open] h3")).toBe("Remove Seeded app?");
  await new Promise((r) => setTimeout(r, SETTLE_MS + 100));
  await click(id, '[data-key="confirm:yes"]');

  await expect(page.locator(`iframe[data-microapp="${microapp}"]`)).toHaveCount(0, LOADED);
  await expect.poll(() => text(id, ".s-content h1"), LOADED).toBe("Microapps");
  expect(await has(id, `[data-key="open:${microapp}"]`)).toBe(false);
  expect(fs.existsSync(dir)).toBe(false);
  expect(readJson("installed.json").some((r: { id: string }) => r.id === microapp)).toBe(false);
});

test("a shipped microapp has no Remove", async () => {
  const id = await openPage(await launch(), "sessions-probe");
  expect(await has(id, '[data-key="switch:sessions-probe:sessions"]')).toBe(true);
  // Its Remove is there to be seen, but disabled, with the reason under it; nothing offers an update.
  const remove = '[data-key="remove:sessions-probe"]';
  expect(await inView(id, `document.querySelector('${remove}')?.disabled`)).toBe(true);
  expect(await text(id, ".s-remove-note")).toBe("This app comes with Lobby and cannot be removed.");
  await click(id, remove);
  await new Promise((r) => setTimeout(r, SETTLE_MS));
  expect(await has(id, "dialog.s-confirm[open]")).toBe(false);
  expect(await has(id, '[data-key^="update:"]')).toBe(false);
});

test("a microapp changed on disk shows Review again and nothing else", async () => {
  test.setTimeout(60_000);
  const microapp = "seeded-changed";
  // Changed after its digest was recorded.
  const { dir, manifest } = seedChanged(microapp);
  const file = path.join(dir, "lobby.json");
  const page = await launch();
  const id = await openFromGear(page);
  await click(id, '[data-key="side:microapps"]');
  await expect.poll(() => text(id, `[data-key="open:${microapp}"]`), LOADED)
    .toContain("Changed on disk. Review it before it runs again.");
  await click(id, `[data-key="open:${microapp}"]`);
  await expect.poll(() => has(id, ".c-callout.warning")).toBe(true);

  const buttons = `[...document.querySelectorAll('.s-content button')].filter((b) => !b.closest('.c-crumbs'))`;
  expect(await inView(id, `${buttons}.map((b) => b.dataset.key)`)).toEqual([`review-again:${microapp}`]);
  expect(await text(id, `[data-key="review-again:${microapp}"]`)).toBe("Review again…");
  for (const none of [".c-switch", "input", '[data-key^="update:"]', '[data-key^="remove:"]']) {
    expect(await has(id, `.s-content ${none}`), none).toBe(false);
  }

  const installed = fs.readFileSync(path.join(userData, "installed.json"));
  const grants = fs.readFileSync(path.join(userData, "grants.json"));
  const copy = fs.readFileSync(file);
  await click(id, `[data-key="review-again:${microapp}"]`);
  // The update review of Lobby's own copy, from the recorded version.
  await expect.poll(() => text(id, ".s-lead"), LOADED).toBe(`${manifest.version} · Update from ${manifest.version}`);
  expect(await inView(id, groups)).toContain(`Changed since ${manifest.version}`);
  expect(await fromRow(id)).toBe("Lobby's copy, as it is on disk now");
  const added = `[data-key="ask:${microapp}:domain:api.example.com"]`;
  expect(await inView(id, `document.querySelector('${added}').closest('.x-set').querySelector('.c-tag.accent')?.textContent`)).toBe("New");
  expect(await attr(id, `[data-key="ask:${microapp}:sessions"]`, "aria-checked")).toBe("false");
  expect(await attr(id, `[data-key="ask:${microapp}:agent-read"]`, "aria-checked")).toBe("true");

  // Cancel goes back to the page, which still offers Review again, and nothing changed.
  await click(id, `[data-key="cancel-update:${microapp}"]`);
  await expect.poll(() => has(id, `[data-key="review-again:${microapp}"]`)).toBe(true);
  await expect.poll(staging).toEqual([]);
  expect(fs.readFileSync(file).equals(copy)).toBe(true);
  expect(fs.readFileSync(path.join(userData, "installed.json")).equals(installed)).toBe(true);
  expect(fs.readFileSync(path.join(userData, "grants.json")).equals(grants)).toBe(true);
  await expect(page.locator(`iframe[data-microapp="${microapp}"]`)).toHaveCount(0);
  // Its saved place is kept for when it is approved again.
  expect(readJson("board.json").widgets).toContainEqual({ id: microapp, size: "small", column: 3, row: 1 });
});

test("Review again on a microapp changed on disk, then Update, lets it run again", async () => {
  test.setTimeout(60_000);
  const microapp = "seeded-again";
  const { dir } = seedChanged(microapp);
  const page = await launch();
  const id = await openPage(page, microapp);
  // Blocked, so its widget is not on the board.
  await expect(page.locator(`iframe[data-microapp="${microapp}"]`)).toHaveCount(0);
  // A board command while it is blocked keeps its saved place.
  expect(await runOnBoard(page, "add_widget", { id: "both" })).toMatchObject({ ok: true });
  expect(readJson("board.json").widgets).toContainEqual({ id: microapp, size: "small", column: 3, row: 1 });

  await click(id, `[data-key="review-again:${microapp}"]`);
  await expect.poll(() => has(id, `[data-key="confirm-update:${microapp}"]`), LOADED).toBe(true);
  await new Promise((r) => setTimeout(r, SETTLE_MS + 100));
  await click(id, `[data-key="confirm-update:${microapp}"]`);

  // Its page has its switches again, and no Review again.
  await expect.poll(() => has(id, `[data-key="switch:${microapp}:agent-read"]`), LOADED).toBe(true);
  expect(await has(id, '[data-key^="review-again:"]')).toBe(false);
  const record = readJson("installed.json").find((r: { id: string }) => r.id === microapp);
  expect(record.manifestDigest).toBe(createHash("sha256").update(fs.readFileSync(path.join(dir, "lobby.json"))).digest("hex"));
  expect(readJson("grants.json")[microapp].sessions).toBe(false);
  expect(dialogs).toEqual([]);

  // Its widget is back on the board at once, at the cell and size it had, with widget-only still where it was.
  await expect(page.locator(`iframe[data-microapp="${microapp}"]`)).toBeAttached(LOADED);
  await expect.poll(() => readBoard(page), LOADED).toContainEqual({ id: microapp, size: "small", column: 3, row: 1 });
  expect(await readBoard(page)).toContainEqual({ id: "widget-only", size: "small", column: 0, row: 0 });

  // After a restart it is listed as any other, and its widget is at the same cell.
  const again = await restart();
  await expect(again.locator(`iframe[data-microapp="${microapp}"]`)).toBeAttached(LOADED);
  await expect.poll(() => readBoard(again), LOADED).toContainEqual({ id: microapp, size: "small", column: 3, row: 1 });
  const after = await openFromGear(again);
  await click(after, '[data-key="side:microapps"]');
  await expect.poll(() => has(after, `[data-key="open:${microapp}"]`), LOADED).toBe(true);
  expect(await text(after, `[data-key="open:${microapp}"]`)).not.toContain("Changed on disk");
});

test("Check for update shows the update review, and nothing changes before Update", async () => {
  test.setTimeout(60_000);
  const microapp = "seeded-update";
  // The folder it was added from, outside Lobby's own.
  const source = path.join(temp("lobby-e2e-source-"), microapp);
  fs.cpSync(path.join(fixtures, "widget-only"), source, { recursive: true });
  const file = path.join(source, "lobby.json");
  const manifest = { ...JSON.parse(fs.readFileSync(file, "utf8")), id: microapp, name: "Seeded app", version: "1.0.0", permissions: [] };
  fs.writeFileSync(file, JSON.stringify(manifest));
  seedImport(microapp, { kind: "folder", path: source }, source);
  // Then the folder gets a new version, which asks for more.
  fs.writeFileSync(file, JSON.stringify({ ...manifest, version: "1.1.0", permissions: ["agent-read"], description: MARKUP }));

  const id = await openPage(await launch(), microapp);
  const updates = `[data-key="update:${microapp}"]`;
  expect(await rowOf(id, updates)).toContain("Version 1.0.0");
  expect(await text(id, updates)).toBe("Check for update");

  await click(id, updates);
  await expect.poll(() => text(id, ".s-lead"), LOADED).toBe("1.1.0 · Update from 1.0.0");
  expect(await inView(id, `[...document.querySelectorAll('.s-group > .c-sh')].map((h) => h.textContent)`)).toContain("Changed since 1.0.0");
  const ask = `[data-key="ask:${microapp}:agent-read"]`;
  expect(await attr(id, ask, "aria-checked")).toBe("true");
  expect(await inView(id, `document.querySelector('${ask}').closest('.x-set').querySelector('.c-tag.accent')?.textContent`)).toBe("New");
  // Like the add dialog's review, the update review shows no description, so the markup in it is never on the page.
  expect(await inView(id, `document.querySelector('.s-content').textContent.includes(${JSON.stringify(MARKUP)})`)).toBe(false);
  expect(await inView(id, "document.querySelectorAll('img').length")).toBe(0);
  expect(await text(id, ".s-foot .d")).toBe("Nothing changes before you press Update.");
  expect(readJson("installed.json")[0].version).toBe("1.0.0");

  // Cancel goes back to the page, and the staged copy is gone.
  await click(id, `[data-key="cancel-update:${microapp}"]`);
  await expect.poll(() => rowOf(id, updates)).toContain("Version 1.0.0");
  await expect.poll(staging).toEqual([]);

  // Update, once the review has settled.
  await click(id, updates);
  await expect.poll(() => has(id, `[data-key="confirm-update:${microapp}"]`), LOADED).toBe(true);
  await new Promise((r) => setTimeout(r, SETTLE_MS + 100));
  await click(id, `[data-key="confirm-update:${microapp}"]`);
  await expect.poll(() => rowOf(id, updates), LOADED).toContain("Version 1.1.0");
  expect(readJson("installed.json")[0].version).toBe("1.1.0");
  expect(readJson("grants.json")[microapp]["agent-read"]).toBe(true);
  expect(dialogs).toEqual([]);
});
