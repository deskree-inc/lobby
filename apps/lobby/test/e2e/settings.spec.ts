// The settings page, driven the way a person drives it: real pointer and key events sent to the settings view,
// against temp folders. The calls under the page are settings-view.spec.ts's; this file tests what the clicks do.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { launchLobby } from "./launch-lobby";
import { SHOWN } from "./settings-shown";

const fixtures = path.join(__dirname, "../fixtures/microapps");
const SETTINGS_URL = "lobby-app://settings/";
const FIRST_FEED = { timeout: 15_000 }; // the first state() can spend up to 5 s looking up the claude program
const MARKUP = "<img src=x onerror=alert(1)>";

let temps: string[] = [];
let userData: string;
let microapps: string;
let claudeSettings: string;
let app: ElectronApplication | undefined;
let dialogs: string[] = [];
let extraEnv: Record<string, string> = {};
let claudeBin: string;
// PATH with a stand-in claude first, so Claude Code counts as installed whether or not this machine has it, and its
// own program is never run.
const pathWithClaude = () => `${claudeBin}${path.delimiter}${process.env.PATH ?? ""}`;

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
  fs.writeFileSync(path.join(userData, "board.json"), JSON.stringify({ widgets: [{ id: "sessions-probe", size: "medium" }] }));
  claudeBin = temp("lobby-e2e-claude-bin-");
  fs.writeFileSync(path.join(claudeBin, "claude"), `#!/bin/sh\nexec "${process.execPath}" "${path.resolve(__dirname, "../fakes/fake-claude.mjs")}" "$@"\n`, { mode: 0o755 });
  dialogs = [];
  extraEnv = {};
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps = [];
});

async function launch(): Promise<Page> {
  app = await launchLobby({
    args: ["."],
    // A temp home folder of the test's own, which launchLobby keeps: the settings page reads the lobby command's
    // status from it.
    env: { ...process.env, PATH: pathWithClaude(), HOME: temp("lobby-e2e-home-"), LOBBY_USER_DATA: userData, LOBBY_MICROAPPS_DIR: microapps, LOBBY_CLAUDE_SETTINGS: claudeSettings, ...extraEnv },
  });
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

async function firstFeed(page: Page, granted = true): Promise<void> {
  await expect(widget(page, "sessions-probe").getByText(`granted: ${granted};`)).toBeVisible(FIRST_FEED);
}

async function ingestUrl(): Promise<string> {
  const conf = path.join(userData, "ingest-claude-code.conf");
  await expect.poll(() => (fs.existsSync(conf) ? fs.readFileSync(conf, "utf8") : ""), FIRST_FEED).toMatch(/^url = "http/);
  return /"(.*)"/.exec(fs.readFileSync(conf, "utf8"))![1]!;
}

async function postHook(sessionId: string): Promise<void> {
  const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, "../fixtures/claude-code/hooks/PermissionRequest.json"), "utf8"));
  const response = await fetch(await ingestUrl(), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...fixture, session_id: sessionId }),
  });
  expect(response.status).toBe(200);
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

