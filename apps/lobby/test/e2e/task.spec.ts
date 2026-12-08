import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Frame, type Page } from "@playwright/test";
import { launchLobby } from "./launch-lobby";

// The task view (plan Task 13). Every launch gets temp folders of its own: the profile, a Claude Code settings path
// that does not exist, a work folder, and a folder first on PATH whose `claude` runs the fake Claude Code and whose
// `agent` runs the fake protocol agent, so neither real program is ever found. The shipped microapps are loaded, with
// the glance on the board. The system's folder dialog is replaced from here to give the work folder. Nothing here reads
// or writes a real file.
const shipped = path.join(__dirname, "../../../../microapps");
const FAKE_CLAUDE = path.join(__dirname, "../fakes/fake-claude.mjs");
const FAKE_AGENT = path.join(__dirname, "../fakes/fake-acp-agent.mjs");
const hooks = path.join(__dirname, "../fixtures/claude-code/hooks");
const TASKS_URL = "lobby-app://tasks/";
const GLANCE_PAGE = "lobby-app://m-glance/page.html";
const LOADED = { timeout: 15_000 };
const PROMPT = "Made-up prompt for the task view.";
const CURSOR_NOTE = "A Cursor task uses your own Cursor MCP servers, rules and command allowlist.";

let temps: string[] = [];
let userData: string;
let claudeSettings: string;
let bin: string;
let argsOut: string;
let work: string;
let app: ElectronApplication | undefined;

const temp = (prefix: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
};

test.beforeEach(() => {
  userData = temp("lobby-e2e-");
  fs.writeFileSync(path.join(userData, "board.json"), JSON.stringify({ widgets: [{ id: "glance", size: "medium" }] }));
  claudeSettings = path.join(temp("lobby-e2e-claude-"), "settings.json");
  bin = temp("lobby-e2e-bin-");
  // exec, so each fake is the process Lobby starts and ends.
  fs.writeFileSync(path.join(bin, "claude"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_CLAUDE}" "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "agent"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_AGENT}" "$@"\n`, { mode: 0o755 });
  argsOut = path.join(temp("lobby-e2e-args-"), "args.ndjson");
  // The real path: the main process compares the folder the dialog gave as it is.
  work = fs.realpathSync(temp("lobby-e2e-work-"));
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  // Removed only after the app has exited: Chromium writes the profile during its own shutdown.
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps = [];
});

async function launch(scenario = "allow-flow"): Promise<Page> {
  app = await launchLobby({
    args: ["."],
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      FAKE_SCENARIO: scenario,
      FAKE_ARGS_OUT: argsOut,
      LOBBY_USER_DATA: userData,
      LOBBY_MICROAPPS_DIR: shipped,
      LOBBY_CLAUDE_SETTINGS: claudeSettings,
    },
  });
  // The system's folder dialog gives the work folder, as if the person had chosen it.
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [folder] })) as unknown as typeof dialog.showOpenDialog;
  }, work);
  const board = await app.firstWindow();
  await expect(board.locator('iframe[data-microapp="glance"]')).toBeAttached(LOADED);
  return board;
}

// The Playwright page at an address, once it has loaded.
async function pageOf(url: string): Promise<Page> {
  let found: Page | undefined;
  await expect.poll(() => {
    found = app!.windows().find((p) => !p.isClosed() && p.url().startsWith(url));
    return found !== undefined;
  }, LOADED).toBe(true);
  await found!.waitForLoadState("load");
  return found!;
}

// The board's "Run a task" button, then the view it opens, with the work folder chosen.
async function openPanel(board: Page): Promise<Page> {
  await board.getByRole("button", { name: "Run a task" }).click();
  const view = await pageOf(TASKS_URL);
  await view.getByRole("button", { name: "Choose folder" }).click();
  await expect(view.locator(".t-path")).toHaveText(work);
  return view;
}

async function send(view: Page, text = PROMPT): Promise<void> {
  await view.getByRole("textbox", { name: "Prompt" }).fill(text);
  await view.getByRole("button", { name: "Send" }).click();
}

const output = (view: Page) => view.locator(".t-output");
const doneLines = (view: Page) => output(view).locator("div", { hasText: /^done: / });

