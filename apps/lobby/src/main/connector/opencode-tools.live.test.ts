// Opt-in live test: it runs the real, installed `opencode mcp list` against Lobby's tools plugin, in temp HOME and XDG
// folders, so nothing of the person's OpenCode is read or written. Run it only on purpose, with
// LOBBY_LIVE_OPENCODE=1 pnpm --filter lobby test opencode-tools.live. The server it lists is a tiny stand-in that
// answers initialize and tools/list, in place of Lobby's bridge.
import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { opencodeToolsInstaller } from "./opencode-tools";

let root: string;
let env: NodeJS.ProcessEnv;
let configDir: string;

// One line in, one line out, as an MCP stdio server: enough for OpenCode to call it connected.
const TINY = `#!${process.execPath}
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let at;
  while ((at = buffer.indexOf("\\n")) >= 0) {
    const message = JSON.parse(buffer.slice(0, at));
    buffer = buffer.slice(at + 1);
    if (message.id === undefined) continue;
    const result = message.method === "initialize"
      ? { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "tiny", version: "1" } }
      : message.method === "tools/list" ? { tools: [] } : {};
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }) + "\\n");
  }
});
`;

async function tiny(name: string): Promise<string> {
  const path = join(root, name);
  await writeFile(path, TINY);
  await chmod(path, 0o755);
  return path;
}

// With its standard input left open, opencode waits on it. Its first start with a plugins folder installs its plugin
// package there, which can take minutes with a slow or no network.
function mcpList(): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("opencode", ["mcp", "list"], { env, cwd: root, timeout: 240_000 }, (error, stdout) => {
      if (error) reject(new Error(`opencode mcp list failed: ${error.message}`));
      else resolve(String(stdout));
    }).stdin?.end();
  });
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lobby-live-opencode-tools-"));
  const home = join(root, "home");
  env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_CACHE_HOME: join(home, ".cache"), XDG_STATE_HOME: join(home, ".local", "state"),
  };
  configDir = join(home, ".config", "opencode");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe.skipIf(process.env.LOBBY_LIVE_OPENCODE !== "1")("OpenCode's tools plugin, live", () => {
  it("OpenCode lists Lobby's server, connected, while the plugin is there, and none once it is removed", async () => {
    const bridge = await tiny("bridge stand-in.mjs");
    const lobby = opencodeToolsInstaller({ configDir, bridgePath: bridge });
    await lobby.install();
    const listed = await mcpList();
    expect(listed).toMatch(/✓ lobby .*connected/u);
    expect(listed).toContain(bridge);
    await lobby.remove();
    expect(await mcpList()).toContain("No MCP servers configured");
  }, 600_000);

  it("a lobby server in the person's own commented settings is the one OpenCode keeps, and the file is not touched", async () => {
    const bridge = await tiny("bridge stand-in.mjs");
    const theirs = await tiny("their-lobby.mjs");
    await mkdir(configDir, { recursive: true });
    // OpenCode itself writes a $schema line into a settings file that has none, so this one has it already.
    const settings = `{\n  "$schema": "https://opencode.ai/config.json",\n  // the person's own\n  "mcp": { "lobby": { "type": "local", "command": [${JSON.stringify(theirs)}] } }\n}\n`;
    await writeFile(join(configDir, "opencode.jsonc"), settings);
    await opencodeToolsInstaller({ configDir, bridgePath: bridge }).install();
    const listed = await mcpList();
    expect(listed).toContain(theirs);
    expect(listed).not.toContain(bridge);
    expect(await readFile(join(configDir, "opencode.jsonc"), "utf8")).toBe(settings);
  }, 600_000);
});
