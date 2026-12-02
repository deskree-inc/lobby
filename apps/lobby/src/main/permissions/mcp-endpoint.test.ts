import { readFileSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readlink, realpath, rm, symlink } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { PermissionAsk } from "../connectors/types";
import { PermissionBroker } from "./broker";
import { OUTSIDE, startPermissionEndpoint, type EndpointOptions, type PermissionEndpoint } from "./mcp-endpoint";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "../../../test/fixtures/claude-code");
const fixture = (name: string): unknown => JSON.parse(readFileSync(join(fixtures, name), "utf8"));

const open: { endpoint: PermissionEndpoint; clients: Client[] }[] = [];

async function start(options?: EndpointOptions) {
  const broker = new PermissionBroker();
  const endpoint = await startPermissionEndpoint(broker, options);
  const entry = { endpoint, clients: [] as Client[] };
  open.push(entry);
  const connect = async (url: string) => {
    const client = new Client({ name: "endpoint-test", version: "0.0.0" });
    entry.clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL(url)));
    return client;
  };
  return { broker, endpoint, connect };
}

// Answers each ask as it arrives through the broker, the endpoint's default route.
function answerEvery(broker: PermissionBroker, allow: boolean) {
  broker.onChange((pending) => {
    for (const a of pending) broker.answer(a.id, allow);
  });
}

