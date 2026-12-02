// Opt-in live test: it starts the real, installed `claude` program and spends plan allowance.
// Run it only on purpose, with LOBBY_LIVE=1 pnpm --filter lobby test claude-code.live
// With LOBBY_MCP_RECORD=<folder> as well, only the recording runs: a relay between `claude` and the endpoint
// writes each request and its reply to <folder>/NN.json, with the address's token replaced by <token>.
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, request, type IncomingHttpHeaders } from "node:http";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { describe, expect, it } from "vitest";
import type { Commands } from "../commands";
import { startConnectorServer } from "../connector/server";
import { PermissionBroker } from "../permissions/broker";
import { startPermissionEndpoint, type PermissionEndpoint } from "../permissions/mcp-endpoint";
import { claudeCodeConnector } from "./claude-code";
import type { ConnectorSession, PermissionAsk, TaskEvent } from "./types";

const live = process.env.LOBBY_LIVE === "1";
const recordTo = process.env.LOBBY_MCP_RECORD;
const EDIT_PROMPT = "Create a file named hello.txt containing the word hi";

async function turn(
  session: ConnectorSession, text: string, onPermission: (ask: PermissionAsk) => Promise<{ allow: boolean }> = async () => ({ allow: false }),
): Promise<TaskEvent[]> {
  const events: TaskEvent[] = [];
  const handle = session.prompt(text, { onEvent: (e) => events.push(e), onPermission });
  await handle.done;
  return events;
}

// One acting session in a fresh temp folder, asked to write hello.txt; returns the turn's events and whether the file exists.
async function acting(
  endpoint: PermissionEndpoint, onPermission: (ask: PermissionAsk) => Promise<{ allow: boolean }>,
): Promise<{ events: TaskEvent[]; written: boolean }> {
  const cwd = await mkdtemp(join(tmpdir(), "lobby-live-"));
  const session = claudeCodeConnector({ endpoint, model: () => "sonnet" }).openSession({ cwd, mode: "acting" });
  try {
    const events = await turn(session, EDIT_PROMPT, onPermission);
    return { events, written: existsSync(join(cwd, "hello.txt")) };
  } finally {
    await session.close();
    await rm(cwd, { recursive: true, force: true });
  }
}

type Recorded = {
  method: string; path: string;
  headers: Record<string, string | boolean | null>;
  body: unknown;
  reply: { status: number; contentType: string | null; body: string; open: boolean };
};

const TOKEN = /[0-9a-f]{64}/g;
const hide = (text: string) => text.replace(TOKEN, "<token>");
const header = (h: IncomingHttpHeaders, name: string) => (typeof h[name] === "string" ? hide(h[name]) : null);

// A PermissionEndpoint that stands between `claude` and the merged endpoint, forwarding each request unbuffered
// and keeping what was said. The token never leaves this function except inside the forwarded request.
async function relay(inner: PermissionEndpoint) {
  const records: Recorded[] = [];
  let innerPort = ""; // the merged endpoint's port, learnt from the first address it gives
  const http = createServer((req, res) => {
    const record: Recorded = {
      method: req.method ?? "", path: hide(req.url ?? ""),
      headers: {
        accept: header(req.headers, "accept"),
        "content-type": header(req.headers, "content-type"),
        "mcp-method": header(req.headers, "mcp-method"),
        "mcp-protocol-version": header(req.headers, "mcp-protocol-version"),
        "mcp-session-id": req.headers["mcp-session-id"] !== undefined,
      },
      body: null,
      reply: { status: 0, contentType: null, body: "", open: true },
    };
    records.push(record);
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks);
      if (raw.length > 0) {
        try {
          record.body = JSON.parse(hide(raw.toString("utf8")));
        } catch {
          record.body = "<not JSON>";
        }
      }
      const up = request({
        host: "127.0.0.1", port: innerPort, method: req.method, path: req.url, setHost: false,
        headers: { ...req.headers, host: `127.0.0.1:${innerPort}` },
      }, (upRes) => {
        record.reply.status = upRes.statusCode ?? 0;
        record.reply.contentType = header(upRes.headers, "content-type");
        res.writeHead(upRes.statusCode ?? 502, upRes.headers);
        res.flushHeaders();
        upRes.on("data", (c: Buffer) => {
          record.reply.body += hide(c.toString("utf8"));
          res.write(c);
        });
        upRes.on("end", () => {
          record.reply.open = false;
          res.end();
        });
      });
      up.on("error", () => res.destroy());
      res.on("close", () => up.destroy());
      up.end(raw);
    });
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  const port = (http.address() as AddressInfo).port;
  const endpoint: PermissionEndpoint = {
    urlFor(taskId, route) {
      const url = new URL(inner.urlFor(taskId, route));
      innerPort = url.port;
      url.port = String(port);
      return url.href;
    },
    stopped: () => inner.stopped(),
    close: () => inner.close(),
  };
  return {
    endpoint,
    async write(folder: string) {
      await mkdir(folder, { recursive: true });
      for (const [i, r] of records.entries()) {
        await writeFile(join(folder, `${String(i + 1).padStart(2, "0")}.json`), JSON.stringify(r, null, 2) + "\n");
      }
    },
    close() {
      const done = new Promise<void>((resolve) => http.close(() => resolve()));
      http.closeAllConnections();
      return done;
    },
  };
}

// A loopback port the OS says is free now.
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