function launches(): { pid: number; args: string[] }[] {
  if (!fs.existsSync(argsOut)) return [];
  return fs.readFileSync(argsOut, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

async function firstLaunch(): Promise<{ pid: number; args: string[] }> {
  await expect.poll(() => launches().length, LOADED).toBeGreaterThan(0);
  return launches()[0]!;
}

// The --session-id the first launch of `claude` was given: the session's id from then on.
async function sessionId(): Promise<string> {
  const { args } = await firstLaunch();
  return args[args.indexOf("--session-id") + 1]!;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function glanceFrame(board: Page): Promise<Frame> {
  const handle = await board.locator('iframe[data-microapp="glance"]').elementHandle();
  const frame = await handle?.contentFrame();
  if (!frame) throw new Error("no frame for the glance");
  return frame;
}

type Row = { key: string; origin: string; status: string };
// The glance's records, read from its widget frame as any microapp with the sessions permission reads them.
async function records(board: Page): Promise<Row[]> {
  const frame = await glanceFrame(board);
  const read = await frame.evaluate(() =>
    (window as unknown as { lobby: { sessions: { read(): Promise<{ records: Row[] }> } } }).lobby.sessions.read());
  return read.records.map((r) => ({ key: r.key, origin: r.origin, status: r.status }));
}
const rowsOf = async (board: Page, key: string) => (await records(board)).filter((r) => r.key === key);

async function ingestUrl(): Promise<string> {
  const conf = path.join(userData, "ingest-claude-code.conf");
  await expect.poll(() => (fs.existsSync(conf) ? fs.readFileSync(conf, "utf8") : ""), LOADED).toMatch(/^url = "http/);
  return /"(.*)"/.exec(fs.readFileSync(conf, "utf8"))![1]!;
}

test("opening a session and prompting it streams its text into the panel", async () => {
  const board = await launch();
  const view = await openPanel(board);
  await send(view);
  await expect(output(view).getByText("<scrubbed>").first()).toBeVisible(LOADED);
  await expect(doneLines(view)).toHaveText(["done: completed"]);
  // Read-only by default: the read-only flags, in the chosen folder.
  const { args } = await firstLaunch();
  expect(args).toContain("--allowedTools");
  expect(args).not.toContain("--permission-prompt-tool");
});

test("a follow-up prompt runs as a second turn of the same session and keeps one glance row", async () => {
  const board = await launch();
  const view = await openPanel(board);
  await send(view);
  await expect(doneLines(view)).toHaveText(["done: completed"], LOADED);
  const key = `claude-code:${await sessionId()}`;
  await expect.poll(() => rowsOf(board, key)).toHaveLength(1);

  await send(view, "Made-up follow-up prompt.");
  await expect(doneLines(view)).toHaveText(["done: completed", "done: completed"], LOADED);
  const [first, second] = launches();
  expect(launches()).toHaveLength(2);
  expect(first!.args).toContain("--session-id");
  expect(second!.args).toContain("--resume");
  expect(second!.args).not.toContain("--session-id");
  expect(await rowsOf(board, key)).toHaveLength(1);
  expect((await records(board)).filter((r) => r.origin === "lobby")).toHaveLength(1);
});

test("Close ends the session: its row is removed and the child process ends", async () => {
  const board = await launch("hangs");
  const view = await openPanel(board);
  await send(view);
  const { pid } = await firstLaunch();
  const key = `claude-code:${await sessionId()}`;
  await expect.poll(() => rowsOf(board, key)).toHaveLength(1);
  expect(isAlive(pid)).toBe(true);

  await view.getByRole("button", { name: "Close", exact: true }).click();
  await expect.poll(() => rowsOf(board, key)).toHaveLength(0);
  await expect.poll(() => isAlive(pid), { timeout: 10_000 }).toBe(false);
  // The harness, folder and mode can be changed again.
  await expect(view.getByRole("button", { name: "Choose folder" })).toBeEnabled();
});

test("a permission ask shows a prompt naming the tool and showing the file path or command, and Allow lets the task finish", async () => {
  const board = await launch();
  const view = await openPanel(board);
  await view.getByRole("radio", { name: "Acting" }).click();
  await send(view);
  const ask = view.locator(".t-ask");
  await expect(ask).toHaveCount(1, LOADED);
  await expect(ask.locator("h3")).toContainText("Write");
  await expect(ask.locator(".t-summary")).toHaveText("hello.txt");
  await expect(ask.locator(".t-who")).toHaveText("Started by You");
  await ask.getByRole("button", { name: "Allow" }).click();
  await expect(doneLines(view)).toHaveText(["done: completed"], LOADED);
  await expect(ask).toHaveCount(0);
  expect(fs.existsSync(path.join(work, "hello.txt"))).toBe(true);
  const { args } = await firstLaunch();
  expect(args).toContain("--permission-prompt-tool");
});

test("Deny ends it", async () => {
  const board = await launch();
  const view = await openPanel(board);
  await view.getByRole("radio", { name: "Acting" }).click();
  await send(view);
  const ask = view.locator(".t-ask");
  await expect(ask).toHaveCount(1, LOADED);
  await ask.getByRole("button", { name: "Deny" }).click();
  await expect(doneLines(view)).toHaveCount(1, LOADED);
  await expect(ask).toHaveCount(0);
  expect(fs.existsSync(path.join(work, "hello.txt"))).toBe(false);
  await expect(view.getByRole("textbox", { name: "Prompt" })).toBeEnabled();
});

test("the task shows in the glance as a Lobby task and as waiting while the prompt is open", async () => {
  const board = await launch();
  const view = await openPanel(board);
  await view.getByRole("radio", { name: "Acting" }).click();
  await send(view);
  await expect(view.locator(".t-ask")).toHaveCount(1, LOADED);
  const key = `claude-code:${await sessionId()}`;
  await expect.poll(() => rowsOf(board, key)).toEqual([{ key, origin: "lobby", status: "waiting" }]);

  const widget = board.frameLocator('iframe[data-microapp="glance"]');
  await expect(widget.locator(".x-session .c-pill.waiting")).toHaveText("Waiting");

  const opened = await board.evaluate(() => (window as unknown as { lobbyBoard: { run(n: string, i: unknown): Promise<{ ok: boolean }> } })
    .lobbyBoard.run("open_microapp", { id: "glance" }));
  expect(opened).toMatchObject({ ok: true });
  const page = await pageOf(GLANCE_PAGE);
  const row = page.locator(".x-session").filter({ has: page.locator(".mono", { hasText: work }) });
  await expect(row).toHaveCount(1, LOADED);
  await expect(row.locator(".origin")).toHaveText("Started in Lobby");
  await expect(row.locator(".c-pill.waiting")).toHaveText("Waiting");
});

test("a hook event posted for that session id does not change or duplicate its row", async () => {
  const board = await launch("hangs");
  const view = await openPanel(board);
  await send(view);
  const id = await sessionId();
  const key = `claude-code:${id}`;
  await expect.poll(() => rowsOf(board, key)).toHaveLength(1);
  const before = await records(board);

  for (const name of ["Stop", "PermissionRequest"]) {
    const fixture = JSON.parse(fs.readFileSync(path.join(hooks, `${name}.json`), "utf8"));
    const response = await fetch(await ingestUrl(), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...fixture, session_id: id }),
    });
    expect(response.status).toBe(200);
  }
  expect(await records(board)).toEqual(before);
  expect(await rowsOf(board, key)).toEqual([{ key, origin: "lobby", status: before.find((r) => r.key === key)!.status }]);
});

test("closing the app with a prompt open ends the child process", async () => {
  const board = await launch();
  const view = await openPanel(board);
  await view.getByRole("radio", { name: "Acting" }).click();
  await send(view);
  await expect(view.locator(".t-ask")).toHaveCount(1, LOADED);
  const { pid } = await firstLaunch();
  expect(isAlive(pid)).toBe(true);
  await app!.close();
  app = undefined;
  await expect.poll(() => isAlive(pid), { timeout: 10_000 }).toBe(false);
});

test("window.lobbyTasks is undefined in the board's frame and in a widget's frame", async () => {
  const board = await launch();
  const kind = (frame: Page | Frame, name: string) => frame.evaluate((n) => typeof (window as unknown as Record<string, unknown>)[n], name);
  await expect.poll(() => kind(board, "lobbyBoard")).toBe("object");
  expect(await kind(board, "lobbyTasks")).toBe("undefined");
  const widget = await glanceFrame(board);
  await expect.poll(() => kind(widget, "lobby")).toBe("object");
  expect(await kind(widget, "lobbyTasks")).toBe("undefined");

  const view = await openPanel(board);
  expect(await kind(view, "lobbyTasks")).toBe("object");
  expect(await kind(view, "lobbyBoard")).toBe("undefined");
  expect(await kind(view, "lobby")).toBe("undefined");
});

test("the task view shows a harness's output and a tool's summary as characters, not markup", async () => {
  const board = await launch();
  const view = await openPanel(board);
  await view.getByRole("radio", { name: "Acting" }).click();
  await send(view);
  const ask = view.locator(".t-ask");
  await expect(ask).toHaveCount(1, LOADED);
  // The summary is the ask's text alone, with no element in it.
  expect(await ask.locator(".t-summary").evaluate((e) => ({ text: e.textContent, elements: e.childElementCount })))
    .toEqual({ text: "hello.txt", elements: 0 });
  await ask.getByRole("button", { name: "Allow" }).click();
  await expect(doneLines(view)).toHaveText(["done: completed"], LOADED);
  // The fake's text after the edit is "<scrubbed>": it is shown as those characters, and no such element is made.
  await expect(output(view).getByText("<scrubbed>", { exact: true }).first()).toBeVisible();
  expect(await output(view).locator("div").evaluateAll((lines) => lines.every((l) => l.childElementCount === 0))).toBe(true);
  expect(await view.locator("scrubbed").count()).toBe(0);
});

test("the panel offers Claude Code and Cursor and says what a Cursor task inherits", async () => {
  const board = await launch();
  await board.getByRole("button", { name: "Run a task" }).click();
  const view = await pageOf(TASKS_URL);
  const harnesses = view.getByRole("radiogroup", { name: "Harness" }).getByRole("radio");
  await expect(harnesses).toHaveText(["Claude Code", "Cursor"]);
  await expect(harnesses.first()).toHaveAttribute("aria-checked", "true");
  await expect(view.getByText(CURSOR_NOTE, { exact: true })).toBeVisible();
  // Read-only is the mode until the person picks Acting.
  await expect(view.getByRole("radio", { name: "Read-only" })).toHaveAttribute("aria-checked", "true");
});

test("the mode and the harness can be picked from the keyboard", async () => {
  const board = await launch();
  const view = await openPanel(board);
  const readOnly = view.getByRole("radio", { name: "Read-only" });
  const acting = view.getByRole("radio", { name: "Acting" });
  const claude = view.getByRole("radio", { name: "Claude Code" });
  const cursor = view.getByRole("radio", { name: "Cursor" });
  // Tab reaches the picked radio of each group, and only that one.
  await expect(readOnly).toHaveAttribute("tabindex", "0");
  await expect(acting).toHaveAttribute("tabindex", "-1");
  await readOnly.focus();
  await view.keyboard.press("ArrowRight");
  await expect(acting).toHaveAttribute("aria-checked", "true");
  await expect(acting).toBeFocused();
  await expect(readOnly).toHaveAttribute("aria-checked", "false");
  // The arrows wrap round.
  await view.keyboard.press("ArrowRight");
  await expect(readOnly).toHaveAttribute("aria-checked", "true");
  await view.keyboard.press("ArrowLeft");
  await expect(acting).toHaveAttribute("aria-checked", "true");

  await claude.focus();
  await view.keyboard.press("ArrowDown");
  await expect(cursor).toHaveAttribute("aria-checked", "true");
  await expect(cursor).toBeFocused();
  await view.keyboard.press("ArrowUp");
  await expect(claude).toHaveAttribute("aria-checked", "true");
  await view.keyboard.press("ArrowUp");
  await expect(cursor).toHaveAttribute("aria-checked", "true");

  // What the keyboard picked is what the session opens with: Cursor, acting, so its tool is asked about.
  await send(view);
  const ask = view.locator(".t-ask");
  await expect(ask).toHaveCount(1, LOADED);
  await ask.getByRole("button", { name: "Allow" }).click();
  await expect(doneLines(view)).toHaveText(["done: completed"], LOADED);
  const { args } = await firstLaunch();
  expect(args).toEqual(["acp"]);
});

test("a Cursor session streams its text into the panel", async () => {
  const board = await launch();
  const view = await openPanel(board);
  await view.getByRole("radio", { name: "Cursor" }).click();
  await send(view);
  await expect(output(view).getByText("Making the file.")).toBeVisible(LOADED);
  await expect(doneLines(view)).toHaveText(["done: completed"], LOADED);
  const { args } = await firstLaunch();
  expect(args).toEqual(["acp"]);
});

test("the prompt box is disabled while a turn runs", async () => {
  const board = await launch("hangs");
  const view = await openPanel(board);
  const box = view.getByRole("textbox", { name: "Prompt" });
  const sendButton = view.getByRole("button", { name: "Send" });
  await send(view);
  await firstLaunch();
  await expect(box).toBeDisabled();
  await expect(sendButton).toBeDisabled();
  // Still disabled a moment later: the turn hangs until it is cancelled.
  await view.waitForTimeout(500);
  await expect(box).toBeDisabled();
  await expect(sendButton).toBeDisabled();
  await view.getByRole("button", { name: "Cancel" }).click();
  await expect(doneLines(view)).toHaveText(["done: cancelled"], LOADED);
  await expect(box).toBeEnabled();
});

// Microapp tasks in the task view (plan Task 66). agent-probe comes from a temp copy of its fixture that also declares
// agent-act, with both its agent keys on in grants.json and it alone on the board, so it can start an acting task; the
// committed fixture is not changed. The fake is first on PATH as above, and the task view opens with no folder chosen.
const PROBE_FIXTURE = path.join(__dirname, "../fixtures/microapps/agent-probe");
const PROBE_PROMPT = "Made-up prompt for the agent probe.";
const MARKUP_NAME = `<img src=x onerror="document.title='x'">Probe`;

type ProbeWindow = {
  lobby: { agent: { run(req: unknown, onEvent: (e: unknown) => void): Promise<{ ok: boolean }> } };
  agentEvents: unknown[];
};

async function launchProbe(name?: string): Promise<{ board: Page; probe: Frame }> {
  const microapps = path.join(temp("lobby-e2e-microapps-"), "microapps");
  const copy = path.join(microapps, "agent-probe");
  fs.cpSync(PROBE_FIXTURE, copy, { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(copy, "lobby.json"), "utf8"));
  manifest.permissions = [...manifest.permissions, "agent-act"];
  if (name !== undefined) manifest.name = name;
  fs.writeFileSync(path.join(copy, "lobby.json"), JSON.stringify(manifest));
  fs.writeFileSync(path.join(userData, "grants.json"), JSON.stringify({ "agent-probe": { "agent-read": true, "agent-act": true } }));
  fs.writeFileSync(path.join(userData, "board.json"), JSON.stringify({ widgets: [{ id: "agent-probe", size: "small" }] }));
  app = await launchLobby({
    args: ["."],
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      FAKE_SCENARIO: "allow-flow",
      FAKE_ARGS_OUT: argsOut,
      LOBBY_USER_DATA: userData,
      LOBBY_MICROAPPS_DIR: microapps,
      LOBBY_CLAUDE_SETTINGS: claudeSettings,
    },
  });
  const board = await app.firstWindow();
  await expect(board.frameLocator('iframe[data-microapp="agent-probe"]').locator("body[data-done=yes]")).toBeAttached(LOADED);
  const handle = await board.locator('iframe[data-microapp="agent-probe"]').elementHandle();
  const probe = await handle?.contentFrame();
  if (!probe) throw new Error("no frame for agent-probe");
  return { board, probe };
}