function rawPost(url: string, headers: Record<string, string>): Promise<number> {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  return new Promise((resolve, reject) => {
    const req = request(url, {
      method: "POST",
      setHost: false,
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end(body);
  });
}

afterEach(async () => {
  for (const { endpoint, clients } of open.splice(0)) {
    for (const client of clients) await client.close().catch(() => {});
    await endpoint.close();
  }
});

describe("Endpoint", () => {
  it("the reply for allow equals permission-reply-allow.json", async () => {
    const { broker, endpoint, connect } = await start();
    answerEvery(broker, true);
    const client = await connect(endpoint.urlFor("task-1"));
    const reply = await client.callTool({ name: "approve", arguments: fixture("permission-request.json") as Record<string, unknown> });
    expect(reply).toEqual(fixture("permission-reply-allow.json"));
  });

  it("for deny equals permission-reply-deny.json", async () => {
    const { broker, endpoint, connect } = await start();
    const asked: string[] = [];
    broker.onChange((pending) => asked.push(...pending.map((a) => `${a.taskId} ${a.toolName}`)));
    answerEvery(broker, false);
    const client = await connect(endpoint.urlFor("task-1"));
    const reply = await client.callTool({ name: "approve", arguments: fixture("permission-request.json") as Record<string, unknown> });
    expect(reply).toEqual(fixture("permission-reply-deny.json"));
    const text = (reply.content as { text: string }[])[0].text;
    expect(JSON.parse(text)).toEqual({ behavior: "deny", message: "The person denied this." });
    expect(asked).toEqual(["task-1 Write"]);
  });

  it("stopped is false while serving and true after close", async () => {
    const { endpoint, connect } = await start();
    expect(endpoint.stopped()).toBe(false);
    const client = await connect(endpoint.urlFor("task-1"));
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(["approve"]);
    expect(endpoint.stopped()).toBe(false);
    await endpoint.close();
    expect(endpoint.stopped()).toBe(true);
    await endpoint.close();
    expect(endpoint.stopped()).toBe(true);
  });

  it("a wrong task URL gets no tool", async () => {
    const { endpoint, connect } = await start();
    const url = new URL(endpoint.urlFor("task-1"));
    expect(url.hostname).toBe("127.0.0.1");
    expect(url.pathname).toMatch(/^\/mcp\/[0-9a-f]{64}$/);
    expect(endpoint.urlFor("task-1")).toBe(url.href);
    expect(endpoint.urlFor("task-2")).not.toBe(url.href);
    const wrong = new URL(url.href);
    wrong.pathname = `/mcp/${"0".repeat(64)}`;
    await expect(connect(wrong.href)).rejects.toThrow();
    wrong.pathname = "/mcp";
    await expect(connect(wrong.href)).rejects.toThrow();
    expect(await rawPost(wrong.href, { host: url.host })).toBe(404);
  });

  it("a request with an Origin header is refused", async () => {
    const { endpoint } = await start();
    const url = new URL(endpoint.urlFor("task-1"));
    expect(await rawPost(url.href, { host: url.host, origin: "http://example.test" })).toBe(403);
    expect(await rawPost(url.href, { host: url.host, origin: "null" })).toBe(403);
    // The headers Task 1 recorded from claude: Host is the address as given, and no Origin.
    expect(await rawPost(url.href, { host: url.host })).not.toBe(403);
  });

  it("a request whose Host header is not loopback is refused", async () => {
    const { endpoint } = await start();
    const url = new URL(endpoint.urlFor("task-1"));
    expect(await rawPost(url.href, { host: `example.test:${url.port}` })).toBe(403);
    expect(await rawPost(url.href, { host: `localhost:${url.port}` })).toBe(403);
    expect(await rawPost(url.href, { host: "127.0.0.1" })).toBe(403);
    expect(await rawPost(url.href, { host: url.host })).not.toBe(403);
  });
});

describe("Summary", () => {
  // Each a real path in its own temp folder.
  const made: string[] = [];
  afterEach(async () => {
    for (const path of made.splice(0)) await rm(path, { recursive: true, force: true });
  });
  async function folder(): Promise<string> {
    const path = await realpath(await mkdtemp(join(tmpdir(), "lobby-perm-summary-")));
    made.push(path);
    return path;
  }

  // An approve client for one task whose working folder is work and whose granted folders are folders. summaryOf
  // asks about a Write to a path and gives the ask's summary.
  async function asker(work: string, folders: string[], options?: EndpointOptions) {
    const { endpoint, connect } = await start(options);
    const asks: PermissionAsk[] = [];
    const client = await connect(endpoint.urlFor("task-1", {
      cwd: work,
      folders,
      onAsk: async (ask) => {
        asks.push(ask);
        return { allow: false };
      },
    }));
    const summaryOf = async (path: string) => {
      await client.callTool({ name: "approve", arguments: { tool_name: "Write", input: { file_path: path, content: "made-up" }, tool_use_id: "toolu_made_up" } });
      return asks.at(-1)?.summary;
    };
    return { asks, summaryOf };
  }

  // The file calls the summary makes, each recorded and then made for real.
  function recording() {
    const looked: string[] = [];
    const fs = {
      lstat: ((path: string) => {
        looked.push(path);
        return lstat(path);
      }) as typeof lstat,
      readlink: ((path: string) => {
        looked.push(path);
        return readlink(path);
      }) as typeof readlink,
    };
    return { looked, fs };
  }

  it("an edit inside a granted folder is summarised as inside, and a symlink out of it as outside", async () => {
    const work = await folder();
    const granted = await folder();
    const outside = await folder();
    await mkdir(join(granted, "sub"));
    await symlink(outside, join(granted, "link"));
    await symlink(join(outside, "new.txt"), join(granted, "dangling"));
    await symlink(join(granted, "sub"), join(granted, "inner"));
    const { asks, summaryOf } = await asker(work, [granted]);

    expect(await summaryOf(join(granted, "note.txt"))).toBe(join(granted, "note.txt"));
    const through = await summaryOf(join(granted, "link", "secret.txt"));
    expect(through).toBe(OUTSIDE + join(granted, "link", "secret.txt"));
    expect(through?.startsWith(`${granted}/`)).toBe(false);
    expect(await summaryOf(join(granted, "dangling"))).toBe(OUTSIDE + join(granted, "dangling"));
    // A link that stays inside the task's folders is followed.
    expect(await summaryOf(join(granted, "inner", "n.txt"))).toBe(join(granted, "sub", "n.txt"));
    expect(await summaryOf(join(work, "here.txt"))).toBe("here.txt");
    expect(asks).toHaveLength(5);
  });

  it("a path with .. after a link is shown as given and marked outside", async () => {
    const work = await folder();
    const outside = await folder();
    await mkdir(join(outside, "deep"));
    await symlink(join(outside, "deep"), join(work, "link"));
    const { looked, fs } = recording();
    const { summaryOf } = await asker(work, [], { fs });

    // Whether the harness takes link/.. as the work folder or as outside, the person sees the path as it was sent.
    for (const path of [`${work}/link/../x.txt`, `${work}/./x.txt`, `${work}//x.txt`, `${work}/x.txt/`]) {
      expect(await summaryOf(path)).toBe(OUTSIDE + path);
    }
    expect(looked).toEqual([]);
  });

  it("a relative path is marked outside", async () => {
    const work = await folder();
    const { looked, fs } = recording();
    const { summaryOf } = await asker(work, [], { fs });

    for (const path of ["x.txt", "../x.txt", "~/x.txt"]) expect(await summaryOf(path)).toBe(OUTSIDE + path);
    expect(looked).toEqual([]);
  });

  it("a dangling link is shown as outside", async () => {
    const work = await folder();
    const outside = await folder();
    await symlink(join(outside, "new.txt"), join(work, "dangling"));
    await symlink(join(work, "missing", "new.txt"), join(work, "inside"));
    const { summaryOf } = await asker(work, []);

    expect(await summaryOf(join(work, "dangling"))).toBe(OUTSIDE + join(work, "dangling"));
    // One whose target stays in the work folder is shown where the write lands.
    expect(await summaryOf(join(work, "inside"))).toBe(join("missing", "new.txt"));
  });

  it("a path outside the task's folders is not resolved", async () => {
    const work = await folder();
    const granted = await folder();
    const { looked, fs } = recording();
    const { summaryOf } = await asker(work, [granted], { fs });

    for (const path of ["/net/made-up-host/notes.txt", `${work}-sibling/notes.txt`]) {
      expect(await summaryOf(path)).toBe(OUTSIDE + path);
    }
    expect(looked).toEqual([]);
    expect(await summaryOf(join(granted, "notes.txt"))).toBe(join(granted, "notes.txt"));
    expect(looked).toEqual([join(granted, "notes.txt")]);
  });

  it("a link inside a granted folder that points to an outside path is not looked up", async () => {
    const work = await folder();
    const granted = await folder();
    await mkdir(join(granted, "sub"));
    await symlink("/net/made-up-host/share", join(granted, "out"));
    await symlink("../..", join(granted, "sub", "up"));
    const { looked, fs } = recording();
    const { summaryOf } = await asker(work, [granted], { fs });

    expect(await summaryOf(join(granted, "out", "x.txt"))).toBe(OUTSIDE + join(granted, "out", "x.txt"));
    expect(await summaryOf(join(granted, "sub", "up", "x.txt"))).toBe(OUTSIDE + join(granted, "sub", "up", "x.txt"));
    // Only the links themselves, inside the granted folder, were read: never their targets.
    expect(looked).toEqual([
      join(granted, "out"), join(granted, "out"),
      join(granted, "sub"), join(granted, "sub", "up"), join(granted, "sub", "up"),
    ]);
  });

  it("a slow filesystem call does not hold the ask", async () => {
    const work = await folder();
    const slow = (() => new Promise(() => {})) as unknown as typeof lstat;
    const { asks, summaryOf } = await asker(work, [], { fs: { lstat: slow }, resolveMs: 50 });
    const began = Date.now();
    expect(await summaryOf(join(work, "notes.txt"))).toBe(OUTSIDE + join(work, "notes.txt"));
    expect(Date.now() - began).toBeLessThan(2_000);
    expect(asks).toHaveLength(1);
  });
});
