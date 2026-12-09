import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Frame, type Page } from "@playwright/test";
import { gateWords } from "../../src/main/microapps/words";
import { launchLobby } from "./launch-lobby";

// Every launch gets temp folders of its own: the profile, a copy of the fixture microapps, a Claude Code settings
// path that does not exist, and a folder first on PATH whose `claude` runs the fake. The real program is never
// reached: Lobby looks on PATH first, and the fake is found there. Nothing here reads or writes a real file.
const fixtures = path.join(__dirname, "../fixtures/microapps");
const FAKE_CLAUDE = path.join(__dirname, "../fakes/fake-claude.mjs");
const LOADED = { timeout: 15_000 };
const PROMPT = "Made-up prompt for the agent probe.";

let temps: string[] = [];
let userData: string;
let microapps: string;
let claudeSettings: string;
let bin: string;
let argsOut: string;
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
  argsOut = path.join(temp("lobby-e2e-args-"), "args.ndjson");
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  // Removed only after the app has exited: Chromium writes the profile during its own shutdown.
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps = [];
});

function board(widgets: { id: string; size: string }[]): void {
  fs.writeFileSync(path.join(userData, "board.json"), JSON.stringify({ widgets }));
}

async function launch(scenario: string): Promise<Page> {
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
    },
  });
  return app.firstWindow();
}

const widget = (page: Page, id: string) => page.frameLocator(`iframe[data-microapp="${id}"]`);

async function done(page: Page, id: string): Promise<void> {
  await expect(widget(page, id).locator("body[data-done=yes]")).toBeAttached(LOADED);
}

async function frameOf(page: Page, id: string): Promise<Frame> {
  const handle = await page.locator(`iframe[data-microapp="${id}"]`).elementHandle();
  const frame = await handle?.contentFrame();
  if (!frame) throw new Error(`no frame for ${id}`);
  return frame;
}

// A click reaches a widget only once its page has been drawn. Before its first paint the click goes to the board's
// page, on the iframe element, and the widget never hears it, data-done or not; under load that gap is long enough
// for the test's click to land in it.
async function painted(page: Page, id: string): Promise<void> {
  const frame = await frameOf(page, id);
  await frame.waitForFunction(() => performance.getEntriesByName("first-contentful-paint").length > 0, undefined, LOADED);
}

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

type Started = { ok: true; taskId: string } | { ok: false; reason: string };
type Lobby = {
  lobby: {
    agent: { run(req: unknown, onEvent: (e: unknown) => void): Promise<Started>; cancel(taskId: string): Promise<void> };
    sessions: { read(): Promise<{ records: { title?: string; origin: string; status: string }[] }> };
  };
  agentEvents: unknown[];
};

// Starts a task from inside the frame; the events it hears are kept on the frame's window.
const run = (frame: Frame, req: unknown) => frame.evaluate((r) => {
  const w = window as unknown as Lobby;
  w.agentEvents = [];
  return w.lobby.agent.run(r, (e) => w.agentEvents.push(e));
}, req);
const eventsIn = (frame: Frame) => frame.evaluate(() => (window as unknown as Lobby).agentEvents);

test("agent-probe runs a read-only task and shows its text", async () => {
  board([{ id: "agent-probe", size: "small" }]);
  const page = await launch("allow-flow");
  await done(page, "agent-probe");
  await painted(page, "agent-probe");
  const probe = widget(page, "agent-probe");
  await probe.getByRole("button", { name: "Run" }).click();
  await expect(probe.getByText("text: <scrubbed>")).toBeVisible(LOADED);
  await expect(probe.getByText("done: completed")).toBeVisible();
  await expect(probe.getByText("started")).toBeVisible();

  const [launched] = launches();
  expect(launches()).toHaveLength(1);
  // Exactly as the connector builds them: the isolation flags, which keep the file tools to the work folder, and
  // the read-only ones; no --add-dir.
  expect(launched.args).toEqual([
    "-p", "--output-format", "stream-json", "--verbose", "--strict-mcp-config", "--model", "sonnet",
    "--restricted", "--tools", "Bash,Read,Edit,Write,Glob,Grep",
    "--allowedTools", "Read", "Glob", "Grep", "--permission-prompts", "none", "--session-id", expect.any(String),
  ]);
  const work = path.join(userData, "microapp-data", "agent-probe", "work");
  expect(fs.statSync(work).mode & 0o777).toBe(0o700);
});

