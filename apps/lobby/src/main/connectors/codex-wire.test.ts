import { existsSync, readFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskChoice } from "../config";
import { acpConnector } from "./acp";
import { allowsCommands, antigravityActsUnasked, antigravityAgent, CODEX_IN_APPS, codexAgent, codexProgram, type AcpAgentSpec } from "./acp-agents";
import { acpChoices } from "./acp-choices";
import { codexFailure, codexPeer } from "./codex-wire";
import { describeConnectorContract } from "./contract";
import type { PermissionAsk, SessionRequest, TaskEvent } from "./types";

const FAKE = join(dirname(fileURLToPath(import.meta.url)), "../../../test/fakes/fake-codex.mjs");
const VARS = ["FAKE_SCENARIO", "FAKE_RECV_OUT", "FAKE_ERROR"] as const;
const TIMEOUT = 20_000;

const spec = (retryMs?: number): AcpAgentSpec => ({
  // Started through node, since Windows can't start a script by itself.
  id: "codex", command: async () => ({ file: process.execPath, args: [FAKE, "app-server"], env: {} }), modeFor: () => ({}),
  peer: (from, to, req) => codexPeer(from, to, req, { retryMs }),
});

describeConnectorContract("codex", () => acpConnector(spec()));

let cwd: string;
let scratch: string;
beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "lobby-codex-cwd-"));
  scratch = await mkdtemp(join(tmpdir(), "lobby-codex-"));
});
afterEach(async () => {
  for (const key of VARS) delete process.env[key];
  // Windows holds a folder until the program that ran in it is gone.
  const gone = { recursive: true, force: true, maxRetries: 10, retryDelay: 100 };
  await rm(cwd, gone);
  await rm(scratch, gone);
});

