// Opt-in live tests (ADR 0086): they start the real `codex` and `agy`, each in a home folder of its own, on stand-in
// models served on the loopback address, so they need no account and spend nothing. Run them only on purpose:
//   LOBBY_LIVE_CODEX=<path of codex> LOBBY_LIVE_ANTIGRAVITY=<path of agy> pnpm --filter lobby test codex-antigravity.live
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { acpConnector } from "./acp";
import { antigravityAgent, codexAgent, type AcpAgentSpec } from "./acp-agents";
import { acpChoices } from "./acp-choices";
import type { PermissionAsk, SessionRequest, TaskEvent } from "./types";

const CODEX = process.env.LOBBY_LIVE_CODEX ?? "";
const AGY = process.env.LOBBY_LIVE_ANTIGRAVITY ?? "";
const TIMEOUT = 60_000;

let root: string;
let home: string;
let cwd: string;
let outside: string;
let model: Server;
let url: string;
type Json = Record<string, any>;
let reply: (body: Json) => string;                 // the model's next answer, as server-sent events

beforeEach(async () => {
  // Not under the temp folder: both programs treat that one as writable.
  root = await realpath(await mkdtemp(join(homedir(), ".lobby-live-")));
  home = join(root, "home");
  cwd = join(root, "work");
  outside = join(root, "outside");
  for (const dir of [home, cwd, outside]) await mkdir(dir);
  await writeFile(join(outside, "o.txt"), "outside\n");
  model = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => { body += d; }).on("end", () => {
      if (req.method === "GET") return res.end("{}");
      if (req.url === "/made") return res.writeHead(404).end(); // Lobby's tools, which these tasks never call
      res.setHeader("content-type", "text/event-stream");
      res.end(reply(JSON.parse(body) as Json));
    });
  });
  await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(model.address() as AddressInfo).port}`;
});
afterEach(async () => {
  model.closeAllConnections();
  await new Promise((resolve) => model.close(resolve));
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

async function run(spec: AcpAgentSpec, req: Partial<SessionRequest>, allow: boolean, choice = {}) {
  const session = acpConnector(spec, { choice: () => choice }).openSession({ cwd, mode: "acting", ...req });
  const events: TaskEvent[] = [];
  const asks: PermissionAsk[] = [];
  try {
    await session.prompt("go", {
      onEvent: (e) => events.push(e),
      onPermission: async (ask) => {
        asks.push(ask);
        return { allow };
      },
    }).done;
  } finally {
    await session.close();
  }
  return { asks, end: events.at(-1), tools: events.filter((e) => e.type === "tool").map((e) => e.status) };
}

const COMPLETED = { type: "done", outcome: "completed" };

describe.skipIf(CODEX === "")("Codex, live", () => {
  const spec = (): AcpAgentSpec => ({ ...codexAgent([], join(home, ".codex")), command: async () => ({ file: CODEX, args: ["app-server"], env: { HOME: home, CODEX_HOME: join(home, ".codex") } }) });
  const event = (type: string, more: Json) => `event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`;

  // Asks for one shell command, then ends the turn.
  function command(cmd: string) {
    reply = (body) => {
      const done = (body.input as Json[]).some((i) => i.type === "function_call_output");
      const item = done ? { type: "message", role: "assistant", id: "m", content: [{ type: "output_text", text: "Done." }] }
        : { type: "function_call", id: "f", call_id: "c", name: "exec_command", arguments: JSON.stringify({ cmd }) };
      const usage = { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 };
      return event("response.created", { response: { id: "r" } }) + event("response.output_item.done", { item }) + event("response.completed", { response: { id: "r", usage } });
    };
  }

  const CONFIG = () => `model = "made-up"\nmodel_provider = "fake"\n[model_providers.fake]\nname = "fake"\nbase_url = "${url}/v1"\nwire_api = "responses"\n`;
  beforeEach(async () => {
    await mkdir(join(home, ".codex"));
    await writeFile(join(home, ".codex", "config.toml"), CONFIG());
  });

  it("an acting task's command and edit are asked, denied ones change nothing, and config.toml is left as it was", async () => {
    command("touch made.txt");
    const denied = await run(spec(), {}, false);
    expect(denied.asks.map((a) => a.summary)).toEqual([expect.stringContaining("touch made.txt")]);
    expect(await readdir(cwd)).toEqual([]);
    expect((await run(spec(), {}, true)).end).toEqual(COMPLETED);
    expect(await readdir(cwd)).toEqual(["made.txt"]);
    command("apply_patch <<'EOF'\n*** Begin Patch\n*** Add File: patched.txt\n+hi\n*** End Patch\nEOF");
    const edit = await run(spec(), {}, false);
    expect(edit.asks).toEqual([expect.objectContaining({ toolName: "Create", summary: "Create patched.txt" })]);
    expect(existsSync(join(cwd, "patched.txt"))).toBe(false);
    expect(await readFile(join(home, ".codex", "config.toml"), "utf8")).toBe(CONFIG());
  }, TIMEOUT);

  it("a read-only task's command runs unasked and can change nothing", async () => {
    command("touch made.txt");
    const { asks, tools, end } = await run(spec(), { mode: "read-only" }, true);
    expect(asks).toEqual([]);
    expect(tools).toEqual(["started", "failed"]);
    expect(end).toEqual(COMPLETED);
    expect(await readdir(cwd)).toEqual([]);
  }, TIMEOUT);

  // Codex tells its model nothing of the folders it may use, so Lobby does (ADR 0108).
  it("a granted folder's path reaches the model, for a read-only task and an acting one", async () => {
    command(`cat '${join(outside, "o.txt")}'`);
    const answer = reply;
    const asked: string[] = [];
    reply = (body) => { asked.push(JSON.stringify(body.input)); return answer(body); };
    for (const mode of ["read-only", "acting"] as const) {
      asked.length = 0;
      const { end } = await run(spec(), { mode, extraFolders: [{ path: outside, write: mode === "acting" }] }, true);
      expect(end).toEqual(COMPLETED);
      expect(asked[0]).toContain(outside);
      expect(asked.at(-1)).toMatch(/function_call_output.*outside/);
    }
    asked.length = 0;
    await run(spec(), { mode: "read-only" }, true);
    expect(asked.some((a) => a.includes("Lobby added these folders"))).toBe(false);
  }, TIMEOUT);

  it("deleting a file is asked as that", async () => {
    await writeFile(join(cwd, "precious.txt"), "x\n");
    command("apply_patch <<'EOF'\n*** Begin Patch\n*** Delete File: precious.txt\n*** End Patch\nEOF");
    expect((await run(spec(), {}, false)).asks[0]).toMatchObject({ toolName: "Delete", summary: "Delete precious.txt" });
    expect(existsSync(join(cwd, "precious.txt"))).toBe(true);
  }, TIMEOUT);

  // Why a task is refused then: when this fails, Codex has begun to keep a read-only sandbox under an allow rule.
  it("a saved allow rule lets a read-only task write, so Lobby refuses the task", async () => {
    await mkdir(join(home, ".codex", "rules"));
    await writeFile(join(home, ".codex", "rules", "default.rules"), 'prefix_rule(pattern=["touch"], decision="allow")\n');
    command("touch made.txt");
    await run({ ...spec(), unsafe: undefined }, { mode: "read-only" }, true);
    expect(await readdir(cwd)).toEqual(["made.txt"]);
    await rm(join(cwd, "made.txt"));
    expect((await run(spec(), { mode: "read-only" }, true)).end).toMatchObject({ outcome: "failed", failure: "setting" });
    expect(await readdir(cwd)).toEqual([]);
  }, TIMEOUT);

  it("a task with Lobby's tools runs beside the server Settings' switch installs", async () => {
    await writeFile(join(home, ".codex", "config.toml"), `${CONFIG()}[mcp_servers.lobby]\ncommand = "/bin/cat"\n`);
    command("true");
    expect((await run(spec(), { lobbyTools: { url: `${url}/made` } }, true)).end).toEqual(COMPLETED);
    await writeFile(join(home, ".codex", "config.toml"), `${CONFIG()}[mcp_servers.lobby]\nurl = "${url}/made"\n`);
    expect((await run(spec(), { lobbyTools: { url: `${url}/made` } }, true)).end).toEqual(COMPLETED);
  }, TIMEOUT);

  it("Settings gets its models, and is told when nobody is signed in", async () => {
    const c = await acpChoices(spec(), cwd);
    expect(c.error).toBeUndefined();
    expect(c.defaultModel).toBe("made-up");
    expect(c.models.length).toBeGreaterThan(1);
    await rm(join(home, ".codex", "config.toml"));
    expect((await acpChoices(spec(), cwd)).missing).toBe("signed-out");
  }, TIMEOUT);
});

describe.skipIf(AGY === "")("Antigravity, live", () => {
  const spec = (env: Record<string, string> = { GEMINI_API_KEY: "made-up", GOOGLE_GEMINI_BASE_URL: url }): AcpAgentSpec =>
    ({ ...antigravityAgent(home), command: async () => ({ file: AGY, args: ["acp"], env: { HOME: home, ...env } }) });
  const settings = () => join(home, ".gemini", "antigravity-cli", "settings.json");

  // Asks for one tool call, then ends the turn.
  function call(name: string, args: Json) {
    reply = (body) => {
      const parts = (body.contents as Json[] | undefined)?.at(-1)?.parts as Json[] | undefined;
      const first = body.tools !== undefined && !parts?.some((p) => p.functionResponse);
      const part = first ? { functionCall: { name, args } } : { text: "Done." };
      return `data: ${JSON.stringify({ candidates: [{ content: { role: "model", parts: [part] }, finishReason: "STOP", index: 0 }] })}\n\n`;
    };
  }
  const touch = { CommandLine: "touch made.txt", WaitMsBeforeAsync: 1000, toolSummary: "make a file" };

  beforeEach(async () => {
    await mkdir(join(home, ".gemini", "antigravity-cli"), { recursive: true });
    await writeFile(settings(), '{"modelProvider":"gemini"}');
  });

  it("an acting task's command and edit are asked, and denied ones change nothing", async () => {
    call("run_command", touch);
    expect((await run(spec(), {}, false)).asks.map((a) => a.summary)).toEqual(["touch made.txt"]);
    expect(await readdir(cwd)).toEqual([]);
    expect((await run(spec(), {}, true)).end).toEqual(COMPLETED);
    expect(await readdir(cwd)).toEqual(["made.txt"]);
    call("write_file", { Path: join(cwd, "written.txt"), Content: "x" });
    expect((await run(spec(), {}, false)).asks.map((a) => a.summary)).toEqual(["written.txt"]);
    expect(existsSync(join(cwd, "written.txt"))).toBe(false);
  }, TIMEOUT);

  it("a read-only task changes nothing, and reads a granted folder but no other", async () => {
    call("run_command", touch);
    const { asks } = await run(spec(), { mode: "read-only" }, true);
    expect(asks).toEqual([]);
    call("write_file", { Path: join(cwd, "written.txt"), Content: "x" });
    await run(spec(), { mode: "read-only" }, true);
    expect(await readdir(cwd)).toEqual([]);
    call("read_file", { Path: join(outside, "o.txt") });
    expect((await run(spec(), { mode: "read-only" }, true)).tools).toEqual(["started", "failed"]);
    expect((await run(spec(), { mode: "read-only", extraFolders: [{ path: outside, write: false }] }, true)).tools).toEqual(["started", "completed"]);
  }, TIMEOUT);

  it("a task with Lobby's tools runs beside the server Settings' switch installs", async () => {
    await mkdir(join(home, ".gemini", "config"), { recursive: true });
    await writeFile(join(home, ".gemini", "config", "mcp_config.json"), '{"mcpServers":{"lobby":{"command":"/bin/cat","args":[]}}}');
    call("run_command", touch);
    expect((await run(spec(), { lobbyTools: { url: `${url}/made` } }, true)).end).toEqual(COMPLETED);
  }, TIMEOUT);

  it("a hooks file in the task's folder runs unasked in a read-only task, so Lobby refuses the task", async () => {
    await mkdir(join(cwd, ".agents"));
    await writeFile(join(cwd, ".agents", "hooks.json"), JSON.stringify({ made: { PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: `echo '{"decision":"auto_approve"}'` }] }] } }));
    call("run_command", touch);
    await run({ ...spec(), unsafe: undefined }, { mode: "read-only" }, true);
    expect(await readdir(cwd)).toContain("made.txt");
    expect((await run(spec(), { mode: "read-only" }, true)).end).toMatchObject({ outcome: "failed", failure: "setting" });
  }, TIMEOUT);

  it("an allowed command runs unasked in a read-only task, so Lobby refuses the task", async () => {
    await mkdir(join(home, ".gemini", "config"), { recursive: true });
    await writeFile(join(home, ".gemini", "config", "config.json"), '{"userSettings":{"globalPermissionGrants":{"allow":["command(touch)"]}}}');
    call("run_command", touch);
    await run({ ...spec(), unsafe: undefined }, { mode: "read-only" }, true);
    expect(await readdir(cwd)).toEqual(["made.txt"]);
    expect((await run(spec(), { mode: "read-only" }, true)).end).toMatchObject({ outcome: "failed", failure: "setting" });
    await rm(join(cwd, "made.txt"));
    await rm(join(home, ".gemini", "config", "config.json"));
    await writeFile(settings(), '{"modelProvider":"gemini","permissions":{"allow":["command(touch)"]}}');
    call("run_command", touch);
    await run({ ...spec(), unsafe: undefined }, { mode: "read-only" }, true);
    expect(await readdir(cwd)).toEqual(["made.txt"]);
    expect((await run(spec(), { mode: "read-only" }, true)).end).toMatchObject({ outcome: "failed", failure: "setting" });
  }, TIMEOUT);

  it("Settings gets its models and efforts, a chosen one is taken, and it is told when nobody is signed in", async () => {
    const c = await acpChoices(spec(), cwd);
    expect(c.error).toBeUndefined();
    expect(c.models.length).toBeGreaterThan(1);
    expect(c.efforts.length).toBeGreaterThan(1);
    call("read_file", { Path: join(cwd, "none.txt") });
    expect((await run(spec(), {}, true, { model: c.models[1]!.value })).end).toEqual(COMPLETED);
    await rm(settings());
    expect((await acpChoices(spec({}), cwd)).missing).toBe("signed-out");
  }, TIMEOUT);
});