// Sets CLAUDE_CONFIG_DIR and HOME to new, empty temp folders for one test, so the person's own configuration and
// login are never used, and gives back what puts them as they were. It throws, before anything is started, unless
// both are set to folders inside the system's temp folder that hold nothing.
async function tempClaudeConfig(): Promise<() => Promise<void>> {
  const root = await mkdtemp(join(tmpdir(), "lobby-live-config-"));
  const config = join(root, "config");
  const home = join(root, "home");
  await mkdir(config);
  await mkdir(home);
  const saved = { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, HOME: process.env.HOME };
  const restore = async () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  };
  process.env.CLAUDE_CONFIG_DIR = config;
  process.env.HOME = home;
  const temp = (await realpath(tmpdir())) + sep;
  for (const folder of [process.env.CLAUDE_CONFIG_DIR, process.env.HOME]) {
    if (!(await realpath(folder)).startsWith(temp) || (await readdir(folder)).length > 0) {
      await restore();
      throw new Error("CLAUDE_CONFIG_DIR or HOME is not a new, empty folder inside the system's temp folder");
    }
  }
  return restore;
}

describe.skipIf(!live || recordTo !== undefined)("Claude Code, live", () => {
  it("a read-only session in a temp folder answers two prompts, each ending done completed", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "lobby-live-"));
    const endpoint = await startPermissionEndpoint(new PermissionBroker());
    const session = claudeCodeConnector({ endpoint, model: () => "sonnet" }).openSession({ cwd, mode: "read-only" });
    try {
      const first = await turn(session, "Reply with the single word: ready");
      expect(first.at(-1)).toEqual({ type: "done", outcome: "completed" });
      const second = await turn(session, "Reply with the single word: again");
      expect(second.at(-1)).toEqual({ type: "done", outcome: "completed" });
    } finally {
      await session.close();
      await endpoint.close();
      await rm(cwd, { recursive: true, force: true });
    }
  }, 300_000);

  // Run in a temp configuration of its own, so the program is signed in only if the person signed it in there.
  it("the task lists Lobby's tools and add_widget runs after Allow", async () => {
    const restoreConfig = await tempClaudeConfig();
    try {
      const cwd = await mkdtemp(join(tmpdir(), "lobby-live-"));
      const endpoint = await startPermissionEndpoint(new PermissionBroker());
      const ran: string[] = [];
      const commands: Commands = {
        run: async (name) => { ran.push(name); return { ok: true, value: { widgets: [{ id: "weather", size: "medium" }] } }; },
        onBoardChange: () => () => {},
      };
      const server = await startConnectorServer({ commands, port: await freePort(), token: randomBytes(32).toString("hex") });
      const scope = server.scopeFor({ board: true, microapps: [] });
      const asked: string[] = [];
      const session = claudeCodeConnector({ endpoint, model: () => "sonnet" }).openSession({ cwd, mode: "read-only", lobbyTools: { url: scope.url } });
      try {
        const events = await turn(session, 'Call the add_widget tool of the lobby MCP server once, with id "weather". Do nothing else.', async (ask) => {
          asked.push(ask.toolName);
          return { allow: ask.toolName === "mcp__lobby__add_widget" };
        });
        expect(events).toContainEqual(expect.objectContaining({ type: "tool", name: "mcp__lobby__add_widget", status: "completed" }));
        expect(asked).toContain("mcp__lobby__add_widget");
        expect(ran).toContain("add_widget");
      } finally {
        await session.close();
        scope.close();
        await server.close();
        await endpoint.close();
        await rm(cwd, { recursive: true, force: true });
      }
    } finally {
      await restoreConfig();
    }
  }, 300_000);

  it("Allow lets the file be written", async () => {
    const endpoint = await startPermissionEndpoint(new PermissionBroker());
    try {
      const { events, written } = await acting(endpoint, async () => ({ allow: true }));
      expect(written).toBe(true);
      expect(events.at(-1)).toEqual({ type: "done", outcome: "completed" });
    } finally {
      await endpoint.close();
    }
  }, 180_000);

  it("Deny leaves it absent and the turn still ends done completed", async () => {
    const endpoint = await startPermissionEndpoint(new PermissionBroker());
    try {
      const { events, written } = await acting(endpoint, async () => ({ allow: false }));
      expect(written).toBe(false);
      expect(events.at(-1)).toEqual({ type: "done", outcome: "completed" });
    } finally {
      await endpoint.close();
    }
  }, 180_000);

  it("an Allow given after 40 s still lets the file be written", async () => {
    const endpoint = await startPermissionEndpoint(new PermissionBroker());
    try {
      const { events, written } = await acting(endpoint, () => new Promise((resolve) => setTimeout(() => resolve({ allow: true }), 40_000)));
      expect(written).toBe(true);
      expect(events.at(-1)).toEqual({ type: "done", outcome: "completed" });
    } finally {
      await endpoint.close();
    }
  }, 300_000);
});

describe.skipIf(!live || recordTo === undefined)("Claude Code, live, recording the MCP exchange", () => {
  it("records each request an allowed acting session makes, and the merged endpoint's reply", async () => {
    const inner = await startPermissionEndpoint(new PermissionBroker());
    const relayed = await relay(inner);
    try {
      const { events, written } = await acting(relayed.endpoint, async () => ({ allow: true }));
      // The child has exited by now, so every request it made, a trailing one included, has reached the relay.
      await relayed.write(recordTo as string);
      expect(written).toBe(true);
      expect(events.at(-1)).toEqual({ type: "done", outcome: "completed" });
    } finally {
      await relayed.close();
      await inner.close();
    }
  }, 180_000);
});