async function run(scenario: string, opts: { allow?: boolean; req?: Partial<SessionRequest>; choice?: TaskChoice; error?: unknown; retryMs?: number } = {}) {
  process.env.FAKE_SCENARIO = scenario;
  process.env.FAKE_RECV_OUT = join(scratch, "recv.ndjson");
  if (opts.error !== undefined) process.env.FAKE_ERROR = JSON.stringify(opts.error);
  const session = acpConnector(spec(opts.retryMs), { choice: () => opts.choice ?? {} }).openSession({ cwd, mode: "acting", ...opts.req });
  const events: TaskEvent[] = [];
  const asks: PermissionAsk[] = [];
  await session.prompt("made-up prompt", {
    onEvent: (e) => events.push(e),
    onPermission: async (ask) => {
      asks.push(ask);
      return { allow: opts.allow ?? true };
    },
  }).done;
  // Closing kills the stand-in at once on Windows, so it is given the time to note the interrupt first.
  if (opts.retryMs !== undefined) await vi.waitFor(() => expect(readFileSync(join(scratch, "recv.ndjson"), "utf8")).toContain("turn/interrupt"), 5_000);
  await session.close();
  const sent = readFileSync(join(scratch, "recv.ndjson"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  return { events, asks, sent, params: (method: string) => sent.find((m) => m.method === method)?.params, replies: sent.filter((m) => m.method === undefined).map((m) => m.result) };
}

describe("Codex's app server", () => {
  it("an acting task asks for everything, starts in the read-only sandbox, and its turn may write in the work folder and granted folders only", async () => {
    const { params, sent } = await run("allow-flow", { req: { extraFolders: [{ path: "/made/w", write: true }, { path: "/made/r", write: false }] } });
    expect(params("thread/start")).toEqual({ cwd, ephemeral: true, sandbox: "read-only", approvalPolicy: "untrusted", approvalsReviewer: "user",
      config: { mcp_servers: { lobby: { command: "lobby", enabled: false } } } });
    expect(params("turn/start").sandboxPolicy).toMatchObject({ type: "workspaceWrite", writableRoots: ["/made/w"], networkAccess: false });
    expect(sent.every((m) => !("jsonrpc" in m))).toBe(true);
  }, TIMEOUT);

  it("a read-only task runs in the read-only sandbox with no asking, and an ask that comes anyway is refused", async () => {
    const { params, asks, replies } = await run("allow-flow", { req: { mode: "read-only" } });
    expect(params("thread/start")).toMatchObject({ sandbox: "read-only", approvalPolicy: "never" });
    expect(params("turn/start").sandboxPolicy).toEqual({ type: "readOnly", networkAccess: false });
    expect(asks).toEqual([]);
    expect(replies).toEqual([{ decision: "decline" }]);
    expect(existsSync(join(cwd, "hello.txt"))).toBe(false);
  }, TIMEOUT);

  it("an ask shows the whole command and why Codex asks; messages are numbered, and another thread's text is dropped", async () => {
    const { asks, events } = await run("allow-flow");
    expect(asks[0]!.summary).toBe("/bin/sh -lc 'touch hello.txt'\n(Codex says: \"retry without sandbox?\". This may run outside its sandbox.)");
    expect(events.filter((e) => e.type === "text")).toEqual([{ type: "text", text: "I will make a file.", message: 0 }, { type: "text", text: "Done.", message: 1 }]);
  }, TIMEOUT);

  it("an edit's ask names its file, and every file when there are several", async () => {
    const one = await run("edits");
    expect(one.asks[0]).toMatchObject({ toolName: "Create", summary: "Create a.txt" });
    expect(one.replies).toEqual([{ decision: "accept" }]);
    const two = await run("edits-many", { allow: false });
    expect(two.asks[0]!.toolName).toBe("Change 2 files");
    expect(two.asks[0]!.summary).toBe("Create a.txt\nCreate b.txt");
    expect(two.events).toContainEqual({ type: "tool", id: "call-1", name: "Change 2 files", status: "failed" });
  }, TIMEOUT);

  it("Lobby's tools are given to the thread, set to ask, and a call is asked as one tool", async () => {
    const { asks, params, replies, events } = await run("tool", { req: { lobbyTools: { url: "http://127.0.0.1:1/made" } } });
    const { lobby, ...own } = params("thread/start").config.mcp_servers;
    expect(lobby).toEqual({ command: "lobby", enabled: false });
    expect(Object.entries(own)).toEqual([[expect.stringMatching(/^lobby_task_/), { url: "http://127.0.0.1:1/made", default_tools_approval_mode: "prompt" }]]);
    expect(asks[0]).toMatchObject({ toolName: "lobby: act", summary: '{"a":1}' });
    expect(replies).toEqual([{ action: "accept", content: {}, _meta: null }]);
    expect(events.filter((e) => e.type === "tool").map((e) => [e.id, e.status])).toEqual([["call-1", "started"], ["call-1", "completed"]]);
  }, TIMEOUT);

  it("a server's own question and wider permissions are refused without asking the person", async () => {
    const { asks, replies } = await run("question");
    expect(asks).toEqual([]);
    expect(replies).toEqual([{ action: "decline", content: null, _meta: null }, { permissions: {}, scope: "turn" }]);
  }, TIMEOUT);

  it("the chosen model and effort go with the turn, and one Codex does not offer fails the task", async () => {
    const { params } = await run("allow-flow", { choice: { model: "made-small", effort: "medium" } });
    expect(params("turn/start")).toMatchObject({ model: "made-small", effort: "medium" });
    const bad = await run("allow-flow", { choice: { model: "gone" } });
    expect(bad.events).toEqual([expect.objectContaining({ type: "done", outcome: "failed", failure: "model" })]);
  }, TIMEOUT);

  it("signed out, under other rules than Lobby asked for, or a failed turn: each ends failed with its reason", async () => {
    const out = await run("signed-out");
    expect(out.events).toEqual([expect.objectContaining({ outcome: "failed", failure: "signed-out", error: expect.stringContaining("codex login") })]);
    expect(out.params("thread/start")).toBeUndefined();
    const rules = await run("other-rules");
    expect(rules.events).toEqual([expect.objectContaining({ outcome: "failed", failure: "unknown" })]);
    const limit = await run("fails", { error: "usageLimitExceeded" });
    expect(limit.events.at(-1)).toMatchObject({ outcome: "failed", failure: "limit" });
    expect(JSON.stringify(limit.events)).not.toContain("fake-codex-marker");
  }, TIMEOUT);

  it("a turn that only retries is ended as offline", async () => {
    const { events, params } = await run("retries", { retryMs: 50 });
    expect(events.at(-1)).toMatchObject({ outcome: "failed", failure: "offline" });
    expect(params("turn/interrupt")).toEqual({ threadId: expect.any(String), turnId: "turn-1" });
  }, TIMEOUT);

  it("Settings' menus list its models and the chosen model's efforts, and say when it is signed out", async () => {
    process.env.FAKE_SCENARIO = "allow-flow";
    const c = await acpChoices(spec(), cwd, "made-small");
    expect(c).toEqual({
      models: [{ value: "made-large", name: "Made Large" }, { value: "made-small", name: "Made Small" }],
      efforts: [{ value: "low", name: "Low" }, { value: "medium", name: "Medium" }], defaultModel: "made-large", defaultEffort: "low",
    });
    process.env.FAKE_SCENARIO = "signed-out";
    expect(await acpChoices(spec(), cwd)).toMatchObject({ missing: "signed-out", error: expect.stringContaining("not signed in") });
  }, TIMEOUT);

  it("codexErrorInfo maps to Lobby's reasons", () => {
    expect(codexFailure("unauthorized")).toBe("signed-out");
    expect(codexFailure({ responseStreamDisconnected: { httpStatusCode: null } })).toBe("offline");
    expect(codexFailure({ httpConnectionFailed: { httpStatusCode: 503 } })).toBe("service");
    expect(codexFailure({ httpConnectionFailed: { httpStatusCode: 401 } })).toBe("signed-out");
    expect(codexFailure("organizationSpendLimitExceeded")).toBe("billing");
    expect(codexFailure(null)).toBe("unknown");
  });
});

async function executable(...parts: string[]): Promise<string> {
  const file = join(scratch, ...parts);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, "#!/bin/sh\n");
  await chmod(file, 0o755);
  return file;
}

describe("finding the programs", () => {
  it.skipIf(process.platform === "win32")("Codex's is found inside ChatGPT.app, and one on the PATH wins", async () => {
    const bare = { PATH: join(scratch, "none") };
    expect(await codexProgram(bare, [scratch], "darwin")).toBeNull();
    const inApp = await executable(CODEX_IN_APPS[0]!);
    expect(await codexProgram(bare, [scratch], "darwin")).toBe(inApp);
    const own = await executable("bin", "codex");
    expect(await codexProgram({ PATH: join(scratch, "bin") }, [scratch], "darwin")).toBe(own);
  });

  it("Codex's npm package on Windows, whose shim cannot be started, gives its own program", async () => {
    const exe = await executable("npm", "node_modules", "@openai", "codex", "node_modules", "@openai", "codex-win32-x64", "vendor", "x86_64-pc-windows-msvc", "bin", "codex.exe");
    expect(await codexProgram({ PATH: "", APPDATA: scratch }, [], "win32")).toBe(exe);
  });
});

describe("Codex's rules", () => {
  it("a rule counts as an allow unless it says prompt or forbidden", () => {
    expect(allowsCommands("")).toBe(false);
    expect(allowsCommands('prefix_rule(pattern=["rm"], decision="forbidden")\nprefix_rule(pattern=["git"], decision = "prompt")')).toBe(false);
    expect(allowsCommands('# prefix_rule(pattern=["ls"])')).toBe(false);
    expect(allowsCommands('prefix_rule(pattern=["touch"], decision="allow")')).toBe(true);
    expect(allowsCommands('prefix_rule(pattern=["touch"])')).toBe(true);
    const allow = 'prefix_rule(pattern=["touch"], decision="allow"';
    for (const s of [`${allow}) # was decision="prompt"`, `${allow}, justification='decision="prompt"')`, `${allow})\nnetwork_rule(host="a.example", decision="prompt")`,
      'r = prefix_rule\nr(pattern=["touch"])', 'prefix_rule(pattern=["touch"]']) expect(allowsCommands(s)).toBe(true);
    expect(allowsCommands('prefix_rule(pattern=["a#b", ["c", "d"]], decision=\'prompt\', match=["a (b"])')).toBe(false);
    expect(allowsCommands('# decision="prompt"\nprefix_rule(pattern=["touch"])')).toBe(true);
  });

  it("a task is refused while an allow rule exists, in Codex's folder or the project's", async () => {
    const agent = codexAgent([], join(scratch, "codex"));
    expect(await agent.unsafe!(cwd)).toBe(false);
    for (const [folder, from] of [[join(cwd, ".codex", "rules"), join(cwd, "a", "b")], [join(scratch, "codex", "rules"), cwd]] as const) {
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, "default.rules"), 'prefix_rule(pattern=["touch"], decision="allow")\n');
      expect(await agent.unsafe!(from)).toBe(true);
      await rm(folder, { recursive: true });
    }
    expect(await agent.unsafe!(cwd)).toBe(false);
  });
});

