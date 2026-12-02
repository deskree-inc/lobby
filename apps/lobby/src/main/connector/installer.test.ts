import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BRIDGE_FILE, writeBridge, writeBridgeAddress } from "./bridge";
import { claudeCodeAgentInstaller } from "./installer";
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
});
