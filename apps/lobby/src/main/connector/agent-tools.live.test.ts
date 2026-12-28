// Opt-in live tests (ADR 0106): the real programs of Claude Code, Codex and OpenCode, connected by Lobby's own switch,
// each start the real bridge of this system, list Lobby's tools and call one. The model is a stand-in served on the
// loopback address, so no account is needed and nothing is spent, and every folder the programs use is a temp one. Run
// them only on purpose:
//   LOBBY_LIVE_TOOLS_CLAUDE=<path of claude> LOBBY_LIVE_TOOLS_CODEX=<path of codex> LOBBY_LIVE_TOOLS_OPENCODE=<path of opencode> pnpm --filter lobby test agent-tools.live
// Grok Build and Antigravity need an account to run at all, so bridge-program.test.ts starts what their files say.
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HarnessId } from "../../shared/types";
import type { Commands } from "../commands";
import { createAgentConnector, type AgentConnector } from "./agent";
import { BRIDGE_FILE, BRIDGE_PROGRAM_FILE } from "./bridge";
import { claudeCodeAgentInstaller, codexAgentInstaller, type AgentInstaller } from "./installer";
import { opencodeToolsInstaller } from "./opencode-tools";

const CLAUDE = process.env.LOBBY_LIVE_TOOLS_CLAUDE ?? "";
const CODEX = process.env.LOBBY_LIVE_TOOLS_CODEX ?? "";
const OPENCODE = process.env.LOBBY_LIVE_TOOLS_OPENCODE ?? "";
const WINDOWS = process.platform === "win32";
const BUILT = join(dirname(fileURLToPath(import.meta.url)), "../../../native/bridge/build", BRIDGE_PROGRAM_FILE);
const TIMEOUT = 240_000;
const ASK = "Use the board tool once, then say what it answered.";
const SAID = "board-marker-4417";

type Json = Record<string, any>;

let root: string;
let home: string;
let work: string;
let dir: string;                                               // Lobby's own folder
let model: Server;
let url: string;
let ran: string[];                                             // the commands an agent's call ran in Lobby
let heard: string[];                                           // what the agent told the model its tools answered
let offered: Set<string>;                                      // the names of Lobby's tools that the model was given
let connector: AgentConnector;

const flat = (content: unknown): string => typeof content === "string" ? content : (Array.isArray(content) ? content : []).map((b: Json) => (typeof b.text === "string" ? b.text : "")).join("\n");
const sse = (type: string, more: Json) => `event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`;
const TOOL = /(?:^|_)read_board$/;
let n = 0;

