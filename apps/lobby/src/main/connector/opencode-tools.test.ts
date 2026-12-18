import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OPENCODE_TOOLS_MARKER, opencodeToolsInstaller } from "./opencode-tools";

let root: string;
let configDir: string; // OpenCode's folder, not made yet
const bridgePath = "/made-up/Lobby support/lobby-bridge.sh";

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lobby-opencode-tools-"));
  configDir = join(root, "opencode");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const plugin = () => join(configDir, "plugins", "lobby-tools.js");
const installer = () => opencodeToolsInstaller({ configDir, bridgePath });

// What OpenCode does with the file: imports it, calls each export, and hands its settings to the config hook.
async function configured(settings: Record<string, unknown>): Promise<Record<string, unknown>> {
  const exported = await import(`${pathToFileURL(plugin()).href}?${Math.random()}`) as Record<string, () => Promise<{ config(c: unknown): Promise<void> }>>;
  for (const make of Object.values(exported)) await (await make()).config(settings);
  return settings;
}

describe("OpenCode's tools plugin", () => {
  it("install writes Lobby's own plugin file, 0600, beside the person's plugins, and remove deletes only it", async () => {
    await mkdir(join(configDir, "plugins"), { recursive: true });
    await writeFile(join(configDir, "plugins", "lobby.js"), "// the hooks' plugin\n");
    await writeFile(join(configDir, "plugins", "mine.js"), "export const Mine = async () => ({});\n");
    const lobby = installer();
    expect(await lobby.isInstalled()).toBe(false);
    await lobby.install();
    const text = await readFile(plugin(), "utf8");
    expect(text.startsWith(`${OPENCODE_TOOLS_MARKER}\n`)).toBe(true);
    expect(text).toContain(JSON.stringify(bridgePath));
    expect((await stat(plugin())).mode & 0o777).toBe(0o600);
    expect(await lobby.isInstalled()).toBe(true);
    const first = await stat(plugin());
    await lobby.install();
    expect((await stat(plugin())).ino).toBe(first.ino);

    await lobby.remove();
    expect(existsSync(plugin())).toBe(false);
    expect(await readFile(join(configDir, "plugins", "lobby.js"), "utf8")).toBe("// the hooks' plugin\n");
    expect(existsSync(join(configDir, "plugins", "mine.js"))).toBe(true);
  });

  it("with no OpenCode folder yet, install makes the plugins folder", async () => {
    await installer().install();
    expect(existsSync(plugin())).toBe(true);
  });

  it("a lobby-tools.js of someone else's is refused and left by remove", async () => {
    await mkdir(join(configDir, "plugins"), { recursive: true });
    await writeFile(plugin(), "export const X = 1;\n");
    const lobby = installer();
    expect(await lobby.isInstalled()).toBe(false);
    await expect(lobby.install()).rejects.toThrow("not Lobby's");
    await lobby.remove();
    expect(await readFile(plugin(), "utf8")).toBe("export const X = 1;\n");
  });

  it("its config hook adds a local server that runs the bridge, and keeps the person's servers and their own lobby", async () => {
    await installer().install();
    expect(await configured({})).toEqual({ mcp: { lobby: { type: "local", command: [bridgePath] } } });
    const theirs = { type: "remote", url: "https://example.invalid/mcp" };
    expect(await configured({ mcp: { other: theirs }, model: "m" })).toEqual({
      mcp: { other: theirs, lobby: { type: "local", command: [bridgePath] } }, model: "m",
    });
    const ownLobby = { type: "local", command: ["/usr/local/bin/their-lobby"] };
    expect(await configured({ mcp: { lobby: ownLobby } })).toEqual({ mcp: { lobby: ownLobby } });
  });

  it("plan names the folder, the file and the bridge, and says how to take it out", async () => {
    const lobby = installer();
    const plan = await lobby.plan();
    expect(plan.split("\n")[0]).toBe(`Lobby will add one file, its tools plugin, in ${join(configDir, "plugins")}:`);
    expect(plan).toContain(`  ${bridgePath}\n`);
    expect(existsSync(configDir)).toBe(false);
    expect(lobby.byHand).toBe(`Lobby could not take its plugin out of OpenCode. To take it out yourself, delete ${plugin()}`);
  });
});
