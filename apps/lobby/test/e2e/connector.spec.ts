// "Let my agent operate Lobby" in the running app (Task 29, ADR 0084): the switch on the Agents page adds Lobby's entry
// with the harness's own `claude mcp` or `codex mcp` command, in Grok Build's or Antigravity's MCP file, or as OpenCode's
// plugin file, and an agent session reaches a shared microapp's tools through the bridge.
// Every launch gets temp folders of its own: the profile, a copy of the fixture microapps, a Claude Code settings path
// that does not exist, and a folder first on PATH whose `claude` runs the stand-in for `claude mcp`, which keeps its
// entries in a temp CLAUDE_CONFIG_DIR that Lobby picks beside the temp settings path. The other harnesses' files are
// temp ones Lobby picks beside it too. Nothing here reads or writes a real file.
import { execFile } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { launchLobby } from "./launch-lobby";

const fixtures = path.join(__dirname, "../fixtures/microapps");
const FAKE_MCP = path.join(__dirname, "../fakes/claude-mcp.mjs");
const FAKE_CODEX = path.join(__dirname, "../fakes/codex-mcp.mjs");
const SETTINGS_URL = "lobby-app://settings/";
const LOADED = { timeout: 15_000 };

let temps: string[] = [];
let userData: string;
let microapps: string;
let claudeSettings: string;
let mcpDir: string;
let bin: string;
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
  // The probe declares the switch, and the person has turned it on.
  const manifest = path.join(microapps, "tool-probe", "lobby.json");
  fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest, "utf8")), permissions: ["outside-tools"] }));
  fs.writeFileSync(path.join(userData, "grants.json"), JSON.stringify({ "tool-probe": { "outside-tools": true } }));
  fs.writeFileSync(path.join(userData, "board.json"), JSON.stringify({ widgets: [{ id: "tool-probe", size: "small" }] }));
  const claudeDir = temp("lobby-e2e-claude-");
  claudeSettings = path.join(claudeDir, "settings.json");
  mcpDir = path.join(claudeDir, "lobby-test-claude-mcp");
  fs.mkdirSync(mcpDir);
  bin = temp("lobby-e2e-bin-");
  fs.writeFileSync(path.join(bin, "claude"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_MCP}" "$@"\n`, { mode: 0o755 });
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
    env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}`, LOBBY_USER_DATA: userData, LOBBY_MICROAPPS_DIR: microapps,
      LOBBY_CLAUDE_SETTINGS: claudeSettings },
  });
  return app.firstWindow();
}

const settingsId = () => app!.evaluate(({ webContents }, url) =>
  webContents.getAllWebContents().find((w) => w.getURL().startsWith(url))?.id, SETTINGS_URL);

const inView = <T>(id: number, code: string): Promise<T> => app!.evaluate(({ webContents }, [wcId, js]) => {
  const contents = webContents.fromId(wcId as number);
  if (!contents) throw new Error("the settings view is gone");
  return contents.executeJavaScript(js as string, true);
}, [id, code] as const) as Promise<T>;

async function openAgents(page: Page): Promise<number> {
  await page.evaluate(() => (window as unknown as { lobbyBoard: { openSettings(section?: string): void } }).lobbyBoard.openSettings());
  let id: number | undefined;
  await expect.poll(async () => {
    id = await settingsId();
    if (id === undefined) return "none";
    return inView<string>(id, "typeof window.lobbySettings").catch(() => "loading");
  }, LOADED).toBe("object");
  await expect.poll(() => inView<boolean>(id!, "!!document.querySelector('[data-key=\"side:agents\"]')"), LOADED).toBe(true);
  await inView(id!, "document.querySelector('[data-key=\"side:agents\"]').click()");
  return id!;
}

const freePort = () => new Promise<number>((resolve) => {
  const server = net.createServer().listen(0, "127.0.0.1", () => {
    const { port } = server.address() as net.AddressInfo;
    server.close(() => resolve(port));
  });
});

const entries = () => {
  const file = path.join(mcpDir, ".claude.json");
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")).mcpServers ?? {}) : {};
};

// One JSON-RPC exchange with the bridge, as Claude Code has it: lines in on standard input, lines out.
function bridge(lines: object[]): Promise<Record<string, unknown>[]> {
  const script = path.join(userData, "lobby-bridge.sh");
  return new Promise((resolve, reject) => {
    execFile("/bin/bash", [script], { env: {}, timeout: 20_000 }, (error, stdout) => {
      if (error && typeof error.code !== "number") reject(error);
      else resolve(stdout.split("\n").filter((l) => l !== "").map((l) => JSON.parse(l)));
    }).stdin!.end(lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  });
}

test("the switch adds Lobby's entry, and a session lists and calls a shared microapp's tool through the bridge", async () => {
  const page = await launch();
  const id = await openAgents(page);
  const sw = "[data-key='operate:claude-code']";
  await expect.poll(() => inView<boolean>(id, `!!document.querySelector("${sw}") && !document.querySelector("${sw}").disabled`), LOADED).toBe(true);
  expect(await inView(id, `document.querySelector("${sw}").getAttribute("aria-checked")`)).toBe("false");
  expect(entries()).toEqual({});

  await inView(id, `document.querySelector("${sw}").click()`);
  await expect.poll(() => inView<boolean>(id, "document.querySelector('dialog.s-confirm')?.open === true"), LOADED).toBe(true);
  expect(await inView<string>(id, "document.querySelector('dialog.s-confirm').textContent")).toContain("claude mcp add-json -s user lobby");
  await page.waitForTimeout(600); // the dialog takes no yes in its first moment, so a stray click can't answer it
  await inView(id, "document.querySelector('[data-key=\"confirm:yes\"]').click()");

  await expect.poll(() => entries().lobby?.command ?? "", LOADED).toBe(path.join(userData, "lobby-bridge.sh"));
  await expect.poll(() => inView(id, `document.querySelector("${sw}").getAttribute("aria-checked")`), LOADED).toBe("true");
  expect(await inView<string>(id, "document.querySelector('[data-operator]').innerText")).toContain("On");

  const [listed] = await bridge([{ jsonrpc: "2.0", id: 1, method: "tools/list" }]);
  const names = ((listed!.result as { tools: { name: string }[] }).tools).map((t) => t.name);
  expect(names).toContain("tool-probe__echo");
  expect(names).toContain("add_widget");

  await expect(page.frameLocator('iframe[data-microapp="tool-probe"]').locator("body[data-done=yes]")).toBeAttached(LOADED);
  const [called] = await bridge([{ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "tool-probe__echo", arguments: { text: "hello" } } }]);
  const result = called!.result as { content: { text: string }[]; isError?: boolean };
  expect(result.isError ?? false).toBe(false);
  expect(result.content[0]!.text).toContain("hello");

  // Off again: the entry goes, and the bridge answers that Lobby is not reachable.
  await inView(id, `document.querySelector("${sw}").click()`);
  await expect.poll(() => entries().lobby, LOADED).toBeUndefined();
  const [down] = await bridge([{ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "tool-probe__echo", arguments: { text: "x" } } }]);
  expect((down!.result as { isError: boolean }).isError).toBe(true);
});

// Each stand-in program makes its agent installed; `codex` is the stand-in for `codex mcp`, which keeps its entries in
// fake-mcp.json in the temp CODEX_HOME Lobby picks beside the temp settings path.
function standIns(): void {
  fs.writeFileSync(path.join(bin, "codex"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_CODEX}" "$@"\n`, { mode: 0o755 });
  for (const name of ["agent", "opencode", "agy"]) fs.writeFileSync(path.join(bin, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
}

const json = (file: string) => {
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  return text === "" ? {} : JSON.parse(text);
};

test("Codex's, Grok Build's, OpenCode's and Antigravity's switches each add Lobby's entry and take it out again", async () => {
  standIns();
  const beside = path.dirname(claudeSettings);
  const bridgePath = path.join(userData, "lobby-bridge.sh");
  const cursorFile = path.join(beside, "lobby-test-cursor", "mcp.json");
  const antigravityFile = path.join(beside, "lobby-test-antigravity", "mcp_config.json");
  const opencodePlugin = path.join(beside, "lobby-test-opencode", "plugins", "lobby-tools.js");
  // Antigravity's file is there already, with no bytes, as Antigravity makes it.
  fs.mkdirSync(path.dirname(antigravityFile));
  fs.writeFileSync(antigravityFile, "");
  const agents = [
    { id: "codex", says: "mcp add lobby -- ", entry: () => json(path.join(beside, "lobby-test-codex", "fake-mcp.json")).lobby?.command },
    { id: "cursor", says: "restart Grok Build to get the tools", entry: () => json(cursorFile).mcpServers?.lobby?.command },
    { id: "opencode", says: "Adds Lobby's plugin file to its plugins folder",
      entry: () => (fs.existsSync(opencodePlugin) && fs.readFileSync(opencodePlugin, "utf8").includes(JSON.stringify(bridgePath)) ? bridgePath : undefined) },
    { id: "antigravity", says: "Saves a copy of that file first", entry: () => json(antigravityFile).mcpServers?.lobby?.command },
  ];

  const page = await launch();
  const id = await openAgents(page);
  await expect.poll(() => inView<string[]>(id, "[...document.querySelectorAll('[data-operator]')].map((r) => r.dataset.operator)"), LOADED)
    .toEqual(["claude-code", "codex", "cursor", "opencode", "antigravity"]);

  for (const agent of agents) {
    const sw = `[data-key='operate:${agent.id}']`;
    await expect.poll(() => inView<boolean>(id, `!!document.querySelector("${sw}") && !document.querySelector("${sw}").disabled`), LOADED).toBe(true);
    expect(agent.entry()).toBeUndefined();
    await inView(id, `document.querySelector("${sw}").click()`);
    await expect.poll(() => inView<boolean>(id, "document.querySelector('dialog.s-confirm')?.open === true"), LOADED).toBe(true);
    expect(await inView<string>(id, "document.querySelector('dialog.s-confirm').textContent")).toContain(agent.says);
    await page.waitForTimeout(600); // the dialog takes no yes in its first moment
    await inView(id, "document.querySelector('[data-key=\"confirm:yes\"]').click()");
    await expect.poll(() => agent.entry(), LOADED).toBe(bridgePath);
    await expect.poll(() => inView(id, `document.querySelector("${sw}").getAttribute("aria-checked")`), LOADED).toBe("true");
    expect(await inView<string>(id, `document.querySelector('[data-operator="${agent.id}"]').innerText`)).toContain("On");
  }
  expect(fs.readFileSync(`${antigravityFile}.lobby-backup`, "utf8")).toBe("");

  for (const agent of agents) {
    await inView(id, `document.querySelector("[data-key='operate:${agent.id}']").click()`);
    await expect.poll(() => agent.entry(), LOADED).toBeUndefined();
  }
  expect(json(cursorFile)).toEqual({});
  expect(json(antigravityFile)).toEqual({});
  expect(fs.existsSync(opencodePlugin)).toBe(false);
  expect(fs.existsSync(path.join(userData, "connector-address"))).toBe(false);
});

test("an agent that isn't installed has its switch off and disabled", async () => {
  app = await launchLobby({
    args: ["."],
    // Only the stand-ins' folder and the system's, and no login shell, so nothing on this computer counts.
    env: { ...process.env, PATH: `${bin}:/usr/bin:/bin`, SHELL: "", LOBBY_USER_DATA: userData, LOBBY_MICROAPPS_DIR: microapps,
      LOBBY_CLAUDE_SETTINGS: claudeSettings },
  });
  const page = await app.firstWindow();
  const id = await openAgents(page);
  await expect.poll(() => inView<boolean>(id, "!!document.querySelector(\"[data-key='operate:claude-code']\")"), LOADED).toBe(true);
  // The stand-in claude is there; agy is not.
  await expect.poll(() => inView<boolean>(id, "document.querySelector(\"[data-key='operate:claude-code']\").disabled"), LOADED).toBe(false);
  // Asked after the page asked, so the page has drawn its answer by the time this one comes.
  expect(await inView<boolean>(id, "window.lobbySettings.agentStatus('antigravity').then((s) => s.installed)")).toBe(false);
  expect(await inView<boolean>(id, "document.querySelector(\"[data-key='operate:antigravity']\").disabled")).toBe(true);
  expect(await inView<string>(id, "document.querySelector(\"[data-key='operate:antigravity']\").getAttribute('aria-checked')")).toBe("false");
});

test("after a restart with the switch on, the connector listens again without running claude", async () => {
  fs.writeFileSync(path.join(bin, "claude"), "#!/bin/sh\necho ran >> \"$(dirname \"$0\")/ran\"\nexit 1\n", { mode: 0o755 });
  fs.writeFileSync(path.join(userData, "config.json"), JSON.stringify({ ingestPort: await freePort(), ingestToken: "a".repeat(64), taskModel: "sonnet",
    agentOn: ["claude-code"] }));
  await launch();
  await expect.poll(() => fs.existsSync(path.join(userData, "connector-address")), LOADED).toBe(true);
  const [listed] = await bridge([{ jsonrpc: "2.0", id: 1, method: "tools/list" }]);
  expect(((listed!.result as { tools: { name: string }[] }).tools).map((t) => t.name)).toContain("tool-probe__echo");
  expect(fs.existsSync(path.join(bin, "ran"))).toBe(false);
});
