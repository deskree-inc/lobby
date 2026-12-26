// Opt-in live test: it starts the real, installed `claude` program against a stand-in for Anthropic's service on this
// computer, with a made-up sign-in and new, empty folders for its settings. It spends no plan allowance, reads no real
// sign-in and reaches no network. Run it after a Claude Code update:
//   LOBBY_LIVE=1 pnpm --filter lobby test claude-code-login.live
// The first test failing means that `claude -p` no longer uses a plan's sign-in, the change ADR 0102 waits for.
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PermissionEndpoint } from "../permissions/mcp-endpoint";
import { claudeCodeConnector } from "./claude-code";
import { resolveProgram } from "./resolve-program";
import type { TaskEvent } from "./types";

const live = process.env.LOBBY_LIVE === "1";
const MADE_UP = "made-up-sign-in";
const TOOLS = ["Bash", "Read", "Edit", "Write", "Glob", "Grep"];
// A read-only task without Lobby's tools asks nothing, so it needs no approval endpoint.
const NO_ENDPOINT: PermissionEndpoint = { urlFor: () => "", stopped: () => false, close: async () => {} };

type Asked = { authorization?: string; tools: string[] };

describe.runIf(live)("the sign-in of a task, with the installed claude", () => {
  let root: string;
  let http: Server;
  let claude: string;
  let asked: Asked[] = [];

  beforeAll(async () => {
    claude = (await resolveProgram("claude", process.env))!;
    expect(claude).toBeTruthy();
    root = mkdtempSync(join(tmpdir(), "lobby-login-"));
    http = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        if (!req.url?.startsWith("/v1/messages") || req.url.includes("count_tokens")) return void res.writeHead(404).end("{}");
        const { model, tools = [] } = JSON.parse(body) as { model: string; tools?: { name: string }[] };
        asked.push({ authorization: req.headers.authorization, tools: tools.map((t) => t.name) });
        const lines = [
          { type: "message_start", message: { id: "msg_made_up", type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } },
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "made-up answer" } },
          { type: "content_block_stop", index: 0 },
          { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } },
          { type: "message_stop" },
        ];
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end(lines.map((l) => `event: ${l.type}\ndata: ${JSON.stringify(l)}\n\n`).join(""));
      });
    });
    await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
    // Nothing of the person's own sign-in or settings: every variable that could name one is taken out.
    for (const key of Object.keys(process.env)) if (/^(ANTHROPIC_|CLAUDE|AWS_|GOOGLE_|https?_proxy$)/i.test(key)) vi.stubEnv(key, undefined);
    for (const [key, value] of Object.entries({
      HOME: root, USERPROFILE: root, CLAUDE_CONFIG_DIR: join(root, "config"), CLAUDE_CODE_OAUTH_TOKEN: MADE_UP,
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${(http.address() as AddressInfo).port}`,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", CLAUDE_CODE_MAX_RETRIES: "0",
    })) vi.stubEnv(key, value);
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    if (http) await new Promise((r) => http.close(r));
    if (root && existsSync(root)) rmSync(root, { recursive: true, force: true });
  });

  async function task(program: string): Promise<TaskEvent | undefined> {
    asked = [];
    const events: TaskEvent[] = [];
    const cwd = mkdtempSync(join(root, "work-"));
    const session = claudeCodeConnector({ program, endpoint: NO_ENDPOINT, model: () => "sonnet" }).openSession({ cwd, mode: "read-only" });
    await session.prompt("made-up prompt", { onEvent: (e) => events.push(e), onPermission: async () => ({ allow: false }) }).done;
    await session.close();
    return events.at(-1);
  }

  it("a task uses the person's sign-in and has each tool Lobby names", async () => {
    expect(await task(claude)).toEqual({ type: "done", outcome: "completed" });
    expect(asked[0]?.authorization).toBe(`Bearer ${MADE_UP}`);
    expect(asked[0]?.tools).toEqual(expect.arrayContaining(TOOLS));
  }, 60_000);

  it.skipIf(process.platform === "win32")("in bare mode the task never uses it, and the person is told that rather than to sign in", async () => {
    const bare = join(root, "claude-bare");
    writeFileSync(bare, `#!/bin/sh\n[ "$1" = auth ] && exec "${claude}" "$@"\nexec "${claude}" --bare "$@"\n`);
    chmodSync(bare, 0o755);
    expect(await task(bare)).toMatchObject({ outcome: "failed", failure: "login-unused" });
    expect(asked).toEqual([]);
  }, 60_000);
});