describe("a program that ends before it answers", () => {
  it("is named in Settings as not working", async () => {
    const broken: AcpAgentSpec = { ...spec(), command: async () => ({ file: process.execPath, args: ["-e", "process.exit(1)"], env: {} }) };
    expect(await acpChoices(broken, cwd)).toMatchObject({ missing: "unknown", error: expect.stringContaining("run codex in a terminal") });
  }, TIMEOUT);
});

describe("Antigravity", () => {
  it("an allowed command or edit, or a mode that does not ask, counts as acting unasked", () => {
    for (const s of ["", "{}", '{"permissions":{"allow":null}}', '{"toolPermission":"strict"}', '{"permissions":{"allow":["read_file(/made)"],"deny":["command(rm)"]}}']) expect(antigravityActsUnasked(s)).toBe(false);
    for (const s of ['{"toolPermission":"proceed-in-sandbox"}', '{"permissions":{"allow":["command(touch)"]}}', '{"permissions":{"allow":"x"}}', '{ // note\n"toolPermission":"request-review"}']) expect(antigravityActsUnasked(s)).toBe(true);
  });

  it("runs in plan mode read-only and default mode acting", () => {
    expect(antigravityAgent(scratch).modeFor("read-only")).toEqual({ setModeId: "plan" });
    expect(antigravityAgent(scratch).modeFor("acting")).toEqual({ setModeId: "default" });
  });

  it("an allow list is found in each file Antigravity saves one in, and a hooks file in the task's folder or above it", async () => {
    const agent = antigravityAgent(scratch);
    const grants = '{"permissionGrants":{"allow":["command(touch)"]}}';
    const files = [join(scratch, ".gemini", "config", "config.json"), join(scratch, ".gemini", "config", "projects", "p.json"), join(cwd, ".agents", "hooks.json")];
    for (const file of files) {
      expect(await agent.unsafe!(join(cwd, "a"))).toBe(false);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, grants);
      expect(await agent.unsafe!(join(cwd, "a"))).toBe(true);
      await rm(file);
    }
  });

  it("a task is refused, and Settings says why, while its settings run everything unasked", async () => {
    const agent = antigravityAgent(scratch);
    expect(await agent.unsafe!(cwd)).toBe(false);
    const file = join(scratch, ".gemini", "antigravity-cli", "settings.json");
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, '{ "toolPermission": "request-review" }');
    expect(await agent.unsafe!(cwd)).toBe(false);
    await writeFile(file, '{ "toolPermission": "always-proceed" }');
    expect(await agent.unsafe!(cwd)).toBe(true);
    const unsafe: AcpAgentSpec = { ...agent, command: async () => ({ file: join(scratch, "never-started"), args: [], env: {} }) };
    expect(await acpChoices(unsafe, cwd)).toMatchObject({ missing: "setting", error: expect.stringContaining("request-review") });
    const events: TaskEvent[] = [];
    const session = acpConnector(unsafe).openSession({ cwd, mode: "read-only" });
    await session.prompt("x", { onEvent: (e) => events.push(e), onPermission: async () => ({ allow: true }) }).done;
    await session.close();
    expect(events).toEqual([expect.objectContaining({ outcome: "failed", failure: "setting" })]);
  });
});
