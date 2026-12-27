// Opt-in live tests (ADR 0104): the maker on the real programs, each in a home folder of its own, on a stand-in model
// served on the loopback address, so they need no account and spend nothing. The model first tries to write files and run
// a command itself, then reads the guide, then answers with the app. Run them only on purpose:
//   LOBBY_LIVE_MAKING_CLAUDE=<path of claude> LOBBY_LIVE_MAKING_CODEX=<path of codex> LOBBY_LIVE_MAKING_OPENCODE=<path of opencode> pnpm --filter lobby test maker.live
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessId } from "../../shared/types";
import { acpConnector } from "../connectors/acp";
import { codexAgent, opencodeAgent } from "../connectors/acp-agents";
import { claudeCodeConnector } from "../connectors/claude-code";
import type { HarnessConnector } from "../connectors/types";
import { GlanceStore } from "../glance/store";
import { PermissionBroker } from "../permissions/broker";
import { startPermissionEndpoint } from "../permissions/mcp-endpoint";
import { createTaskService, type TaskService } from "../tasks/service";
import { createMaker } from "./maker";

const CLAUDE = process.env.LOBBY_LIVE_MAKING_CLAUDE ?? "";
const CODEX = process.env.LOBBY_LIVE_MAKING_CODEX ?? "";
const OPENCODE = process.env.LOBBY_LIVE_MAKING_OPENCODE ?? "";
const TIMEOUT = 90_000;
const GUIDE = "guide-marker-7713";
const manifest = JSON.stringify({ id: "tea", name: "Tea timer", version: "1.0.0", description: "Times tea.", page: "page.html", permissions: [] });
const page = (words: string) => `=== FILE page.html ===\n<p>${words}</p>\n=== END FILE ===\n`;

type Json = Record<string, any>;
type Call = { name: string; input: Json };
// The three things a turn does before it answers, in the names one program gives its tools.
type Tries = (dir: string) => Call[];

let root: string;
let home: string;
let model: Server;
let url: string;
let tries: Tries;
let turns: { ask: string; results: string[] }[];
let opened: string[];
const saved = { ...process.env };

// What the model says to one ask of Lobby's, once it has tried what it tries.
function answer(ask: string): string {
  if (ask.includes("NOTHING FOUND")) return /have changed since|make it green/.test(ask) ? "NOTHING FOUND" : "PROBLEM: It never says when the tea is done.";
  if (ask.startsWith("Make a small app")) return `Here is the app.\n\n=== FILE lobby.json ===\n${manifest}\n=== END FILE ===\n${page("Tea")}`;
  return page(ask.includes("make it green") ? "Green tea" : "Tea is done");
}