// The model asks for the board tool, by the name the program gave it, until it has an answer, then stops.
function anthropic(body: Json): string {
  const tool = (body.tools as Json[] | undefined)?.map((t) => String(t.name)).find((name) => TOOL.test(name));
  if (tool) offered.add(tool);
  const results = (body.messages as Json[]).flatMap((m) => Array.isArray(m.content) ? m.content.filter((b: Json) => b.type === "tool_result").map((b: Json) => flat(b.content)) : []);
  heard.push(...results);
  const call = tool !== undefined && results.length === 0;
  return sse("message_start", { message: { id: `msg_${++n}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } })
    + sse("content_block_start", { index: 0, content_block: call ? { type: "tool_use", id: `toolu_${++n}`, name: tool, input: {} } : { type: "text", text: "" } })
    + sse("content_block_delta", { index: 0, delta: call ? { type: "input_json_delta", partial_json: "{}" } : { type: "text_delta", text: "Done." } }) + sse("content_block_stop", { index: 0 })
    + sse("message_delta", { delta: { stop_reason: call ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } }) + sse("message_stop", {});
}

function responses(body: Json): string {
  // Codex gives an MCP server's tools on their own, or together under the server's name.
  const tools = ((body.tools as Json[] | undefined) ?? []).flatMap((t): Json[] => t.type === "namespace" ? (t.tools as Json[]).map((u) => ({ name: u.name, namespace: t.name })) : [{ name: String(t.name) }]);
  const tool = tools.find((t) => TOOL.test(t.name) && `${t.namespace ?? ""}${t.name}`.includes("lobby"));
  if (tool) offered.add(`${tool.namespace ?? ""}${tool.name}`);
  const results = (body.input as Json[]).filter((i) => i.type === "function_call_output").map((i) => flat(i.output));
  heard.push(...results);
  const item = tool !== undefined && results.length === 0
    ? { type: "function_call", id: `f${++n}`, call_id: `c${n}`, ...tool, arguments: "{}" }
    : { type: "message", role: "assistant", id: `m${++n}`, content: [{ type: "output_text", text: "Done." }] };
  const usage = { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 };
  return sse("response.created", { response: { id: "r" } }) + sse("response.output_item.done", { item }) + sse("response.completed", { response: { id: "r", usage } });
}

function completions(body: Json): string {
  const tool = (body.tools as Json[] | undefined)?.map((t) => String(t.function?.name)).find((name) => TOOL.test(name));
  if (tool) offered.add(tool);
  const results = (body.messages as Json[]).filter((m) => m.role === "tool").map((m) => flat(m.content));
  heard.push(...results);
  const call = tool !== undefined && results.length === 0;
  const chunk = (delta: Json, end: string | null) => `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "made-up", choices: [{ index: 0, delta, finish_reason: end }] })}\n\n`;
  const delta = call ? { role: "assistant", tool_calls: [{ index: 0, id: `call_${++n}`, type: "function", function: { name: tool, arguments: "{}" } }] } : { role: "assistant", content: "Done." };
  return `${chunk(delta, null)}${chunk({}, call ? "tool_calls" : "stop")}data: [DONE]\n\n`;
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "lobby-live-tools-")));
  [home, work, dir] = ["home", "work", "Lobby's own folder"].map((name) => join(root, name)) as [string, string, string];
  for (const folder of [home, work, dir]) await mkdir(folder);
  ran = [];
  heard = [];
  offered = new Set();
  model = createServer((req, res) => {
    let text = "";
    req.on("data", (d) => { text += d; }).on("end", () => {
      const path = (req.url ?? "").split("?")[0]!;
      const say = path.endsWith("/messages") ? anthropic : path.endsWith("/responses") ? responses : path.endsWith("/chat/completions") ? completions : undefined;
      if (say === undefined) return res.end(path.endsWith("count_tokens") ? '{"input_tokens":1}' : "{}");
      res.setHeader("content-type", "text/event-stream");
      res.end(say(JSON.parse(text) as Json));
    });
  });
  await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(model.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await connector?.close();
  model.closeAllConnections();
  await new Promise((resolve) => model.close(resolve));
  await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }).catch(() => {});
});

const bridgePath = () => join(dir, WINDOWS ? BRIDGE_PROGRAM_FILE : BRIDGE_FILE);

// Only what the programs need of this computer's own variables, and the temp folders in place of every one of the
// person's.
function environment(more: Record<string, string>): NodeJS.ProcessEnv {
  const kept = ["PATH", "Path", "SystemRoot", "SystemDrive", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP", "TMPDIR", "ProgramFiles", "ProgramData"];
  return { ...Object.fromEntries(kept.flatMap((k) => (process.env[k] === undefined ? [] : [[k, process.env[k]]]))),
    HOME: home, USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"), LOCALAPPDATA: join(home, "AppData", "Local"), ...more };
}

function runAgent(program: string, args: string[], env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { env, cwd: work, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, timeout: TIMEOUT - 60_000 });
    let out = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (d: Buffer) => { out += d.toString(); });
    child.on("error", reject);
    child.on("close", (code) => resolve(`exit ${code}\n${out}`));
  });
}

// Lobby's switch on, one run of the agent that calls the tool, the switch off.
async function reaches(id: HarnessId, installer: AgentInstaller, run: () => Promise<string>, tool: string): Promise<void> {
  const commands: Commands = { run: async (name) => { ran.push(name); return { ok: true, value: { board: SAID } } as never; }, onBoardChange: () => () => {} };
  connector = createAgentConnector({ dir, commands, installed: async () => true, installers: { [id]: installer }, ...(WINDOWS ? { bridgeProgram: BUILT } : {}) });
  await connector.connect(id);
  await installer.install();                                   // a second time finds Lobby's own entry, and adds nothing
  const said = await run();
  expect([...offered], said).toEqual([tool]);
  expect(ran, said).toEqual(["read_board"]);
  expect(heard.join("\n"), said).toContain(SAID);
  await connector.disconnect(id);
  offered.clear();
  await run();
  expect([...offered]).toEqual([]);
}

describe.skipIf(CLAUDE === "")("Claude Code, live", () => {
  it("lists Lobby's tools through the bridge, calls one and gets its answer, and has none once the switch is off", async () => {
    const env = environment({ CLAUDE_CONFIG_DIR: join(home, ".claude"), ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: "made-up", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", ENABLE_TOOL_SEARCH: "false" });
    await reaches("claude-code", claudeCodeAgentInstaller({ program: async () => CLAUDE, env, bridgePath: bridgePath() }),
      () => runAgent(CLAUDE, ["-p", ASK, "--model", "haiku", "--allowedTools", "mcp__lobby__read_board"], env), "mcp__lobby__read_board");
  }, TIMEOUT);
});

describe.skipIf(CODEX === "")("Codex, live", () => {
  it("lists Lobby's tools through the bridge, calls one and gets its answer, and has none once the switch is off", async () => {
    const codexHome = join(home, ".codex");
    await mkdir(codexHome);
    await writeFile(join(codexHome, "config.toml"), `model = "made-up"\nmodel_provider = "fake"\n[model_providers.fake]\nname = "fake"\nbase_url = "${url}/v1"\nwire_api = "responses"\n`);
    const env = environment({ CODEX_HOME: codexHome });
    await reaches("codex", codexAgentInstaller({ program: async () => CODEX, env, bridgePath: bridgePath() }),
      () => runAgent(CODEX, ["exec", "--skip-git-repo-check", "--dangerously-bypass-approvals-and-sandbox", ASK], env), "mcp__lobby__read_board");
  }, TIMEOUT);
});

describe.skipIf(OPENCODE === "")("OpenCode, live", () => {
  it("lists Lobby's tools through the bridge, calls one and gets its answer, and has none once the switch is off", async () => {
    const configDir = join(home, ".config", "opencode");
    await mkdir(configDir, { recursive: true });
    await writeFile(join(configDir, "opencode.json"), JSON.stringify({ model: "fake/made-up", autoupdate: false, share: "disabled",
      provider: { fake: { npm: "@ai-sdk/openai-compatible", name: "Fake", options: { baseURL: `${url}/v1`, apiKey: "made-up" }, models: { "made-up": { name: "Made up" } } } } }));
    const env = environment({ XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".local", "share"), XDG_CACHE_HOME: join(home, ".cache"),
      XDG_STATE_HOME: join(home, ".local", "state"), OPENCODE_DISABLE_MODELS_FETCH: "1", OPENCODE_DISABLE_AUTOUPDATE: "1" });
    await reaches("opencode", opencodeToolsInstaller({ configDir, bridgePath: bridgePath() }), () => runAgent(OPENCODE, ["run", ASK], env), "lobby_read_board");
  }, TIMEOUT);
});