// The view is ready once it is on screen with its first section drawn: a click before then is lost.
async function ready(): Promise<number> {
  let id: number | undefined;
  await expect.poll(async () => {
    id = await settingsId();
    if (id === undefined) return false;
    return inView<boolean>(id, SHOWN).catch(() => false);
  }, FIRST_FEED).toBe(true);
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

// The Agents section, from the sidebar.
async function toAgents(id: number): Promise<void> {
  await click(id, '[data-key="side:agents"]');
  await expect.poll(() => text(id, ".s-content h1")).toBe("Agents");
}

const CLAUDE_ROW = '[data-harness="claude-code"]';

// A key press, as the keyboard sends it, straight to the view: focusing the view would make Lobby the active app.
async function press(id: number, key: string, modifiers: string[] = []): Promise<void> {
  await app!.evaluate(({ webContents }, [wcId, keyCode, mods]) => {
    const contents = webContents.fromId(wcId as number)!;
    const m = mods as ("shift" | "meta")[];
    contents.sendInputEvent({ type: "keyDown", keyCode: keyCode as string, modifiers: m });
    // Enter and printable keys also send the character they type, which is what activates a button or fills a field.
    const ch = keyCode === "Return" ? "\r" : (keyCode as string);
    if (ch.length === 1) contents.sendInputEvent({ type: "char", keyCode: ch, modifiers: m });
    contents.sendInputEvent({ type: "keyUp", keyCode: keyCode as string, modifiers: m });
  }, [id, key, modifiers] as const);
}

async function type(id: number, words: string): Promise<void> {
  // One character at a time, each a key the keyboard sends.
  for (const ch of words) await press(id, ch);
}

const focusedKey = (id: number) => inView<string>(id,
  `document.activeElement?.dataset?.key ?? document.activeElement?.className ?? ""`);

async function closed(): Promise<void> {
  await expect.poll(settingsId, { timeout: 10_000 }).toBeUndefined();
}

function localDate(daysAgo: number): string {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

test("the gear opens settings on General and stays pressed there; pressing it again keeps settings open; the Home tab and Esc each close it", async () => {
  const page = await launch();
  let id = await openFromGear(page);
  expect(await text(id, ".s-content h1")).toBe("General");
  expect(await inView(id, "document.querySelector('.s-side .c-row.on').innerText")).toBe("General");
  expect(await inView(id, "document.querySelectorAll('.c-tab').length")).toBe(1);
  expect(await inView(id, "document.querySelector('button.settings').getAttribute('aria-pressed')")).toBe("true");

  await click(id, "button.settings");
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(await text(id, ".s-content h1")).toBe("General");

  await click(id, ".c-tab.home");
  await closed();

  id = await openFromGear(page);
  await press(id, "Escape");
  await closed();
});

test("Connect shows the plan as text and changes nothing until the person confirms; a click as the confirm appears does nothing; Disconnect puts the file back", async () => {
  test.setTimeout(60_000);
  const original = { permissions: { allow: ["Read"] }, hooks: { Stop: [{ hooks: [{ type: "command", command: "echo unrelated" }] }] } };
  fs.writeFileSync(claudeSettings, JSON.stringify(original, null, 2));
  const before = fs.readFileSync(claudeSettings, "utf8");
  const page = await launch();
  const id = await openFromGear(page);
  await toAgents(id);
  await expect.poll(() => text(id, CLAUDE_ROW)).not.toContain("Connected");

  await click(id, '[data-key="connect:claude-code"]');
  // The exact plan sits in the dialog, behind "Exact changes".
  await expect.poll(() => inView(id, "document.querySelector('.s-plan')?.textContent ?? ''")).toContain(claudeSettings);
  const plan = await inView<string>(id, `window.lobbySettings.harnessPlan("claude-code")`);
  // The plan is put on as text: the block holds exactly its words and no element.
  expect(await inView(id, "document.querySelector('.s-plan').textContent")).toBe(plan);
  expect(await inView(id, "document.querySelector('.s-plan').children.length")).toBe(0);
  expect(fs.readFileSync(claudeSettings, "utf8")).toBe(before);

  // The confirm button ignores a click that lands as it appears.
  await inView(id, `document.querySelector('[data-key="confirm:no"]').click(); true`);
  await click(id, '[data-key="connect:claude-code"]');
  await expect.poll(() => inView(id, `!!document.querySelector('[data-key="confirm:yes"]')`)).toBe(true);
  await click(id, '[data-key="confirm:yes"]');
  await new Promise((r) => setTimeout(r, 300));
  expect(fs.readFileSync(claudeSettings, "utf8")).toBe(before);

  await new Promise((r) => setTimeout(r, 400));
  await click(id, '[data-key="confirm:yes"]');
  await expect.poll(() => fs.readFileSync(claudeSettings, "utf8")).not.toBe(before);
  await expect.poll(() => text(id, CLAUDE_ROW)).toMatch(/Connected(?!.*Last update)/);

  await click(id, '[data-key="disconnect:claude-code"]');
  await expect.poll(() => text(id, CLAUDE_ROW)).not.toContain("Connected");
  expect(JSON.parse(fs.readFileSync(claudeSettings, "utf8"))).toEqual(original);
});

test("Codex, Grok Build (Cursor), OpenCode and Antigravity are real rows: Connect writes each one's own file, and Disconnect takes Lobby's out (ADR 0075, 0076, 0085)", async () => {
  test.setTimeout(60_000);
  const codexHooks = path.join(temp("lobby-e2e-codex-"), "hooks.json");
  const cursorHooks = path.join(temp("lobby-e2e-cursor-"), "hooks.json");
  const opencodeConfig = temp("lobby-e2e-opencode-");
  const antigravityHooks = path.join(temp("lobby-e2e-antigravity-"), "hooks.json");
  // Each counts as installed only with its program: stand-ins, first on the PATH.
  const bin = temp("lobby-e2e-bin-");
  for (const name of ["codex", "opencode", "agent", "agy"]) fs.writeFileSync(path.join(bin, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  extraEnv = {
    LOBBY_CODEX_HOOKS: codexHooks, LOBBY_CURSOR_HOOKS: cursorHooks, LOBBY_OPENCODE_CONFIG: opencodeConfig,
    LOBBY_ANTIGRAVITY_HOOKS: antigravityHooks,
    PATH: `${bin}${path.delimiter}${pathWithClaude()}`,
  };
  const page = await launch();
  const id = await openFromGear(page);
  await toAgents(id);
  const CODEX_ROW = '[data-harness="codex"]';
  const CURSOR_ROW = '[data-harness="cursor"]';
  await expect.poll(() => text(id, CURSOR_ROW), FIRST_FEED).toContain("Grok Build (Cursor)");
  expect(await text(id, CODEX_ROW)).not.toContain("Connected");
  expect(await text(id, CURSOR_ROW)).not.toContain("Connected");
  // No sample row is left beside the real ones.
  expect(await inView(id, `document.querySelectorAll('[data-key^="sample-harness:"]').length`)).toBe(0);

  await click(id, '[data-key="connect:codex"]');
  await expect.poll(() => inView(id, "document.querySelector('.s-facts')?.textContent ?? ''")).toContain("/hooks");
  await new Promise((r) => setTimeout(r, 500));
  await click(id, '[data-key="confirm:yes"]');
  await expect.poll(() => fs.existsSync(codexHooks)).toBe(true);
  expect(JSON.stringify(JSON.parse(fs.readFileSync(codexHooks, "utf8")).hooks.Stop)).toContain('hook-forward.sh\\" codex');
  await expect.poll(() => text(id, CODEX_ROW)).toContain("Connected");
  expect(await text(id, CODEX_ROW)).toContain("/hooks");

  await click(id, '[data-key="connect:cursor"]');
  await expect.poll(() => inView(id, `!!document.querySelector('[data-key="confirm:yes"]')`)).toBe(true);
  await new Promise((r) => setTimeout(r, 500));
  await click(id, '[data-key="confirm:yes"]');
  await expect.poll(() => fs.existsSync(cursorHooks)).toBe(true);
  expect(JSON.parse(fs.readFileSync(cursorHooks, "utf8")).version).toBe(1);
  await expect.poll(() => text(id, CURSOR_ROW)).toContain("Connected");

  await click(id, '[data-key="disconnect:cursor"]');
  await expect.poll(() => text(id, CURSOR_ROW)).not.toContain("Connected");
  expect(JSON.parse(fs.readFileSync(cursorHooks, "utf8"))).toEqual({ version: 1 });
  await click(id, '[data-key="disconnect:codex"]');
  await expect.poll(() => text(id, CODEX_ROW)).not.toContain("Connected");
  expect(JSON.parse(fs.readFileSync(codexHooks, "utf8"))).toEqual({});

  const OPENCODE_ROW = '[data-harness="opencode"]';
  const plugin = path.join(opencodeConfig, "plugins", "lobby.js");
  expect(await text(id, OPENCODE_ROW)).toContain("OpenCode");
  await click(id, '[data-key="connect:opencode"]');
  await expect.poll(() => inView(id, "document.querySelector('.s-facts')?.textContent ?? ''")).toContain("Changes no file of yours");
  await new Promise((r) => setTimeout(r, 500));
  await click(id, '[data-key="confirm:yes"]');
  await expect.poll(() => fs.existsSync(plugin)).toBe(true);
  await expect.poll(() => text(id, OPENCODE_ROW)).toContain("Connected");
  await click(id, '[data-key="disconnect:opencode"]');
  await expect.poll(() => text(id, OPENCODE_ROW)).not.toContain("Connected");
  expect(fs.existsSync(plugin)).toBe(false);

  const ANTIGRAVITY_ROW = '[data-harness="antigravity"]';
  expect(await text(id, ANTIGRAVITY_ROW)).toContain("Antigravity");
  await click(id, '[data-key="connect:antigravity"]');
  await expect.poll(() => inView(id, "document.querySelector('.s-facts')?.textContent ?? ''")).toContain("Saves a copy of that file first");
  await new Promise((r) => setTimeout(r, 500));
  await click(id, '[data-key="confirm:yes"]');
  await expect.poll(() => fs.existsSync(antigravityHooks)).toBe(true);
  expect(Object.keys(JSON.parse(fs.readFileSync(antigravityHooks, "utf8")).lobby)).toEqual(["SessionStart", "PreInvocation", "Stop"]);
  await expect.poll(() => text(id, ANTIGRAVITY_ROW)).toContain("Connected");
  await click(id, '[data-key="disconnect:antigravity"]');
  await expect.poll(() => text(id, ANTIGRAVITY_ROW)).not.toContain("Connected");
  expect(JSON.parse(fs.readFileSync(antigravityHooks, "utf8"))).toEqual({});
});

test("tasks can run on a connected OpenCode: the Agent menu offers it, a signed-out Codex is off and its row says what to do, and OpenCode's own models fill the Model menu (ADR 0083, 0086)", async () => {
  test.setTimeout(90_000);
  const codexHooks = path.join(temp("lobby-e2e-codex-"), "hooks.json");
  const opencodeConfig = temp("lobby-e2e-opencode-");
  // A stand-in codex that nobody is signed in to until signedIn exists, and an opencode whose protocol mode is the fake agent, which answers with Cursor's recorded models.
  const bin = temp("lobby-e2e-bin-");
  const fakeAgent = path.resolve(__dirname, "../fakes/fake-acp-agent.mjs");
  const fakeCodex = path.resolve(__dirname, "../fakes/fake-codex.mjs");
  const signedIn = path.join(bin, "signed-in");
  fs.writeFileSync(path.join(bin, "codex"), `#!/bin/sh\n[ -e "${signedIn}" ] || export FAKE_SCENARIO=signed-out\nexec "${process.execPath}" "${fakeCodex}"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "opencode"), `#!/bin/sh\nFAKE_SCENARIO=allow-flow exec "${process.execPath}" "${fakeAgent}"\n`, { mode: 0o755 });
  extraEnv = { LOBBY_CODEX_HOOKS: codexHooks, LOBBY_OPENCODE_CONFIG: opencodeConfig, PATH: `${bin}${path.delimiter}${pathWithClaude()}` };
  const id = await openFromGear(await launch());
  await toAgents(id);
  await expect.poll(() => text(id, '[data-harness="opencode"]'), FIRST_FEED).toContain("OpenCode");

  // Not connected yet: only Claude Code.
  await click(id, '[data-key="pick-agent"]');
  await expect.poll(() => inView(id, "[...document.querySelectorAll('.s-pick .mi')].map((m) => m.dataset.key)")).toEqual(["agent:claude-code"]);
  await click(id, '[data-key="pick-agent"]');

  for (const h of ["codex", "opencode"]) {
    await click(id, `[data-key="connect:${h}"]`);
    await expect.poll(() => inView(id, `!!document.querySelector('[data-key="confirm:yes"]')`)).toBe(true);
    await new Promise((r) => setTimeout(r, 500));
    await click(id, '[data-key="confirm:yes"]');
    await expect.poll(() => text(id, `[data-harness="${h}"]`)).toContain("Connected");
  }

  await expect.poll(() => text(id, '[data-lacks="codex"]'), { timeout: 20_000 }).toContain("Codex is not signed in");
  await click(id, '[data-key="pick-agent"]');
  await expect.poll(() => inView(id, "[...document.querySelectorAll('.s-pick .mi')].map((m) => [m.dataset.key, m.getAttribute('aria-disabled'), m.innerText.replace(/\\s+/g, ' ').trim()])")).toEqual([
    ["agent:claude-code", null, "Claude Code"], ["agent:codex", "true", "Codex Not signed in"], ["agent:opencode", null, "OpenCode"]]);
  // Codex can't be chosen.
  await click(id, '[data-key="agent:codex"]');
  await click(id, '[data-key="agent:opencode"]');
  const saved = () => JSON.parse(fs.readFileSync(path.join(userData, "config.json"), "utf8"));
  await expect.poll(() => saved().taskAgent).toBe("opencode");
  await expect.poll(() => text(id, '[data-key="pick-agent"]')).toBe("OpenCode");
  expect(await inView(id, "document.querySelector('.s-content').innerText")).toContain("Lobby makes it ask before every command");

  // OpenCode's own list, asked through its protocol mode, with its default first.
  await expect.poll(() => text(id, '[data-key="pick"]'), { timeout: 20_000 }).toBe("Default (Auto)");
  await click(id, '[data-key="pick"]');
  await expect.poll(() => inView(id, "document.querySelectorAll('.s-pick .mi[data-key^=\"model:\"]').length")).toBeGreaterThan(5);
  await click(id, '[data-key="model:grok-4.6[effort=high,fast=true]"]');
  await expect.poll(() => saved().taskChoices?.opencode?.model).toBe("grok-4.6[effort=high,fast=true]");
  await expect.poll(() => text(id, '[data-key="pick"]')).toBe("grok-4.6");
  // Claude Code's own model was not touched.
  expect(saved().taskModel).toBe("sonnet");

  // Signed in since, Codex is asked again on the person's click, and can then be chosen with its own models.
  fs.writeFileSync(signedIn, "");
  await click(id, '[data-key="check:codex"]');
  await expect.poll(() => inView(id, `!!document.querySelector('[data-lacks="codex"]')`), { timeout: 20_000 }).toBe(false);
  await click(id, '[data-key="pick-agent"]');
  await click(id, '[data-key="agent:codex"]');
  await expect.poll(() => saved().taskAgent).toBe("codex");
  await expect.poll(() => text(id, '[data-key="pick"]'), { timeout: 20_000 }).toBe("Default (Made Large) · Default");
});

test("a connected Antigravity without its program says where to get it, with a link that opens in the browser (ADR 0086)", async () => {
  test.skip(process.platform === "win32", "a file that can't be run has no equivalent there");
  const bin = temp("lobby-e2e-bin-");
  const agy = path.join(bin, "agy");
  fs.writeFileSync(agy, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  extraEnv = { LOBBY_ANTIGRAVITY_HOOKS: path.join(temp("lobby-e2e-antigravity-"), "hooks.json"), PATH: `${bin}${path.delimiter}${pathWithClaude()}` };
  const id = await openFromGear(await launch());
  await toAgents(id);
  await expect.poll(() => text(id, '[data-harness="antigravity"]'), FIRST_FEED).toContain("Antigravity");
  fs.chmodSync(agy, 0o644); // still there, so the row stays, but it can't be started
  await click(id, '[data-key="connect:antigravity"]');
  await expect.poll(() => inView(id, `!!document.querySelector('[data-key="confirm:yes"]')`)).toBe(true);
  await new Promise((r) => setTimeout(r, 500));
  await click(id, '[data-key="confirm:yes"]');
  await expect.poll(() => text(id, '[data-lacks="antigravity"]'), { timeout: 20_000 }).toContain("Install it from antigravity.google/docs/cli/install, then run agy login");
  await app!.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as { opened?: string[] }).opened = opened;
    shell.openExternal = async (url: string) => { opened.push(url); };
  });
  await click(id, '[data-key="page:antigravity"]');
  await expect.poll(() => app!.evaluate(() => (globalThis as { opened?: string[] }).opened)).toEqual(["https://antigravity.google/docs/cli/install"]);
});

test("an agent removed after connecting shows Not installed, never Connected, and Disconnect still takes Lobby's hooks out (ADR 0082)", async () => {
  test.setTimeout(60_000);
  const codexHooks = path.join(temp("lobby-e2e-codex-"), "hooks.json");
  const bin = temp("lobby-e2e-bin-");
  fs.writeFileSync(path.join(bin, "codex"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  extraEnv = { LOBBY_CODEX_HOOKS: codexHooks, PATH: `${bin}${path.delimiter}${pathWithClaude()}` };
  let id = await openFromGear(await launch());
  await toAgents(id);
  const CODEX_ROW = '[data-harness="codex"]';
  await expect.poll(() => text(id, CODEX_ROW), FIRST_FEED).toContain("Codex");
  await click(id, '[data-key="connect:codex"]');
  await expect.poll(() => inView(id, `!!document.querySelector('[data-key="confirm:yes"]')`)).toBe(true);
  await new Promise((r) => setTimeout(r, 500));
  await click(id, '[data-key="confirm:yes"]');
  await expect.poll(() => text(id, CODEX_ROW)).toContain("Connected");

  // Codex goes away; its hooks file keeps Lobby's hooks.
  fs.rmSync(path.join(bin, "codex"));
  id = await openFromGear(await restart());
  await toAgents(id);
  await expect.poll(() => text(id, CODEX_ROW), FIRST_FEED).toContain("Not installed");
  expect(await text(id, CODEX_ROW)).not.toContain("Connected");
  expect(await text(id, CODEX_ROW)).toContain("Disconnect takes them out");
  await click(id, '[data-key="disconnect:codex"]');
  await expect.poll(() => JSON.parse(fs.readFileSync(codexHooks, "utf8"))).toEqual({});
  await expect.poll(() => text(id, CODEX_ROW)).not.toContain("Not installed");
});

test("the Claude Code row shows no status, then connected, then its last update after one posted event, without reopening settings", async () => {
  test.setTimeout(60_000);
  const page = await launch();
  const id = await openFromGear(page);
  await toAgents(id);
  await expect.poll(() => text(id, CLAUDE_ROW)).not.toContain("Connected");
  await click(id, '[data-key="connect:claude-code"]');
  await expect.poll(() => inView(id, `!!document.querySelector('[data-key="confirm:yes"]')`)).toBe(true);
  await new Promise((r) => setTimeout(r, 500));
  await click(id, '[data-key="confirm:yes"]');
  await expect.poll(() => text(id, CLAUDE_ROW)).toMatch(/Connected(?!.*Last update)/);

  await postHook("00000000-0000-4000-8000-000000000001");
  await expect.poll(() => text(id, CLAUDE_ROW), { timeout: 5_000 }).toContain("Last update");
  expect(await text(id, CLAUDE_ROW)).toContain("Connected");
});

test("the Model and effort menu shows the saved task model and effort, and both are in config.json after a restart", async () => {
  test.setTimeout(60_000);
  let id = await openFromGear(await launch());
  await toAgents(id);
  await expect.poll(() => text(id, '[data-key="pick"]')).toBe("Sonnet · Default");

  await click(id, '[data-key="pick"]');
  await expect.poll(() => inView(id, "[...document.querySelectorAll('.s-pick .mi')].map((m) => m.innerText)")).toEqual(
    ["Sonnet", "Opus", "Haiku", "Default", "Low", "Medium", "High", "Extra high", "Max"]);
  await click(id, '[data-key="model:opus"]');
  const saved = () => {
    const file = path.join(userData, "config.json");
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : undefined;
  };
  await expect.poll(() => saved()?.taskModel).toBe("opus");
  await expect.poll(() => text(id, '[data-key="pick"]')).toBe("Opus · Default");

  // The menu stays open on the model's efforts. Effort is saved too (ADR 0083), and closes the menu.
  await click(id, '[data-key="effort:high"]');
  await expect.poll(() => saved()?.taskChoices?.["claude-code"]?.effort).toBe("high");
  await expect.poll(() => text(id, '[data-key="pick"]')).toBe("Opus · High");
  expect(await inView(id, "!!document.querySelector('.s-pick .c-menu')")).toBe(false);

  id = await openFromGear(await restart());
  await toAgents(id);
  await expect.poll(() => text(id, '[data-key="pick"]')).toBe("Opus · High");
});

test("the Agent menu lists Claude Code, and another agent only once it is connected", async () => {
  const id = await openFromGear(await launch());
  await toAgents(id);
  expect(await text(id, '[data-key="pick-agent"]')).toBe("Claude Code");
  await click(id, '[data-key="pick-agent"]');
  await expect.poll(() => inView(id, "[...document.querySelectorAll('.s-pick .mi')].map((m) => m.dataset.key)")).toEqual(["agent:claude-code"]);
});

test("a saved task model the menu doesn't list shows by its own name, with no model ticked", async () => {
  let id = await openFromGear(await launch());
  await inView(id, `window.lobbySettings.setTaskModel("claude-sonnet-4-5")`);
  id = await openFromGear(await restart());
  await toAgents(id);
  await expect.poll(() => text(id, '[data-key="pick"]')).toBe("claude-sonnet-4-5 · Default");
  await click(id, '[data-key="pick"]');
  await expect.poll(() => inView(id, "document.querySelectorAll('.s-pick .mi[data-key^=\"model:\"].on').length")).toBe(0);
});

test("Privacy reads N in the last 14 days", async () => {
  const lines = [localDate(20), localDate(3), localDate(1), localDate(1), localDate(13)];
  fs.writeFileSync(path.join(userData, "opens.log"), `${lines.join("\n")}\n`);
  const id = await openFromGear(await launch());
  await click(id, '[data-key="side:privacy"]');
  // Today's start is logged too: 3, 1, 13 and today.
  await expect.poll(() => text(id, '[data-key="opened"] .d')).toBe("4 in the last 14 days");
});

test("a microapp's name that holds markup shows as characters in the list and on its page, and adds no element", async () => {
  const dir = path.join(microapps, "markup");
  fs.cpSync(path.join(fixtures, "page-only"), dir, { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "lobby.json"), "utf8"));
  fs.writeFileSync(path.join(dir, "lobby.json"), JSON.stringify({ ...manifest, id: "markup", name: MARKUP }));
  const id = await openFromGear(await launch());
  await click(id, '[data-key="side:microapps"]');
  expect(await text(id, '[data-key="open:markup"]')).toContain(MARKUP);
  await click(id, '[data-key="open:markup"]');
  expect(await text(id, ".s-content h1")).toBe(MARKUP);
  expect(await inView(id, "document.querySelectorAll('img').length")).toBe(0);
  expect(dialogs).toEqual([]);
});

test("every control is reachable and operable from the keyboard", async () => {
  test.setTimeout(60_000);
  const page = await launch();
  await firstFeed(page);
  const id = await openFromGear(page);
  await inView(id, "document.activeElement?.blur(); true");

  // Tab order: the Home tab, the gear, the sidebar, then the section's controls.
  const seen: string[] = [];
  for (let i = 0; i < 10; i++) {
    await press(id, "Tab");
    seen.push(await focusedKey(id));
  }
  expect(seen).toEqual(["c-tab home", "c-ibtn settings on", "side:general", "side:agents", "side:microapps", "side:components", "side:relay", "side:privacy",
    "side:updates", "open-at-login"]);

  // Agents from the sidebar, then Tab to its first control.
  await inView(id, `document.querySelector('[data-key="side:agents"]').focus(); true`);
  await press(id, "Return");
  await expect.poll(() => text(id, ".s-content h1")).toBe("Agents");
  expect(await focusedKey(id)).toBe("side:agents");
  for (let i = 0; i < 6; i++) await press(id, "Tab"); // past Microapps, Components, Relay, Privacy and Updates
  expect(await focusedKey(id)).toBe("connect:claude-code");

  // The Model and effort menu: Enter opens it on the saved model, the arrows move, Enter chooses, Esc puts it away.
  for (let i = 0; i < 12 && (await focusedKey(id)) !== "pick"; i++) await press(id, "Tab");
  expect(await focusedKey(id)).toBe("pick");
  await press(id, "Return");
  await expect.poll(() => focusedKey(id)).toBe("model:sonnet");
  await press(id, "Down");
  expect(await focusedKey(id)).toBe("model:opus");
  await press(id, "Return");
  await expect.poll(() => text(id, '[data-key="pick"]')).toBe("Opus · Default");
  await press(id, "Escape");
  await expect.poll(() => inView(id, "!!document.querySelector('.s-pick .c-menu')")).toBe(false);
  expect(await focusedKey(id)).toBe("pick");
  expect(await settingsId()).toBe(id);

  await inView(id, `document.querySelector('[data-key="connect:claude-code"]').focus(); true`);
  // Enter on Connect opens its dialog; Esc puts it away and settings stays open.
  await press(id, "Return");
  await expect.poll(() => inView(id, "!!document.querySelector('dialog.s-confirm[open]')")).toBe(true);
  await press(id, "Escape");
  await expect.poll(() => inView(id, "!!document.querySelector('dialog.s-confirm[open]')")).toBe(false);
  expect(await settingsId()).toBe(id);

  // Microapps from the sidebar, a microapp from its row, and its switch with Space.
  await inView(id, `document.querySelector('[data-key="side:microapps"]').focus(); true`);
  await press(id, "Return");
  await expect.poll(() => text(id, ".s-content h1")).toBe("Microapps");
  await inView(id, `document.querySelector('[data-key="open:sessions-probe"]').focus(); true`);
  await press(id, "Return");
  await expect.poll(() => text(id, ".s-content h1")).toBe("Sessions probe");
  await inView(id, `document.querySelector('[data-key="switch:sessions-probe:sessions"]').focus(); true`);
  await press(id, " ");
  await firstFeed(page, false);
  expect(await focusedKey(id)).toBe("switch:sessions-probe:sessions");

  // Esc closes settings.
  await press(id, "Escape");
  await closed();
});

test("Updates, run from source, says it doesn't update itself, offers the releases and contacts no feed (ADR 0071)", async () => {
  const id = await openFromGear(await launch());
  await click(id, '[data-key="side:updates"]');
  await expect.poll(() => text(id, ".s-content h1")).toBe("Updates");
  const page = await text(id, ".s-content");
  expect(page).toContain("runs from its source, so it doesn't update itself");
  expect(page).toContain("update.electronjs.org");
  expect(await inView(id, `document.querySelector('[data-key="check-update"]') === null`)).toBe(true);
  expect(await inView(id, `document.querySelector('[data-key="auto-update"]').disabled`)).toBe(true);
  expect(await inView(id, `document.querySelectorAll('[data-key="releases"]').length`)).toBe(2);
});
