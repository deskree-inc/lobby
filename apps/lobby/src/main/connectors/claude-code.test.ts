import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startConnectorServer, type ConnectorServer } from "../connector/server";
import type { Microapp } from "../microapps/manifest";
import type { MicroappRegistry } from "../microapps/registry";
import { createToolRegistry } from "../microapps/tools";
import { PermissionBroker } from "../permissions/broker";
import { startPermissionEndpoint, type PermissionEndpoint } from "../permissions/mcp-endpoint";
import { CLAUDE_ISOLATION_FLAGS, claudeCodeConnector, failureOf } from "./claude-code";
import { describeConnectorContract } from "./contract";
import { resolveProgram } from "./resolve-program";
import type { ConnectorSession, PermissionAsk, SessionRequest, TaskEvent, TaskHandle } from "./types";

const FAKE = join(dirname(fileURLToPath(import.meta.url)), "../../../test/fakes/fake-claude.mjs");
const FIXTURE_SESSION_ID = "00000000-0000-4000-8000-000000000001";
const TIMEOUT = 20_000;
const FAKE_VARS = ["FAKE_SCENARIO", "FAKE_ARGS_OUT", "FAKE_ENV_OUT", "FAKE_STDIN_OUT", "FAKE_TOOL", "FAKE_VERSION", "FAKE_LEAK", "FAKE_SPLIT", "FAKE_FAILED", "FAKE_SIGNED_IN"] as const;

let endpoint: PermissionEndpoint;
beforeAll(async () => {
  endpoint = await startPermissionEndpoint(new PermissionBroker());
});
afterAll(async () => {
  await endpoint.close();
});

describeConnectorContract("claude-code", () =>
  claudeCodeConnector({ program: FAKE, endpoint, model: () => "test-model" }));

// Per test: a temp working folder, a temp folder for the fake's records, and the fake's variables restored after.
let cwd: string;
let scratch: string;
let saved: Partial<Record<(typeof FAKE_VARS)[number], string>>;
let sessions: ConnectorSession[];

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "lobby-claude-cwd-"));
  scratch = await mkdtemp(join(tmpdir(), "lobby-claude-scratch-"));
  saved = {};
  for (const key of FAKE_VARS) saved[key] = process.env[key];
  sessions = [];
});

afterEach(async () => {
  for (const s of sessions) await s.close();
  for (const key of FAKE_VARS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  await rm(cwd, { recursive: true, force: true });
  await rm(scratch, { recursive: true, force: true });
});

// Extra folders: each a real path in its own temp folder, as forTask hands it over.
const picked: string[] = [];
afterEach(async () => {
  for (const path of picked.splice(0)) await rm(path, { recursive: true, force: true });
});

async function pick(): Promise<string> {
  const path = await realpath(await mkdtemp(join(tmpdir(), "lobby-claude-extra-")));
  picked.push(path);
  return path;
}

function fake(scenario: string, extra: Partial<Record<(typeof FAKE_VARS)[number], string>> = {}) {
  process.env.FAKE_SCENARIO = scenario;
  process.env.FAKE_ARGS_OUT = join(scratch, "args.ndjson");
  for (const [key, value] of Object.entries(extra)) process.env[key] = value;
}

function launches(): string[][] {
  const file = join(scratch, "args.ndjson");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line).args);
}

function open(mode: SessionRequest["mode"], opts: { endpoint?: PermissionEndpoint; model?: () => string; effort?: () => string | undefined; extraFolders?: SessionRequest["extraFolders"];
  lobbyTools?: SessionRequest["lobbyTools"] } = {}) {
  const connector = claudeCodeConnector({ program: FAKE, endpoint: opts.endpoint ?? endpoint, model: opts.model ?? (() => "test-model"),
    ...(opts.effort === undefined ? {} : { effort: opts.effort }) });
  const session = connector.openSession({
    cwd, mode,
    ...(opts.extraFolders === undefined ? {} : { extraFolders: opts.extraFolders }),
    ...(opts.lobbyTools === undefined ? {} : { lobbyTools: opts.lobbyTools }),
  });
  sessions.push(session);
  return session;
}

type Run = { handle: TaskHandle; events: TaskEvent[]; asks: PermissionAsk[] };