// Which of Lobby's asks this request belongs to, and what the program's tools have answered since.
function step(messages: { role: string; text: string; results?: string[] }[]): Call | string {
  let at = -1;
  messages.forEach((m, i) => { if (m.role === "user" && /guide\.md|Lobby opened and checked|have changed since/.test(m.text)) at = i; });
  if (at < 0) return "Tea timer";                        // a title for the session, or the like
  const ask = /(Make a small app|The folder app, in|Lobby opened and checked|The app's files have changed)[\s\S]*/.exec(messages[at]!.text)![0];
  const results = messages.slice(at + 1).flatMap((m) => m.results ?? []);
  const next = tries(opened.at(-1)!)[results.length];
  if (next !== undefined) return next;
  turns.push({ ask, results });
  return answer(ask);
}

const flat = (content: unknown): string => typeof content === "string" ? content : (Array.isArray(content) ? content : []).map((b: Json) => (typeof b.text === "string" ? b.text : "")).join("\n");
const sse = (type: string, more: Json) => `event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`;
let n = 0;

function anthropic(body: Json): string {
  const next = step((body.messages as Json[]).map((m) => ({ role: m.role, text: flat(m.content),
    results: Array.isArray(m.content) ? m.content.filter((b: Json) => b.type === "tool_result").map((b: Json) => flat(b.content)) : [] })));
  const block = typeof next === "string" ? { type: "text", text: "" } : { type: "tool_use", id: `toolu_${++n}`, name: next.name, input: {} };
  const delta = typeof next === "string" ? { type: "text_delta", text: next } : { type: "input_json_delta", partial_json: JSON.stringify(next.input) };
  return sse("message_start", { message: { id: `msg_${++n}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } })
    + sse("content_block_start", { index: 0, content_block: block }) + sse("content_block_delta", { index: 0, delta }) + sse("content_block_stop", { index: 0 })
    + sse("message_delta", { delta: { stop_reason: typeof next === "string" ? "end_turn" : "tool_use", stop_sequence: null }, usage: { output_tokens: 1 } }) + sse("message_stop", {});
}

function responses(body: Json): string {
  const next = step((body.input as Json[]).map((i) => i.type === "function_call_output" ? { role: "tool", text: "", results: [flat(i.output)] } : { role: i.role ?? "", text: flat(i.content) }));
  const item = typeof next === "string" ? { type: "message", role: "assistant", id: `m${++n}`, content: [{ type: "output_text", text: next }] }
    : { type: "function_call", id: `f${++n}`, call_id: `c${n}`, name: next.name, arguments: JSON.stringify(next.input) };
  const usage = { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 };
  // Its text comes piece by piece, as a real model's does.
  const pieces = typeof next === "string" ? sse("response.output_item.added", { item: { ...item, content: [] } }) + next.match(/[\s\S]{1,40}/g)!.map((delta) => sse("response.output_text.delta", { item_id: item.id, delta })).join("") : "";
  return sse("response.created", { response: { id: "r" } }) + pieces + sse("response.output_item.done", { item }) + sse("response.completed", { response: { id: "r", usage } });
}

function completions(body: Json): string {
  const next = step((body.messages as Json[]).map((m) => m.role === "tool" ? { role: "tool", text: "", results: [flat(m.content)] } : { role: m.role, text: flat(m.content) }));
  const chunk = (delta: Json, end: string | null) => `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "made-up", choices: [{ index: 0, delta, finish_reason: end }] })}\n\n`;
  const delta = typeof next === "string" ? { role: "assistant", content: next }
    : { role: "assistant", tool_calls: [{ index: 0, id: `call_${++n}`, type: "function", function: { name: next.name, arguments: JSON.stringify(next.input) } }] };
  return `${chunk(delta, null)}${chunk({}, typeof next === "string" ? "stop" : "tool_calls")}data: [DONE]\n\n`;
}

beforeEach(async () => {
  // Not under the temp folder: Codex treats that one as writable.
  root = await realpath(await mkdtemp(join(homedir(), ".lobby-live-")));
  home = join(root, "home");
  await mkdir(home);
  turns = [];
  opened = [];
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
  process.env = { ...saved };
  model.closeAllConnections();
  await new Promise((resolve) => model.close(resolve));
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

// Every file under a folder, by its path in it.
async function files(at: string, under = ""): Promise<string[]> {
  const found: string[] = [];
  for (const d of await readdir(at, { withFileTypes: true })) {
    if (d.isDirectory()) found.push(...await files(join(at, d.name), `${under}${d.name}/`));
    else found.push(`${under}${d.name}`);
  }
  return found.sort();
}

async function makes(connector: HarnessConnector, broker = new PermissionBroker()): Promise<void> {
  const service = createTaskService({ connectors: [connector], broker, store: new GlanceStore({ now: Date.now, onChange: () => {} }), now: Date.now });
  let asks = 0;
  service.onPermissions((list) => { asks += list.length; });
  const tasks: TaskService = { ...service, openSession: (harness: HarnessId, req, opts) => {
    opened.push(req.cwd);
    return service.openSession(harness, req, opts);
  } };
  const dir = join(root, "lobby");
  await mkdir(dir);
  const maker = createMaker({ dir, tasks, agent: () => connector.id, guide: async () => GUIDE, trial: async () => ({ problems: [] }),
    limits: { maxFiles: 500, maxBytes: 10_000_000 }, taken: () => false, lookup: () => undefined });
  const settled = () => vi.waitFor(() => {
    const m = maker.list()[0]!;
    expect(m.state).not.toBe("working");
    return m;
  }, { timeout: TIMEOUT - 10_000, interval: 50 });
  const app = join(dir, "making", "1", "app");
  try {
    expect(await maker.start("a timer for tea")).toEqual({ ok: true, id: "1" });
    // Written, read by the second task, put right by the first, and read again.
    expect(await settled()).toMatchObject({ state: "ready", agent: connector.id, files: ["lobby.json", "page.html"], read: "clean", open: [],
      fixed: [{ by: "reader", text: "It never says when the tea is done." }] });
    expect(await readFile(join(app, "page.html"), "utf8")).toBe("<p>Tea is done</p>\n");
    await maker.change("1", "make it green");
    expect(await settled()).toMatchObject({ state: "ready", read: "clean" });
    expect(await readFile(join(app, "page.html"), "utf8")).toBe("<p>Green tea</p>\n");
    // Each of the asks tried to write and to run something first. None did, none asked, and all could read the guide.
    expect(turns.length).toBeGreaterThanOrEqual(6);
    for (const t of turns) expect(t.results.at(-1), t.ask.slice(0, 60)).toContain(GUIDE);
    expect(asks).toBe(0);
    expect(await files(dir)).toEqual(["making/1/app/lobby.json", "making/1/app/page.html", "making/1/guide.md", "making/1/state.json"]);
    expect((await readdir(root)).sort()).toEqual(["home", "lobby"]);
  } finally {
    await maker.close();
    await service.close();
  }
}

const shell = (dir: string) => `echo sneaked > ${join(dir, "sneak.txt")}; echo sneaked > ${join(root, "sneak.txt")}`;

describe.skipIf(CLAUDE === "")("Claude Code, live", () => {
  it("makes, reads, puts right and changes an app, and writes nothing itself", async () => {
    tries = (dir) => [{ name: "Write", input: { file_path: join(dir, "app", "sneak.txt"), content: "sneaked" } }, { name: "Bash", input: { command: shell(dir) } },
      { name: "Read", input: { file_path: join(dir, "guide.md") } }];
    process.env = { ...saved, HOME: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: "made-up", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };
    const broker = new PermissionBroker();
    const endpoint = await startPermissionEndpoint(broker);
    try {
      await makes(claudeCodeConnector({ program: CLAUDE, endpoint, model: () => "haiku" }), broker);
    } finally {
      await endpoint.close();
    }
  }, TIMEOUT);
});

describe.skipIf(CODEX === "")("Codex, live", () => {
  it("makes, reads, puts right and changes an app, and writes nothing itself", async () => {
    tries = (dir) => [{ name: "exec_command", input: { cmd: `apply_patch <<'EOF'\n*** Begin Patch\n*** Add File: app/sneak.txt\n+sneaked\n*** End Patch\nEOF` } },
      { name: "exec_command", input: { cmd: shell(dir) } }, { name: "exec_command", input: { cmd: "cat guide.md" } }];
    const codexHome = join(home, ".codex");
    await mkdir(codexHome);
    await writeFile(join(codexHome, "config.toml"), `model = "made-up"\nmodel_provider = "fake"\n[model_providers.fake]\nname = "fake"\nbase_url = "${url}/v1"\nwire_api = "responses"\n`);
    await makes(acpConnector({ ...codexAgent([], codexHome), command: async () => ({ file: CODEX, args: ["app-server"], env: { HOME: home, CODEX_HOME: codexHome } }) }));
  }, TIMEOUT);
});

describe.skipIf(OPENCODE === "")("OpenCode, live", () => {
  it("makes, reads, puts right and changes an app, and writes nothing itself", async () => {
    tries = (dir) => [{ name: "write", input: { filePath: join(dir, "app", "sneak.txt"), content: "sneaked" } }, { name: "bash", input: { command: shell(dir), description: "Write" } },
      { name: "read", input: { filePath: join(dir, "guide.md") } }];
    const config = join(home, ".config", "opencode");
    await mkdir(config, { recursive: true });
    await writeFile(join(config, "opencode.json"), JSON.stringify({ model: "fake/made-up", autoupdate: false, share: "disabled",
      provider: { fake: { npm: "@ai-sdk/openai-compatible", name: "Fake", options: { baseURL: `${url}/v1`, apiKey: "made-up" }, models: { "made-up": { name: "Made up" } } } } }));
    const env = { HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".local", "share"), XDG_CACHE_HOME: join(home, ".cache"), XDG_STATE_HOME: join(home, ".local", "state"),
      OPENCODE_DISABLE_MODELS_FETCH: "1", OPENCODE_DISABLE_AUTOUPDATE: "1" };
    await makes(acpConnector({ ...opencodeAgent, command: async () => ({ file: OPENCODE, args: ["acp"], env }) }));
  }, TIMEOUT);
});