// Starts an acting task from inside agent-probe's frame; the events it hears are kept on the frame's window.
const runActing = (probe: Frame) => probe.evaluate((prompt) => {
  const w = window as unknown as ProbeWindow;
  w.agentEvents = [];
  return w.lobby.agent.run({ prompt, mode: "acting" }, (e) => w.agentEvents.push(e));
}, PROBE_PROMPT);
const probeEvents = (probe: Frame) => probe.evaluate(() => (window as unknown as ProbeWindow).agentEvents);
const probeWork = () => path.join(userData, "microapp-data", "agent-probe", "work");

// The board's "Run a task" button, then the view it opens.
async function openView(board: Page): Promise<Page> {
  await board.getByRole("button", { name: "Run a task" }).click();
  return pageOf(TASKS_URL);
}

// Whether a comes before b in the document.
const before = (view: Page, a: string, b: string) => view.evaluate(([x, y]) =>
  (document.querySelector(x!)!.compareDocumentPosition(document.querySelector(y!)!) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0, [a, b]);

test("an ask from agent-probe's acting task shows here with the microapp's name, and Allow lets it finish", async () => {
  const { board, probe } = await launchProbe();
  expect(await runActing(probe)).toMatchObject({ ok: true });
  const view = await openView(board);
  const ask = view.locator(".t-ask");
  await expect(ask).toHaveCount(1, LOADED);
  await expect(ask.locator(".t-who")).toHaveText("Started by the microapp Agent probe");
  await expect(ask.locator(".t-who b")).toHaveText("Agent probe");
  await expect(ask.locator("h3")).toContainText("Write");
  await expect(ask.locator(".t-summary")).toHaveText("hello.txt");
  // Who started it is said before the question and before Allow.
  expect(await before(view, ".t-ask .t-who", ".t-ask h3")).toBe(true);
  expect(await before(view, ".t-ask .t-who", ".t-ask .t-allow")).toBe(true);

  await ask.getByRole("button", { name: "Allow" }).click();
  await expect(ask).toHaveCount(0, LOADED);
  await expect.poll(() => fs.existsSync(path.join(probeWork(), "hello.txt")), LOADED).toBe(true);
  await expect.poll(() => probeEvents(probe), LOADED).toContainEqual({ type: "done", outcome: "completed" });
});

test("Deny ends it and agent-probe sees the task end, not the ask", async () => {
  const { board, probe } = await launchProbe();
  expect(await runActing(probe)).toMatchObject({ ok: true });
  const view = await openView(board);
  const ask = view.locator(".t-ask");
  await expect(ask).toHaveCount(1, LOADED);
  // The ask's id, as the main process sends it to the task view.
  const pending = await view.evaluate(() => new Promise<{ id: string }[]>((resolve) => {
    (window as unknown as { lobbyTasks: { onPermissions(cb: (p: { id: string }[]) => void): () => void } })
      .lobbyTasks.onPermissions((p) => resolve(p));
  }));
  expect(pending).toHaveLength(1);
  const askId = pending[0]!.id;

  await ask.getByRole("button", { name: "Deny" }).click();
  await expect(ask).toHaveCount(0, LOADED);
  await expect.poll(async () => (await probeEvents(probe)).some((e) => (e as { type: string }).type === "done"), LOADED).toBe(true);
  expect(fs.existsSync(path.join(probeWork(), "hello.txt"))).toBe(false);
  const events = await probeEvents(probe);
  for (const e of events) {
    expect(["text", "done"]).toContain((e as { type: string }).type);
    const json = JSON.stringify(e);
    for (const word of [askId, "Write", "hello.txt"]) expect(json).not.toContain(word);
  }
});

test("a microapp's name holding markup shows as characters", async () => {
  const { board, probe } = await launchProbe(MARKUP_NAME);
  expect(await runActing(probe)).toMatchObject({ ok: true });
  const view = await openView(board);
  const ask = view.locator(".t-ask");
  await expect(ask).toHaveCount(1, LOADED);
  const name = ask.locator(".t-who b");
  expect(await name.evaluate((e) => ({ text: e.textContent, elements: e.childElementCount })))
    .toEqual({ text: MARKUP_NAME, elements: 0 });
  await expect(ask.locator(".t-who")).toHaveText(`Started by the microapp ${MARKUP_NAME}`);
  expect(await view.locator(".t-asks img").count()).toBe(0);
  expect(await view.title()).not.toBe("x");
  expect(await before(view, ".t-ask .t-who", ".t-ask h3")).toBe(true);
  expect(await before(view, ".t-ask .t-who", ".t-ask .t-allow")).toBe(true);
});

// The product owner's choice after review: a microapp's ask says it is a microapp's, so no name can pass for the person.
test("a microapp named You is marked as a microapp, never shown as the person's own ask", async () => {
  const { board, probe } = await launchProbe("You");
  expect(await runActing(probe)).toMatchObject({ ok: true });
  const view = await openView(board);
  const ask = view.locator(".t-ask");
  await expect(ask).toHaveCount(1, LOADED);
  await expect(ask.locator(".t-who")).toHaveText("Started by the microapp You");
  await expect(ask.locator(".t-who b")).toHaveText("You");
  await expect(ask.locator(".t-who")).not.toHaveText("Started by You");
});