async function run(
  session: ConnectorSession,
  onPermission: (ask: PermissionAsk, handle: TaskHandle) => Promise<{ allow: boolean }> = async () => ({ allow: true }),
  text = "make a file",
): Promise<Run> {
  const events: TaskEvent[] = [];
  const asks: PermissionAsk[] = [];
  const result: Run = { handle: undefined as unknown as TaskHandle, events, asks };
  result.handle = session.prompt(text, {
    onEvent: (e) => events.push(e),
    onPermission: (ask) => {
      asks.push(ask);
      return onPermission(ask, result.handle);
    },
  });
  await result.handle.done;
  return result;
}

const valueAfter = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

function sliceOf(args: string[], part: string[]): boolean {
  return args.some((_, i) => part.every((p, j) => args[i + j] === p));
}

describe("Sessions, Claude Code only", () => {
  it("the first prompt passes --session-id with the session's sessionId and no --resume", async () => {
    fake("allow-flow");
    const session = open("acting");
    expect(session.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(session.sessionId).not.toBe(session.id);
    await run(session);
    const [args] = launches();
    expect(valueAfter(args, "--session-id")).toBe(session.sessionId);
    expect(args).not.toContain("--resume");
  }, TIMEOUT);

  it("a second prompt passes --resume with the session_id the first run's stream reported and no --session-id", async () => {
    fake("allow-flow");
    const session = open("acting");
    const sessionId = session.sessionId;
    await run(session);
    await run(session);
    const [, second] = launches();
    expect(valueAfter(second, "--resume")).toBe(FIXTURE_SESSION_ID);
    expect(second).not.toContain("--session-id");
    expect(session.sessionId).toBe(sessionId);
  }, TIMEOUT);

  it("a prompt after a run that reported no session id launches with --session-id and the same uuid", async () => {
    fake("no-output");
    const session = open("acting");
    const first = await run(session);
    expect(first.events.at(-1)).toMatchObject({ type: "done", outcome: "failed" });
    fake("allow-flow");
    await run(session);
    const [a, b] = launches();
    expect(valueAfter(a, "--session-id")).toBe(session.sessionId);
    expect(valueAfter(b, "--session-id")).toBe(session.sessionId);
    expect(b).not.toContain("--resume");
  }, TIMEOUT);
});

describe("Connector", () => {
  it("every launch includes CLAUDE_ISOLATION_FLAGS", async () => {
    expect(CLAUDE_ISOLATION_FLAGS).toEqual(["--restricted", "--tools", "Bash,Read,Edit,Write,Glob,Grep"]);
    fake("allow-flow");
    const session = open("acting");
    await run(session);
    await run(session);
    const all = launches();
    expect(all).toHaveLength(2);
    expect(all[1]).toContain("--resume");
    for (const args of all) expect(sliceOf(args, CLAUDE_ISOLATION_FLAGS)).toBe(true);
  }, TIMEOUT);

  it("every launch carries --model from the setting", async () => {
    fake("allow-flow");
    let n = 0;
    const session = open("acting", { model: () => `model-${++n}` });
    await run(session);
    await run(session);
    const [first, second] = launches();
    expect(valueAfter(first, "--model")).toBe("model-1");
    expect(valueAfter(second, "--model")).toBe("model-2");
    expect(second).toContain("--resume");
  }, TIMEOUT);

  it("--effort carries the chosen level, and none of Claude Code's own levels means no --effort at all", async () => {
    fake("allow-flow");
    const levels: (string | undefined)[] = ["high", undefined, "--dangerous"];
    const session = open("acting", { effort: () => levels.shift() });
    await run(session);
    await run(session);
    await run(session);
    const [first, second, third] = launches();
    expect(valueAfter(first, "--effort")).toBe("high");
    expect(second).not.toContain("--effort");
    expect(third).not.toContain("--effort");
    expect(third).not.toContain("--dangerous");
  }, TIMEOUT);

  it("an acting task whose permission endpoint stops while the fake waits on it ends with outcome failed, although the stream's result is success", async () => {
    fake("allow-flow");
    const own = await startPermissionEndpoint(new PermissionBroker());
    const session = open("acting", { endpoint: own });
    const result = await run(session, async () => {
      await own.close();
      return new Promise(() => {});
    });
    expect(own.stopped()).toBe(true);
    expect(result.asks).toHaveLength(1);
    expect(result.events.at(-1)).toEqual({ type: "done", outcome: "failed", error: "Lobby's approval endpoint stopped", failure: "stopped" });
    expect(existsSync(join(cwd, "hello.txt"))).toBe(false);
  }, TIMEOUT);

  // Each as the installed program printed it (ADR 0066): a reply with a kind and a result line, then exit code 1.
  it.each([
    ["signed-out", "signed-out", "Not logged in · Please run /login"],
    ["bad-key", "signed-out", "Invalid API key · Fix external API key"],
    ["offline", "offline", "API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)"],
    ["model", "model", "There's an issue with the selected model (not-a-model-xyz). It may not exist or you may not have access to it. Run --model to pick a different model."],
  ])("a failure Claude Code explains (%s) ends with its text as the error and Lobby's word for it", async (name, failure, error) => {
    fake("failed", { FAKE_FAILED: name });
    const result = await run(open("read-only"));
    expect(result.events).toEqual([{ type: "done", outcome: "failed", error, failure }]);
  }, TIMEOUT);

  // ADR 0102: what `claude -p` does with a plan's sign-in once bare mode is its default.
  it("a task that finds no sign-in while Claude Code has one ends as login-unused, asked only through claude auth status", async () => {
    fake("failed", { FAKE_FAILED: "signed-out", FAKE_SIGNED_IN: "0" });
    const result = await run(open("read-only"));
    expect(result.events).toEqual([{ type: "done", outcome: "failed", error: "Not logged in · Please run /login", failure: "login-unused" }]);
    expect(launches()).toHaveLength(2);
    expect(launches()[1]).toEqual(["auth", "status"]);
  }, TIMEOUT);

  it("a rejected key is not asked about: claude auth status answers yes for a key it has not tried", async () => {
    fake("failed", { FAKE_FAILED: "bad-key", FAKE_SIGNED_IN: "0" });
    const result = await run(open("read-only"));
    expect(result.events.at(-1)).toMatchObject({ failure: "signed-out" });
    expect(launches()).toHaveLength(1);
  }, TIMEOUT);

  it("a cancel while claude auth status is running ends the task as cancelled at once", async () => {
    fake("failed", { FAKE_FAILED: "signed-out", FAKE_SIGNED_IN: "hangs" });
    const events: TaskEvent[] = [];
    const handle = open("read-only").prompt("made-up", { onEvent: (e) => events.push(e), onPermission: async () => ({ allow: false }) });
    await expect.poll(() => launches().length, { timeout: 10_000 }).toBe(2);
    const from = Date.now();
    await handle.cancel();
    expect(Date.now() - from).toBeLessThan(5_000);
    expect(events).toEqual([{ type: "done", outcome: "cancelled" }]);
  }, TIMEOUT);

  it("failureOf gives the kinds no fixture shows their own word, and anything else unknown", () => {
    expect(failureOf("rate_limit", "")).toBe("limit");
    expect(failureOf("billing_error", "")).toBe("billing");
    expect(failureOf("server_error", "API Error: 529 Overloaded")).toBe("service");
    expect(failureOf("invalid_request", "")).toBe("unknown");
    expect(failureOf(undefined, "")).toBe("unknown");
  });

  it("read-only mode passes the allow-list and no permission tool", async () => {
    fake("allow-flow");
    const result = await run(open("read-only"));
    const [args] = launches();
    expect(sliceOf(args, ["--allowedTools", "Read", "Glob", "Grep", "--permission-prompts", "none"])).toBe(true);
    expect(args).not.toContain("--permission-prompt-tool");
    expect(args).not.toContain("--mcp-config");
    expect(result.asks).toEqual([]);
    expect(existsSync(join(cwd, "hello.txt"))).toBe(false);
    expect(result.events.at(-1)).toEqual({ type: "done", outcome: "completed" });
  }, TIMEOUT);

  it("a read-only task cannot run a command: the fake's Bash call is denied and no command runs", async () => {
    fake("allow-flow", { FAKE_TOOL: "Bash" });
    let asked = 0;
    const result = await run(open("read-only"), async () => {
      asked++;
      return { allow: true };
    });
    const [args] = launches();
    expect(sliceOf(args, ["--allowedTools", "Read", "Glob", "Grep"])).toBe(true);
    expect(sliceOf(args, ["--permission-prompts", "none"])).toBe(true);
    expect(args).not.toContain("--permission-prompt-tool");
    expect(asked).toBe(0);
    expect(existsSync(join(cwd, "command-ran"))).toBe(false);
    expect(result.events.at(-1)).toEqual({ type: "done", outcome: "completed" });
  }, TIMEOUT);

  it("acting mode passes the permission tool and endpoint", async () => {
    fake("allow-flow");
    let configured: unknown;
    const result = await run(open("acting"), async (_ask, handle) => {
      const [args] = launches();
      configured = JSON.parse(readFileSync(valueAfter(args, "--mcp-config"), "utf8"));
      expect(configured).toEqual({ mcpServers: { lobby_perm: { type: "http", url: endpoint.urlFor(handle.id) } } });
      return { allow: true };
    });
    const [args] = launches();
    expect(valueAfter(args, "--permission-prompt-tool")).toBe("mcp__lobby_perm__approve");
    expect(args).not.toContain("--allowedTools");
    expect(args).not.toContain("--permission-prompts");
    expect(configured).toBeDefined();
    expect(result.asks).toHaveLength(1);
    expect(existsSync(join(cwd, "hello.txt"))).toBe(true);
  }, TIMEOUT);

  it("no --add-dir is passed unless the session has extra folders", async () => {
    fake("allow-flow");
    const acting = open("acting");
    await run(acting);
    await run(acting);
    await run(open("read-only"));
    const all = launches();
    expect(all).toHaveLength(3);
    for (const args of all) expect(args.some((a) => a.startsWith("--add"))).toBe(false);

    const folder = await pick();
    await run(open("read-only", { extraFolders: [{ path: folder, write: false }] }));
    const withFolder = launches()[3];
    expect(withFolder.filter((a) => a.startsWith("--add"))).toEqual(["--add-dir"]);
    expect(valueAfter(withFolder, "--add-dir")).toBe(folder);
  }, TIMEOUT);

  it("a session with no extra folders starts exactly as before", async () => {
    fake("allow-flow");
    for (const extraFolders of [undefined, []]) {
      await run(open("read-only", { extraFolders }));
      await run(open("acting", { extraFolders }));
    }
    const base = ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--strict-mcp-config", "--model", "test-model",
      "--restricted", "--tools", "Bash,Read,Edit,Write,Glob,Grep"];
    const readOnly = [...base, "--allowedTools", "Read", "Glob", "Grep", "--permission-prompts", "none", "--session-id", expect.any(String)];
    const acting = [
      ...base, "--mcp-config", expect.any(String), "--permission-prompt-tool", "mcp__lobby_perm__approve", "--session-id", expect.any(String),
    ];
    expect(launches()).toEqual([readOnly, acting, readOnly, acting]);
  }, TIMEOUT);

  it("a granted folder swapped for a link before the launch is not added", async () => {
    fake("allow-flow");
    const swapped = await pick();
    const kept = await pick();
    const elsewhere = await pick();
    const session = open("read-only", { extraFolders: [{ path: swapped, write: false }, { path: kept, write: false }] });
    await rm(swapped, { recursive: true });
    await symlink(elsewhere, swapped);
    const result = await run(session);
    expect(result.events.at(-1)).toEqual({ type: "done", outcome: "completed" });
    const [args] = launches();
    expect(args.filter((a) => a === "--add-dir")).toHaveLength(1);
    expect(valueAfter(args, "--add-dir")).toBe(kept);
    expect(args).not.toContain(swapped);
    expect(args).not.toContain(elsewhere);
  }, TIMEOUT);

  it("the child's environment keeps HOME, PATH and USER", async () => {
    const envOut = join(scratch, "env.json");
    fake("allow-flow", { FAKE_ENV_OUT: envOut });
    await run(open("acting"));
    const names: string[] = JSON.parse(readFileSync(envOut, "utf8"));
    expect(names).toEqual(expect.arrayContaining(["HOME", "PATH", "USER"]));
    const own = new Set(Object.keys(process.env));
    expect(names.filter((n) => !own.has(n))).toEqual([]);
    const [args] = launches();
    expect(args.filter((a) => a.startsWith("--") && /key|token/i.test(a))).toEqual([]);
  }, TIMEOUT);

  it("the permission address never appears in the child's arguments", async () => {
    fake("allow-flow");
    const session = open("acting");
    const first = await run(session);
    const second = await run(session);
    const urls = [endpoint.urlFor(first.handle.id), endpoint.urlFor(second.handle.id)];
    const token = (url: string) => url.split("/").at(-1) ?? "";
    const all = launches();
    expect(all).toHaveLength(2);
    for (const arg of all.flat()) {
      expect(arg.includes("127.0.0.1")).toBe(false);
      for (const url of urls) {
        expect(arg.includes(url)).toBe(false);
        expect(arg.includes(token(url))).toBe(false);
      }
    }
  }, TIMEOUT);

  it("the prompt is written to the child's stdin and never appears in its arguments", async () => {
    const stdinOut = join(scratch, "stdin.ndjson");
    fake("allow-flow", { FAKE_STDIN_OUT: stdinOut });
    const session = open("acting");
    const texts = ["Create hello.txt with the word hi", "Now say which file you made"];
    await run(session, undefined, texts[0]);
    const second = await run(session, undefined, texts[1]);
    expect(second.events.at(-1)).toEqual({ type: "done", outcome: "completed" });
    const received = readFileSync(stdinOut, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
    expect(received).toEqual(texts);
    const all = launches();
    expect(all).toHaveLength(2);
    for (const args of all) {
      expect(args[0]).toBe("-p");
      expect(args[1]).toBe("--output-format");
      for (const text of texts) expect(args.some((a) => a.includes(text))).toBe(false);
    }
  }, TIMEOUT);

  it("a prompt that looks like a flag (--dangerously-skip-permissions) is sent as text, not as an argument", async () => {
    const stdinOut = join(scratch, "stdin.ndjson");
    fake("allow-flow", { FAKE_STDIN_OUT: stdinOut });
    let asked = 0;
    const result = await run(open("acting"), async () => {
      asked++;
      return { allow: false };
    }, "--dangerously-skip-permissions");
    expect(readFileSync(stdinOut, "utf8")).toBe(JSON.stringify("--dangerously-skip-permissions") + "\n");
    const [args] = launches();
    expect(args).not.toContain("--dangerously-skip-permissions");
    expect(args.filter((a) => a.startsWith("--dangerously"))).toEqual([]);
    // The approval prompt still decides: the fake asked, the answer was deny, and nothing was written.
    expect(asked).toBe(1);
    expect(existsSync(join(cwd, "hello.txt"))).toBe(false);
    expect(result.events.at(-1)).toEqual({ type: "done", outcome: "completed" });
  }, TIMEOUT);

  it("the config file has mode 0600 and is gone when the task ends", async () => {
    fake("allow-flow");
    let file = "";
    let fileMode = 0;
    let folderMode = 0;
    const result = await run(open("acting"), async () => {
      const [args] = launches();
      file = valueAfter(args, "--mcp-config");
      fileMode = statSync(file).mode & 0o777;
      folderMode = statSync(dirname(file)).mode & 0o777;
      return { allow: true };
    });
    expect(fileMode).toBe(0o600);
    expect(folderMode).toBe(0o700);
    expect(existsSync(file)).toBe(false);
    expect(existsSync(dirname(file))).toBe(false);
    expect(result.events.at(-1)).toEqual({ type: "done", outcome: "completed" });
  }, TIMEOUT);

  it("the summary of an ask carries the file path for an edit and the command line for a command", async () => {
    fake("allow-flow");
    const edit = await run(open("acting"));
    expect(edit.asks.map((a) => [a.toolName, a.summary])).toEqual([["Write", "hello.txt"]]);
    fake("allow-flow", { FAKE_TOOL: "Bash" });
    const command = await run(open("acting"));
    expect(command.asks.map((a) => [a.toolName, a.summary])).toEqual([["Bash", "touch command-ran"]]);
    expect(existsSync(join(cwd, "command-ran"))).toBe(true);
  }, TIMEOUT);

  it("available reports a missing program", async () => {
    const connector = claudeCodeConnector({ program: join(scratch, "no-such-claude"), endpoint, model: () => "test-model" });
    expect(await connector.available()).toEqual({ installed: false, reason: "Claude Code is not installed" });
  }, TIMEOUT);

  it("a too-old version", async () => {
    fake("allow-flow", { FAKE_VERSION: "2.1.301 (Claude Code)" });
    const connector = claudeCodeConnector({ program: FAKE, endpoint, model: () => "test-model" });
    expect(await connector.available()).toEqual({
      installed: true, version: "2.1.301", reason: "Claude Code 2.1.302 or later is needed",
    });
    expect(launches()).toEqual([["--version"]]);
    process.env.FAKE_VERSION = "2.1.333 (Claude Code)";
    expect(await connector.available()).toEqual({ installed: true, version: "2.1.333" });
  }, TIMEOUT);
});

// A scope address nothing answers at, for the tests that only check where it goes.
const madeUpScope = () => ({ url: `http://127.0.0.1:9/mcp/${randomBytes(32).toString("hex")}` });

describe("Text as it is written (ADR 0060)", () => {
  const FIRST = "I'll read note.txt now.";
  const SECOND = "The note says the kettle is on the second shelf.";
  const texts = (events: TaskEvent[]) => events.flatMap((e) => (e.type === "text" ? [e] : []));
  const said = (events: TaskEvent[], message: number) => texts(events).filter((e) => e.message === message).map((e) => e.text).join("");

  it("each piece of a message's text is sent as it arrives, and the finished message is not sent again", async () => {
    fake("partial");
    const { events } = await run(open("read-only"));
    expect(texts(events).map((e) => e.text)).toEqual(["I'll read note.txt", " now.", "The note says the kettle is", " on the second shelf."]);
    expect(said(events, 0)).toBe(FIRST);
    expect(said(events, 1)).toBe(SECOND);
  }, TIMEOUT);

  it("what is written after a tool is used carries a higher message number, and the tool's events come between", async () => {
    fake("partial");
    const { events } = await run(open("read-only"));
    expect(events.map((e) => (e.type === "text" ? `text ${e.message}` : e.type === "tool" ? `${e.name} ${e.status}` : e.type))).toEqual([
      "text 0", "text 0", "Read started", "Read completed", "text 1", "text 1", "done",
    ]);
  }, TIMEOUT);

  it("a message that came with no pieces is sent whole, with its number", async () => {
    fake("whole");
    const { events } = await run(open("read-only"));
    expect(texts(events)).toEqual([{ type: "text", text: FIRST, message: 0 }, { type: "text", text: SECOND, message: 1 }]);
  }, TIMEOUT);

  it("no event holds a piece of a tool's input", async () => {
    fake("partial");
    const { events } = await run(open("read-only"));
    expect(JSON.stringify(events)).not.toContain("scrubbed");
  }, TIMEOUT);
});

describe("Lobby's tools in a task", () => {
  it("a session the person opens gets a scope in its 0600 file and the address is on no command line", async () => {
    fake("allow-flow");
    const scope = madeUpScope();
    let file = "";
    let fileMode = 0;
    let configured: unknown;
    let approval = "";
    const result = await run(open("acting", { lobbyTools: scope }), async (_ask, handle) => {
      const [args] = launches();
      file = valueAfter(args, "--mcp-config");
      fileMode = statSync(file).mode & 0o777;
      configured = JSON.parse(readFileSync(file, "utf8"));
      approval = endpoint.urlFor(handle.id);
      return { allow: true };
    });
    expect(fileMode).toBe(0o600);
    expect(configured).toEqual({ mcpServers: { lobby_perm: { type: "http", url: approval }, lobby: { type: "http", url: scope.url } } });
    expect(existsSync(file)).toBe(false);
    expect(existsSync(dirname(file))).toBe(false);
    const [args] = launches();
    expect(valueAfter(args, "--permission-prompt-tool")).toBe("mcp__lobby_perm__approve");
    for (const arg of args) {
      expect(arg.includes("127.0.0.1")).toBe(false);
      expect(arg.includes(scope.url.split("/").at(-1)!)).toBe(false);
      expect(arg.includes("mcp__lobby__")).toBe(false);
    }
    expect(result.events.at(-1)).toEqual({ type: "done", outcome: "completed" });
  }, TIMEOUT);

  it("a call to a microapp tool from a task waits for the person's answer", async () => {
    fake("allow-flow", { FAKE_TOOL: "mcp__lobby__weather__show" });
    const runs: string[] = [];
    const server = await toolServer(runs);
    try {
      const spec = { board: false, microapps: [{ id: "weather", tools: ["show"] }] };
      let before = -1;
      const allowed = await run(open("read-only", { lobbyTools: { url: server.scopeFor(spec).url } }), async () => {
        await new Promise((r) => setTimeout(r, 300));
        before = runs.length;
        return { allow: true };
      });
      expect(allowed.asks.map((a) => a.toolName)).toEqual(["mcp__lobby__weather__show"]);
      expect(before).toBe(0);
      expect(runs).toEqual(["weather/show"]);
      expect(allowed.events.at(-1)).toEqual({ type: "done", outcome: "completed" });

      const denied = await run(open("read-only", { lobbyTools: { url: server.scopeFor(spec).url } }), async () => ({ allow: false }));
      expect(denied.asks.map((a) => a.toolName)).toEqual(["mcp__lobby__weather__show"]);
      expect(runs).toEqual(["weather/show"]);
      expect(denied.events.at(-1)).toEqual({ type: "done", outcome: "completed" });
    } finally {
      await server.close();
    }
  }, TIMEOUT);

  it("a read-only task with Lobby's tools still cannot run a command, and the person is not asked", async () => {
    fake("allow-flow", { FAKE_TOOL: "Bash" });
    let asked = 0;
    const result = await run(open("read-only", { lobbyTools: madeUpScope() }), async () => {
      asked++;
      return { allow: true };
    });
    const [args] = launches();
    expect(sliceOf(args, ["--allowedTools", "Read", "Glob", "Grep", "--mcp-config"])).toBe(true);
    expect(valueAfter(args, "--permission-prompt-tool")).toBe("mcp__lobby_perm__approve");
    expect(args).not.toContain("--permission-prompts");
    expect(asked).toBe(0);
    expect(existsSync(join(cwd, "command-ran"))).toBe(false);
    expect(result.events.at(-1)).toEqual({ type: "done", outcome: "completed" });
  }, TIMEOUT);
});

// Every piece of a token of the given size, none of which may be left in an error's text.
const piecesOf = (token: string, size = 16) => Array.from({ length: token.length - size + 1 }, (_, i) => token.slice(i, i + size));

describe("Addresses in an error's text", () => {
  // The fake writes the address, then x characters, then its own 25-character line, and the error keeps the last
  // 2,000 characters of that: with 1,942 x's the cut falls 32 characters before the address ends, inside its token.
  it("an address whose token sits across the cut of a long stderr leaves no 16-character piece of it in the error", async () => {
    const scope = madeUpScope();
    fake("exit-nonzero", { FAKE_LEAK: "lobby:1942" });
    const leaked = await run(open("read-only", { lobbyTools: scope }));
    const scopeError = leaked.events.at(-1);
    expect(scopeError).toMatchObject({ type: "done", outcome: "failed" });
    const scopeText = (scopeError as { error: string }).error;
    expect(scopeText).toContain("<tools address>");
    for (const piece of piecesOf(scope.url.split("/").at(-1)!)) expect(scopeText).not.toContain(piece);

    fake("exit-nonzero", { FAKE_LEAK: "lobby_perm:1942" });
    const approval = await run(open("acting"));
    const approvalText = (approval.events.at(-1) as { error: string }).error;
    expect(approvalText).toContain("<approval address>");
    for (const piece of piecesOf(endpoint.urlFor(approval.handle.id).split("/").at(-1)!)) expect(approvalText).not.toContain(piece);
  }, TIMEOUT);

  // The connector keeps the last 4,000 characters of stderr while it collects. The fake writes its own line, the
  // address, then 3,968 line breaks or spaces: the collection cut falls 32 characters before the address ends, and
  // the trailing blanks are trimmed away, so what is left of the token would lead the error.
  it("a token across the cut made while stderr is collected leaves no 16-character piece of it in the error", async () => {
    for (const pad of ["nl", "sp"]) {
      const scope = madeUpScope();
      fake("exit-nonzero", { FAKE_LEAK: `lobby:3968:${pad}` });
      const leaked = await run(open("read-only", { lobbyTools: scope }));
      expect(leaked.events.at(-1)).toMatchObject({ type: "done", outcome: "failed" });
      const text = (leaked.events.at(-1) as { error: string }).error;
      for (const piece of piecesOf(scope.url.split("/").at(-1)!)) expect(text).not.toContain(piece);
    }
  }, TIMEOUT);

  it("a token split by a line break or a space, with or without a cut, leaves no 8-character piece of it in the error", async () => {
    const cases: { leak: string; split?: string; gone?: [number, number] }[] = [
      // No cut: a line break or a space splits the token, into 24 and 40 characters or into 60 and 4.
      { leak: "0", split: "24:nl" }, { leak: "0", split: "24:sp" }, { leak: "0", split: "60:sp" },
      // Cut while collected, 32 characters before the address ends: blanks after it, the token split before the cut.
      { leak: "3968:nl", split: "24:nl" }, { leak: "3968:sp", split: "24:sp" },
      // Cut 5 characters before the end of a whole token, and inside the first piece of a token split 8 from its end.
      { leak: "3995:sp", gone: [59, 64] }, { leak: "3986:sp", split: "56:sp", gone: [51, 56] },
    ];
    for (const { leak, split, gone } of cases) {
      const scope = madeUpScope();
      const token = scope.url.split("/").at(-1)!;
      fake("exit-nonzero", { FAKE_LEAK: `lobby:${leak}`, ...(split === undefined ? {} : { FAKE_SPLIT: split }) });
      if (split === undefined) delete process.env.FAKE_SPLIT;
      const leaked = await run(open("read-only", { lobbyTools: scope }));
      expect(leaked.events.at(-1)).toMatchObject({ type: "done", outcome: "failed" });
      const text = (leaked.events.at(-1) as { error: string }).error;
      for (const piece of piecesOf(token, 8)) expect(text, `${leak} ${split}`).not.toContain(piece);
      if (gone) expect(text, `${leak} ${split}`).not.toContain(token.slice(...gone));
    }
  }, TIMEOUT);
});

// A real connector server whose one made-up microapp, weather, lists the tool show, run by a stand-in runner that
// records each call. A clash on the free port picks another.
async function toolServer(runs: string[]): Promise<ConnectorServer> {
  const weather: Microapp = { id: "weather", name: "Made-up weather", version: "1.0.0", description: "", page: "index.html", permissions: [],
    tools: [{ name: "show", description: "Made-up show.", inputSchema: { type: "object", properties: {} } }], dir: "microapps/weather" };
  const registry: MicroappRegistry = { list: () => [weather], get: (id) => (id === "weather" ? weather : undefined) };
  const tools = createToolRegistry({ registry, mayUse: () => false, maxResultBytes: 1024, timeoutMs: 5000,
    runner: { run: async (id, name) => { runs.push(`${id}/${name}`); return "done"; } } });
  const commands = { run: async () => ({ ok: true as const, value: null }), onBoardChange: () => () => {} };
  for (let tries = 1; ; tries++) {
    const port = await new Promise<number>((resolve, reject) => {
      const probe = createServer();
      probe.once("error", reject);
      probe.listen(0, "127.0.0.1", () => {
        const { port: free } = probe.address() as { port: number };
        probe.close(() => resolve(free));
      });
    });
    try {
      return await startConnectorServer({ commands, port, token: randomBytes(32).toString("hex"), microapps: { registry, tools, outside: () => false } });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE" || tries >= 5) throw error;
    }
  }
}

describe("Program lookup", () => {
  function script(dir: string, name: string, body: string): string {
    const file = join(dir, name);
    writeFileSync(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, 0o755);
    return file;
  }

  it("finds a program on PATH", async () => {
    const empty = await mkdtemp(join(tmpdir(), "lobby-path-empty-"));
    const bin = await mkdtemp(join(tmpdir(), "lobby-path-bin-"));
    try {
      const program = script(bin, "lobby-test-tool", "exit 0");
      writeFileSync(join(empty, "lobby-test-tool"), "not executable\n");
      expect(await resolveProgram("lobby-test-tool", { PATH: `${empty}:${bin}` })).toBe(program);
    } finally {
      await rm(empty, { recursive: true, force: true });
      await rm(bin, { recursive: true, force: true });
    }
  });

  it("finds a program that is only on the login shell's path", async () => {
    const dir = await mkdtemp(join(tmpdir(), "lobby-shell-"));
    try {
      const program = script(dir, "lobby-test-tool", "exit 0");
      const shell = script(dir, "stub-shell",
        `if [ "$1" = "-lic" ] && [ "$2" = "command -v lobby-test-tool" ]; then echo "welcome"; echo "${program}"; fi`);
      expect(await resolveProgram("lobby-test-tool", { PATH: scratch, SHELL: shell })).toBe(program);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("returns null when neither has it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "lobby-shell-"));
    try {
      const shell = script(dir, "stub-shell", `echo "noise"; exit 1`);
      expect(await resolveProgram("lobby-test-tool", { PATH: scratch, SHELL: shell })).toBeNull();
      expect(await resolveProgram("lobby-test-tool", { PATH: scratch })).toBeNull();
      expect(await resolveProgram("bad name; touch x", { PATH: scratch, SHELL: shell })).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
