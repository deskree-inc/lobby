import { readFileSync } from "node:fs";
import { request } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { PermissionBroker } from "./broker";
import { startPermissionEndpoint, type PermissionEndpoint } from "./mcp-endpoint";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "../../../test/fixtures/claude-code");
const fixture = (name: string): unknown => JSON.parse(readFileSync(join(fixtures, name), "utf8"));

const open: { endpoint: PermissionEndpoint; clients: Client[] }[] = [];

async function start() {
  const broker = new PermissionBroker();
  const endpoint = await startPermissionEndpoint(broker);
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
