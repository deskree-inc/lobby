import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BRIDGE_FILE, writeBridge, writeBridgeAddress } from "./bridge";
import { claudeCodeAgentInstaller, codexAgentInstaller } from "./installer";
import { connectorTools } from "./tools";

const FAKE = join(dirname(fileURLToPath(import.meta.url)), "../../../test/fakes/claude-mcp.mjs");

let root: string;
let config: string; // the stand-in's CLAUDE_CONFIG_DIR
let support: string;
let log: string;
let bridgePath: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lobby-agent-installer-"));
  config = join(root, "config");
  support = join(root, "support dir");
  log = join(root, "fake-mcp.log");
  await mkdir(config);
  await mkdir(support);
  bridgePath = join(support, BRIDGE_FILE);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

// Built here, never a copy of the test runner's own environment, so a failing assertion prints nothing of it.
function fakeEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, CLAUDE_CONFIG_DIR: config, FAKE_MCP_LOG: log, ...extra };
}

function installer(extra: Record<string, string> = {}, program: string | null = FAKE) {
  return claudeCodeAgentInstaller({ program: async () => program, env: fakeEnv(extra), bridgePath });
}

type Run = { pid: number; args: string[]; stdin: string; env: Record<string, string>; cwd: string };
async function runs(): Promise<Run[]> {
  if (!existsSync(log)) return [];
  return (await readFile(log, "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l) as Run);
}
const adds = async () => (await runs()).filter((r) => r.args[1] === "add-json");

const claudeJson = () => join(config, ".claude.json");
async function servers(): Promise<Record<string, unknown>> {
  return (JSON.parse(await readFile(claudeJson(), "utf8")) as { mcpServers: Record<string, unknown> }).mcpServers;
}

describe("the Claude Code agent installer", () => {
  it("install adds one lobby entry at user scope whose command is the bridge's path", async () => {
    const lobby = installer();
    expect(await lobby.isInstalled()).toBe(false);
    await lobby.install();
    expect(await servers()).toEqual({ lobby: { type: "stdio", command: bridgePath, args: [] } });
    expect(await lobby.isInstalled()).toBe(true);
    const [add] = await adds();
    expect(add!.args).toEqual(["mcp", "add-json", "-s", "user", "lobby", JSON.stringify({ type: "stdio", command: bridgePath })]);
    expect(add!.stdin).toBe("");
    // Every run is in the bridge's folder, never anywhere a project entry could be keyed.
    for (const run of await runs()) expect(run.cwd).toBe(await realpath(support));
  });

  it("install twice leaves one entry and runs no second add", async () => {
    const lobby = installer();
    await lobby.install();
    await lobby.install();
    expect(Object.keys(await servers())).toEqual(["lobby"]);
    expect(await adds()).toHaveLength(1);
  });

  it("a lobby entry with another command is left as it is and install refuses", async () => {
    const text = `${JSON.stringify({ mcpServers: { lobby: { type: "stdio", command: "/usr/local/bin/other-lobby", args: ["x"] } }, other: 1 }, null, 2)}\n`;
    await writeFile(claudeJson(), text);
    const lobby = installer();
    expect(await lobby.isInstalled()).toBe(false);
    await expect(lobby.install()).rejects.toThrow(
      new Error("Claude Code already has an MCP server named lobby that is not Lobby's, so Lobby left it as it is."),
    );
    await lobby.remove();
    expect(await readFile(claudeJson(), "utf8")).toBe(text);
    expect(await adds()).toHaveLength(0);
    expect((await runs()).some((r) => r.args[1] === "remove")).toBe(false);
  });

  it("remove takes out Lobby's entry and leaves every other entry as it was", async () => {
    const others = { alpha: { type: "stdio", command: "/usr/bin/true", args: ["a"] }, beta: { type: "http", url: "http://127.0.0.1:1/x" } };
    await writeFile(claudeJson(), JSON.stringify({ mcpServers: others, keep: { nested: [1, 2] } }));
    const lobby = installer();
    await lobby.install();
    expect(await servers()).toEqual({ ...others, lobby: { type: "stdio", command: bridgePath, args: [] } });
    await lobby.remove();
    expect(await lobby.isInstalled()).toBe(false);
    const root = JSON.parse(await readFile(claudeJson(), "utf8"));
    expect(root).toEqual({ mcpServers: others, keep: { nested: [1, 2] } });
    const removes = (await runs()).filter((r) => r.args[1] === "remove");
    expect(removes.map((r) => r.args)).toEqual([["mcp", "remove", "-s", "user", "lobby"]]);
    // A second remove finds nothing of Lobby's and runs no remove.
    await lobby.remove();
    expect((await runs()).filter((r) => r.args[1] === "remove")).toHaveLength(1);
  });

  it("remove leaves a lobby entry with another command alone", async () => {
    const text = JSON.stringify({ mcpServers: { lobby: { type: "stdio", command: `${bridgePath}.other` } } });
    await writeFile(claudeJson(), text);
    await installer().remove();
    expect(await readFile(claudeJson(), "utf8")).toBe(text);
    expect((await runs()).some((r) => r.args[1] === "remove")).toBe(false);
  });

  it("plan names exactly the command line install then runs", async () => {
    const lobby = installer();
    const plan = await lobby.plan();
    const entry = JSON.stringify({ type: "stdio", command: bridgePath });
    // The entry holds a space and quotes, so the plan shows it in single quotes.
    const line = `${FAKE} mcp add-json -s user lobby '${entry}'`;
    expect(plan).toContain(`\n  ${line}\n`);
    expect(plan).toContain(`with this entry:\n\n  ${entry}\n`);
    // plan runs nothing.
    expect(await runs()).toHaveLength(0);
    await lobby.install();
    const [add] = await adds();
    expect(add!.args).toEqual(["mcp", "add-json", "-s", "user", "lobby", entry]);
    expect(add!.stdin).toBe("");
  });

  it("no secret and no port is in any argument, in the standard input or in the entry", async () => {
    // Made-up values, never a real token.
    const token = "c0ffee".repeat(10) + "abcd";
    const port = 47_613;
    await writeBridge(support, connectorTools());
    await writeBridgeAddress(support, `http://127.0.0.1:${port}/mcp/${token}`);
    const lobby = installer();
    await lobby.plan();
    await lobby.install();
    await lobby.isInstalled();
    const all = await runs();
    expect(all.length).toBeGreaterThan(0);
    for (const run of all) {
      const seen = [...run.args, run.stdin, ...Object.values(run.env), run.cwd].join("\n");
      expect(seen).not.toContain(token);
      expect(seen).not.toContain(String(port));
      expect(seen).not.toContain("connector-address");
    }
    const stored = JSON.stringify(await servers());
    expect(stored).not.toContain(token);
    expect(stored).not.toContain(String(port));
    expect((await lobby.plan())).not.toContain(token);
  });

  it("a program that is not found gives one plain sentence", async () => {
    const lobby = installer({}, null);
    const sentence = "Lobby could not find Claude Code's claude program.";
    for (const call of [() => lobby.plan(), () => lobby.install(), () => lobby.remove(), () => lobby.isInstalled()]) {
      await expect(call()).rejects.toThrow(new Error(sentence));
    }
    // A failed add names the action and none of the program's own output.
    const failing = installer({ FAKE_MCP_FAIL: "1" });
    const error = await failing.install().then(() => undefined, (e: unknown) => e as Error);
    expect(error?.message).toBe("Claude Code's claude program could not add Lobby's entry.");
    expect(error?.message).not.toContain("fake");
    // A program that is not the right one: its lookup fails, and the error says so plainly.
    const wrong = installer({}, "/usr/bin/false");
    await expect(wrong.isInstalled()).rejects.toThrow(new Error("Claude Code's claude program could not look up Lobby's entry."));
  });

  it("a run that takes longer than the limit is stopped and reported", async () => {
    const lobby = installer({ FAKE_MCP_HANG: "1" });
    const started = Date.now();
    await expect(lobby.isInstalled()).rejects.toThrow(new Error("Claude Code's claude program did not answer within 10 seconds."));
    expect(Date.now() - started).toBeGreaterThanOrEqual(9_000);
    const [run] = await runs();
    expect(() => process.kill(run!.pid, 0)).toThrow();
    await expect(lobby.install()).rejects.toThrow(new Error("Claude Code's claude program did not answer within 10 seconds."));
    expect(await adds()).toHaveLength(0);
  }, 40_000);

  it("plan's command line, split by a POSIX shell, gives exactly the arguments install runs", async () => {
    // A folder like "Application Support", with a quote, double quotes and a dollar sign as well.
    const odd = join(root, `it's "Application Support" $HOME`);
    await mkdir(odd);
    const lobby = claudeCodeAgentInstaller({ program: async () => FAKE, env: fakeEnv(), bridgePath: join(odd, BRIDGE_FILE) });
    const plan = await lobby.plan();
    const lines = plan.split("\n");
    const line = lines[lines.indexOf("") + 1]!.trim();
    // The shell only prints the words it reads, one per NUL, with an empty environment.
    const words = await new Promise<string[]>((resolve, reject) => {
      execFile("/bin/sh", ["-c", `printf '%s\\0' ${line}`], { env: {} }, (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout.split("\0").slice(0, -1));
      });
    });
    await lobby.install();
    const [add] = await adds();
    expect(words).toEqual([FAKE, ...add!.args]);
    expect(words.at(-1)).toBe(JSON.stringify({ type: "stdio", command: join(odd, BRIDGE_FILE) }));
  });

  it("names the command that takes its entry out by hand", () => {
    expect(installer().byHand).toBe("Lobby could not take its entry out of Claude Code. To take it out yourself, run: claude mcp remove -s user lobby");
  });
});

describe("the Codex agent installer", () => {
  const CODEX = join(dirname(fileURLToPath(import.meta.url)), "../../../test/fakes/codex-mcp.mjs");
  let codexHome: string;

  beforeEach(async () => {
    codexHome = join(root, "codex home");
    await mkdir(codexHome);
  });

  function codex(extra: Record<string, string> = {}, program: string | null = CODEX, bridge = bridgePath) {
    return codexAgentInstaller({
      program: async () => program,
      env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, CODEX_HOME: codexHome, FAKE_MCP_LOG: log, ...extra },
      bridgePath: bridge,
    });
  }

  const codexServers = async (): Promise<Record<string, unknown>> =>
    existsSync(join(codexHome, "fake-mcp.json")) ? JSON.parse(await readFile(join(codexHome, "fake-mcp.json"), "utf8")) : {};
  const ran = async (command: string) => (await runs()).filter((r) => r.args[1] === command);

  it("install looks first, then adds one lobby entry that runs only the bridge; a second install adds nothing", async () => {
    const lobby = codex();
    expect(await lobby.isInstalled()).toBe(false);
    await lobby.install();
    expect(await codexServers()).toEqual({ lobby: { command: bridgePath, args: [] } });
    expect(await lobby.isInstalled()).toBe(true);
    await lobby.install();
    expect((await ran("add")).map((r) => r.args)).toEqual([["mcp", "add", "lobby", "--", bridgePath]]);
    expect((await runs()).map((r) => r.args.slice(0, 2))).toEqual([
      ["mcp", "get"], ["mcp", "get"], ["mcp", "add"], ["mcp", "get"], ["mcp", "get"],
    ]);
    for (const run of await runs()) {
      expect(run.cwd).toBe(await realpath(support));
      expect(run.env.CODEX_HOME).toBe(codexHome);
    }
  });

  it("a lobby entry of someone else's is refused, never overwritten, and remove leaves it", async () => {
    await writeFile(join(codexHome, "fake-mcp.json"), JSON.stringify({ lobby: { command: "/usr/local/bin/other-lobby", args: [] } }));
    const lobby = codex();
    expect(await lobby.isInstalled()).toBe(false);
    await expect(lobby.install()).rejects.toThrow(
      new Error("Codex already has an MCP server named lobby that is not Lobby's, so Lobby left it as it is."),
    );
    await lobby.remove();
    expect(await codexServers()).toEqual({ lobby: { command: "/usr/local/bin/other-lobby", args: [] } });
    expect(await ran("add")).toHaveLength(0);
    expect(await ran("remove")).toHaveLength(0);
  });

  it("the bridge with arguments is not Lobby's entry", async () => {
    await writeFile(join(codexHome, "fake-mcp.json"), JSON.stringify({ lobby: { command: bridgePath, args: ["--x"] } }));
    expect(await codex().isInstalled()).toBe(false);
    await expect(codex().install()).rejects.toThrow("not Lobby's");
  });

  it("remove takes out only Lobby's entry, and a second remove runs nothing", async () => {
    const other = { command: "/bin/cat", args: ["-u"] };
    await writeFile(join(codexHome, "fake-mcp.json"), JSON.stringify({ other }));
    const lobby = codex();
    await lobby.install();
    await lobby.remove();
    expect(await codexServers()).toEqual({ other });
    expect((await ran("remove")).map((r) => r.args)).toEqual([["mcp", "remove", "lobby"]]);
    await lobby.remove();
    expect(await ran("remove")).toHaveLength(1);
  });

  it("plan names the command line install runs, which a POSIX shell splits into the same arguments", async () => {
    const odd = join(root, `it's "Application Support" $HOME`);
    await mkdir(odd);
    const bridge = join(odd, BRIDGE_FILE);
    const lobby = codex({}, CODEX, bridge);
    const plan = await lobby.plan();
    expect(plan.split("\n")[0]).toBe("Lobby will run Codex's own command:");
    expect(plan).toContain(`that runs only this script:\n\n  ${bridge}\n`);
    expect(await runs()).toHaveLength(0);
    const line = plan.split("\n")[2]!.trim();
    const words = await new Promise<string[]>((resolve, reject) => {
      execFile("/bin/sh", ["-c", `printf '%s\\0' ${line}`], { env: {} }, (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout.split("\0").slice(0, -1));
      });
    });
    await lobby.install();
    const [add] = await ran("add");
    expect(words).toEqual([CODEX, ...add!.args]);
  });

  it("failures are one plain sentence each, with none of the program's output", async () => {
    const missing = codex({}, null);
    for (const call of [() => missing.plan(), () => missing.install(), () => missing.remove(), () => missing.isInstalled()]) {
      await expect(call()).rejects.toThrow(new Error("Lobby could not find Codex's codex program."));
    }
    const error = await codex({ FAKE_MCP_FAIL: "1" }).install().then(() => undefined, (e: unknown) => e as Error);
    expect(error?.message).toBe("Codex's codex program could not add Lobby's entry.");
    await codex().install();
    await expect(codex({ FAKE_MCP_FAIL: "1" }).remove()).rejects.toThrow(new Error("Codex's codex program could not remove Lobby's entry."));
    await expect(codex({}, "/usr/bin/false").isInstalled()).rejects.toThrow(new Error("Codex's codex program could not look up Lobby's entry."));
    expect(codex().byHand).toBe("Lobby could not take its entry out of Codex. To take it out yourself, run: codex mcp remove lobby");
  });

  it("no secret and no port is in any argument or in the entry", async () => {
    const token = "c0ffee".repeat(10) + "abcd";
    const port = 47_613;
    await writeBridge(support, connectorTools());
    await writeBridgeAddress(support, `http://127.0.0.1:${port}/mcp/${token}`);
    const lobby = codex();
    await lobby.install();
    for (const run of await runs()) {
      const seen = [...run.args, run.stdin, ...Object.values(run.env), run.cwd].join("\n");
      expect(seen).not.toContain(token);
      expect(seen).not.toContain(String(port));
    }
    expect(JSON.stringify(await codexServers())).not.toContain(token);
  });
});