test("a microapp's task shows in the glance titled with the microapp's name", async () => {
  board([{ id: "agent-probe", size: "small" }, { id: "sessions-probe", size: "medium" }]);
  const page = await launch("hangs");
  await done(page, "agent-probe");
  const probe = await frameOf(page, "agent-probe");
  const started = await run(probe, { prompt: PROMPT });
  if (!started.ok) throw new Error(started.reason);

  const sessions = await frameOf(page, "sessions-probe");
  const rows = () => sessions.evaluate(() => (window as unknown as Lobby).lobby.sessions.read().then((feed) => feed.records));
  await expect.poll(rows, LOADED).toEqual([expect.objectContaining({ title: "Agent probe", origin: "lobby" })]);
  await expect.poll(() => eventsIn(probe), LOADED).toContainEqual({ type: "text", text: "<scrubbed>" });

  await probe.evaluate((id) => (window as unknown as Lobby).lobby.agent.cancel(id), started.taskId);
  await expect.poll(() => eventsIn(probe), LOADED).toContainEqual({ type: "done", outcome: "cancelled" });
  await expect.poll(rows, LOADED).toEqual([]);
  const [{ pid }] = launches();
  expect(isAlive(pid)).toBe(false);
  expect(JSON.stringify(await rows())).not.toContain(PROMPT);
});

test("with a cap of 1 the second run comes back refused with the gate's words", async () => {
  fs.writeFileSync(path.join(userData, "agent-starts.json"), JSON.stringify({ "agent-probe": { cap: 1, starts: [] } }));
  board([{ id: "agent-probe", size: "small" }]);
  const page = await launch("allow-flow");
  await done(page, "agent-probe");
  await painted(page, "agent-probe");
  const probe = widget(page, "agent-probe");
  await probe.getByRole("button", { name: "Run" }).click();
  await expect(probe.getByText("done: completed")).toBeVisible(LOADED);
  await probe.getByRole("button", { name: "Run" }).click();
  await expect(probe.getByText(`refused: ${gateWords("cap-reached", 1)}`)).toBeVisible(LOADED);

  const frame = await frameOf(page, "agent-probe");
  expect(await run(frame, { prompt: PROMPT })).toEqual({ ok: false, reason: gateWords("cap-reached", 1) });
  expect(launches()).toHaveLength(1);
});

test("the intruder, which holds no agent permission, is refused", async () => {
  board([{ id: "intruder", size: "small" }]);
  const page = await launch("allow-flow");
  await done(page, "intruder");
  const intruder = await frameOf(page, "intruder");
  expect(await run(intruder, { prompt: PROMPT })).toEqual({ ok: false, reason: gateWords("switched-off") });
  expect(await run(intruder, { prompt: PROMPT, mode: "acting" })).toEqual({ ok: false, reason: gateWords("switched-off") });
  expect(fs.existsSync(argsOut)).toBe(false);
  expect(fs.existsSync(path.join(userData, "microapp-data", "intruder", "work"))).toBe(false);
});

test("quitting Lobby ends a running task and keeps no row of it", async () => {
  board([{ id: "agent-probe", size: "small" }]);
  const page = await launch("hangs");
  await done(page, "agent-probe");
  const probe = await frameOf(page, "agent-probe");
  expect(await run(probe, { prompt: PROMPT })).toMatchObject({ ok: true });
  await expect.poll(() => eventsIn(probe), LOADED).toContainEqual({ type: "text", text: "<scrubbed>" });
  const [{ pid }] = launches();
  expect(isAlive(pid)).toBe(true);

  await app?.close();
  app = undefined;
  expect(isAlive(pid)).toBe(false);
  const saved = JSON.parse(fs.readFileSync(path.join(userData, "snapshot.json"), "utf8")) as { title?: string }[];
  expect(saved.filter((r) => r.title === "Agent probe")).toEqual([]);
});
