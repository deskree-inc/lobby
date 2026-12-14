import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Frame, type Page } from "@playwright/test";
import { launchLobby } from "./launch-lobby";

// The task view (plan Task 13), where the asks of a microapp's tasks are answered. Since ADR 0051 it starts no task of
// its own and the board has no button for it: it opens by itself when an ask arrives. Every launch gets temp folders of
// its own: the profile, a Claude Code settings path that does not exist, and a folder first on PATH whose `claude` runs
// the fake Claude Code, so the real program is never found. Nothing here reads or writes a real file.
const FAKE_CLAUDE = path.join(__dirname, "../fakes/fake-claude.mjs");
const TASKS_URL = "lobby-app://tasks/";
const LOADED = { timeout: 15_000 };

let temps: string[] = [];
let userData: string;
let claudeSettings: string;
let bin: string;
let app: ElectronApplication | undefined;

const temp = (prefix: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
};

test.beforeEach(() => {
  userData = temp("lobby-e2e-");
  claudeSettings = path.join(temp("lobby-e2e-claude-"), "settings.json");
  bin = temp("lobby-e2e-bin-");
  // exec, so the fake is the process Lobby starts and ends.
  fs.writeFileSync(path.join(bin, "claude"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_CLAUDE}" "$@"\n`, { mode: 0o755 });
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  // Removed only after the app has exited: Chromium writes the profile during its own shutdown.
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps = [];
});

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

// Microapp tasks in the task view (plan Task 66). agent-probe comes from a temp copy of its fixture that also declares
// agent-act, with both its agent keys on in grants.json and it alone on the board, so it can start an acting task; the
// committed fixture is not changed. The fake is first on PATH as above.
const PROBE_FIXTURE = path.join(__dirname, "../fixtures/microapps/agent-probe");
const PROBE_PROMPT = "Made-up prompt for the agent probe.";
const MARKUP_NAME = `<img src=x onerror="document.title='x'">Probe`;

type ProbeWindow = {
  lobby: { agent: { run(req: unknown, onEvent: (e: unknown) => void): Promise<{ ok: boolean }> } };
  agentEvents: unknown[];
};

async function launchProbe(name?: string, env: Record<string, string> = {}): Promise<{ board: Page; probe: Frame }> {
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
      LOBBY_USER_DATA: userData,
      LOBBY_MICROAPPS_DIR: microapps,
      LOBBY_CLAUDE_SETTINGS: claudeSettings,
      ...env,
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

// The view, which the ask brought up by itself.
const openView = (): Promise<Page> => pageOf(TASKS_URL);

// The launches of the fake `claude` that ran an acting turn, from the file FAKE_ARGS_OUT names. Others, such as
// `claude --version` from the harness status lookup, are not counted.
function actingLaunches(file: string): { pid: number; args: string[] }[] {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line))
    .filter((l: { args: string[] }) => l.args.includes("--permission-prompt-tool"));
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Whether a comes before b in the document.
const before = (view: Page, a: string, b: string) => view.evaluate(([x, y]) =>
  (document.querySelector(x!)!.compareDocumentPosition(document.querySelector(y!)!) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0, [a, b]);

test("an ask from agent-probe's acting task shows here with the microapp's name, and Allow lets it finish", async () => {
  const { board, probe } = await launchProbe();
  expect(await runActing(probe)).toMatchObject({ ok: true });
  const view = await openView();
  const ask = view.locator(".t-ask");
  await expect(ask).toHaveCount(1, LOADED);
  await expect(ask.locator(".t-who")).toHaveText("Started by the microapp Agent probe");
  await expect(ask.locator(".t-who b")).toHaveText("Agent probe");
  await expect(ask.locator("h3")).toContainText("Write");
  await expect(ask.locator(".t-summary")).toHaveText("hello.txt");
  // Who started it is said before the question and before Allow.
  expect(await before(view, ".t-ask .t-who", ".t-ask h3")).toBe(true);
  expect(await before(view, ".t-ask .t-who", ".t-ask .t-allow")).toBe(true);

  await expect(view.locator(".t-none")).toBeHidden();

  await ask.getByRole("button", { name: "Allow" }).click();
  await expect(ask).toHaveCount(0, LOADED);
  await expect(view.locator(".t-none")).toHaveText("Nothing is waiting for your answer.");
  await expect.poll(() => fs.existsSync(path.join(probeWork(), "hello.txt")), LOADED).toBe(true);
  await expect.poll(() => probeEvents(probe), LOADED).toContainEqual({ type: "done", outcome: "completed" });
});

test("Deny ends it and agent-probe sees the task end, not the ask", async () => {
  const { board, probe } = await launchProbe();
  expect(await runActing(probe)).toMatchObject({ ok: true });
  const view = await openView();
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
  const view = await openView();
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
  const view = await openView();
  const ask = view.locator(".t-ask");
  await expect(ask).toHaveCount(1, LOADED);
  await expect(ask.locator(".t-who")).toHaveText("Started by the microapp You");
  await expect(ask.locator(".t-who b")).toHaveText("You");
  await expect(ask.locator(".t-who")).not.toHaveText("Started by You");
});

test("the board has no Run a task button, and the view offers no way to start a task", async () => {
  const { board, probe } = await launchProbe();
  await expect(board.getByRole("button", { name: "Run a task" })).toHaveCount(0);
  expect(await runActing(probe)).toMatchObject({ ok: true });
  const view = await openView();
  await expect(view.locator(".t-ask")).toHaveCount(1, LOADED);
  await expect(view.getByRole("textbox")).toHaveCount(0);
  for (const name of ["Send", "Choose folder", "Cursor", "Claude Code"]) await expect(view.getByText(name, { exact: true })).toHaveCount(0);
  const api = await view.evaluate(() => Object.keys((window as unknown as { lobbyTasks: object }).lobbyTasks).sort());
  expect(api).toEqual(["answerPermission", "close", "onPermissions"]);
});

test("window.lobbyTasks is undefined in the board's frame and in a widget's frame", async () => {
  const { board, probe } = await launchProbe();
  const kind = (frame: Page | Frame, name: string) => frame.evaluate((n) => typeof (window as unknown as Record<string, unknown>)[n], name);
  await expect.poll(() => kind(board, "lobbyBoard")).toBe("object");
  expect(await kind(board, "lobbyTasks")).toBe("undefined");
  await expect.poll(() => kind(probe, "lobby")).toBe("object");
  expect(await kind(probe, "lobbyTasks")).toBe("undefined");

  expect(await runActing(probe)).toMatchObject({ ok: true });
  const view = await openView();
  expect(await kind(view, "lobbyTasks")).toBe("object");
  expect(await kind(view, "lobbyBoard")).toBe("undefined");
  expect(await kind(view, "lobby")).toBe("undefined");
});

test("quitting Lobby with an ask open ends the task's child process", async () => {
  const argsOut = path.join(temp("lobby-e2e-args-"), "args.ndjson");
  const { probe } = await launchProbe(undefined, { FAKE_ARGS_OUT: argsOut });
  expect(await runActing(probe)).toMatchObject({ ok: true });
  const view = await openView();
  await expect(view.locator(".t-ask")).toHaveCount(1, LOADED);
  expect(actingLaunches(argsOut)).toHaveLength(1);
  const { pid } = actingLaunches(argsOut)[0]!;
  expect(isAlive(pid)).toBe(true);
  await app!.close();
  app = undefined;
  await expect.poll(() => isAlive(pid), { timeout: 10_000 }).toBe(false);
});

// The fake asks to write hello.txt in the folder it runs in. Run in a folder whose name holds markup, outside the task's
// folders, its ask's summary is that path as given, marked outside, so the markup reaches the page in the summary.
test("an ask's summary holding markup shows as characters", async () => {
  const cwd = path.join(fs.realpathSync(temp("lobby-e2e-cwd-")), `<b>x<img src=x onerror="document.title='x'">`);
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(bin, "claude"), `#!/bin/sh\ncd "$FAKE_CWD" || exit 1\nexec "${process.execPath}" "${FAKE_CLAUDE}" "$@"\n`,
    { mode: 0o755 });
  const { probe } = await launchProbe(undefined, { FAKE_CWD: cwd });
  expect(await runActing(probe)).toMatchObject({ ok: true });
  const view = await openView();
  const ask = view.locator(".t-ask");
  await expect(ask).toHaveCount(1, LOADED);
  const summary = `Outside the task's folders: ${path.join(cwd, "hello.txt")}`;
  expect(await ask.locator(".t-summary").evaluate((e) => ({ text: e.textContent, elements: e.childElementCount })))
    .toEqual({ text: summary, elements: 0 });
  expect(await view.locator(".t-asks img").count()).toBe(0);
  expect(await view.title()).not.toBe("x");
});

// A drafting task (stage 3 plan Task 62) is started from settings with no startedBy, so its ask is the person's own.
test("a drafting task's ask shows Started by You", async () => {
  const { board } = await launchProbe();
  await board.evaluate(() => (window as unknown as { lobbyBoard: { openSettings(): void } }).lobbyBoard.openSettings());
  let id: number | undefined;
  await expect.poll(async () => {
    id = await app!.evaluate(({ webContents }, url) => webContents.getAllWebContents().find((w) => w.getURL().startsWith(url))?.id,
      "lobby-app://settings/");
    if (id === undefined) return "none";
    return app!.evaluate(({ webContents }, wcId) => webContents.fromId(wcId)!.executeJavaScript("typeof window.lobbySettings"), id)
      .catch(() => "loading");
  }, LOADED).toBe("object");
  expect(await app!.evaluate(({ webContents }, wcId) => webContents.fromId(wcId)!.executeJavaScript(
    `window.lobbySettings.startDraft("A made-up tea timer").then((r) => r.ok, (e) => String(e))`), id!)).toBe(true);
  const view = await openView();
  const ask = view.locator(".t-ask");
  await expect(ask).toHaveCount(1, LOADED);
  await expect(ask.locator(".t-who")).toHaveText("Started by You");
  await expect(ask.locator(".t-who b")).toHaveText("You");
  await expect(ask.locator("h3")).toHaveText("Allow Write?");
  await expect(ask.locator(".t-summary")).toHaveText("hello.txt");
  expect(await before(view, ".t-ask .t-who", ".t-ask h3")).toBe(true);
});
