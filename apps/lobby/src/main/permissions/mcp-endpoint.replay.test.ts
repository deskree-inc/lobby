import { readdirSync, readFileSync } from "node:fs";
import { request, type IncomingMessage } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { PermissionBroker } from "./broker";
import { startPermissionEndpoint, type PermissionEndpoint } from "./mcp-endpoint";

// What the real `claude` program and the merged endpoint said to each other, one request per file, scrubbed.
const exchange = join(dirname(fileURLToPath(import.meta.url)), "../../../test/fixtures/claude-code/mcp-exchange");
type Recorded = {
  method: string; path: string;
  headers: Record<"accept" | "content-type" | "mcp-method" | "mcp-protocol-version", string | null> & { "mcp-session-id": boolean };
  body: unknown;
  reply: { status: number; contentType: string | null; body: string; open: boolean };
};
const recorded: Recorded[] = readdirSync(exchange).filter((f) => /^\d+\.json$/.test(f)).sort()
  .map((f) => JSON.parse(readFileSync(join(exchange, f), "utf8")));

// The JSON-RPC messages a reply carries: the JSON body, or the data lines of an event stream. Keep-alive comments
// are ignored, and the JSON-RPC id and any session id are set aside, since they differ from run to run.
function messages(contentType: string | null, body: string): unknown[] {
  if (body === "") return [];
  const texts = contentType === "text/event-stream"
    ? body.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim())
    : [body];
  return texts.map((text) => {
    const { id: _id, ...rest } = JSON.parse(text) as Record<string, unknown>;
    return JSON.parse(JSON.stringify(rest).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<session>"));
  });
}

// Answers each ask as it arrives through the broker, the endpoint's default route.
function answerEvery(broker: PermissionBroker, allow: boolean) {
  broker.onChange((pending) => {
    for (const a of pending) broker.answer(a.id, allow);
  });
}

const open: { endpoint: PermissionEndpoint; streams: IncomingMessage[] }[] = [];
afterEach(async () => {
  for (const { endpoint, streams } of open.splice(0)) {
    for (const s of streams) s.destroy();
    await endpoint.close();
  }
});

describe("Endpoint, replaying the recorded exchange", () => {
  it("each recorded request gets the recorded status and content type, and the JSON message its reply carries is equal once ids are set aside", async () => {
    expect(recorded.length).toBeGreaterThan(0);
    const broker = new PermissionBroker();
    answerEvery(broker, true);
    const endpoint = await startPermissionEndpoint(broker);
    const streams: IncomingMessage[] = [];
    open.push({ endpoint, streams });
    const url = new URL(endpoint.urlFor("task-1"));
    const token = url.pathname.slice("/mcp/".length);
    let sessionId: string | undefined;

    for (const r of recorded) {
      const headers: Record<string, string> = { host: url.host };
      for (const name of ["accept", "content-type", "mcp-method", "mcp-protocol-version"] as const) {
        const value = r.headers[name];
        if (value !== null) headers[name] = value;
      }
      if (r.headers["mcp-session-id"]) headers["mcp-session-id"] = sessionId ?? "";
      const res = await new Promise<IncomingMessage>((resolve, reject) => {
        const req = request({
          host: "127.0.0.1", port: url.port, method: r.method, path: r.path.replace("<token>", token), setHost: false, headers,
        }, resolve);
        req.on("error", reject);
        req.end(r.body === null ? undefined : JSON.stringify(r.body));
      });
      expect(res.statusCode, `${r.method} ${JSON.stringify(r.body)}`).toBe(r.reply.status);
      expect(res.headers["content-type"] ?? null).toBe(r.reply.contentType);
      const sid = res.headers["mcp-session-id"];
      if (typeof sid === "string") sessionId ??= sid;
      if (r.reply.open) {
        streams.push(res); // a stream the program left open: its end is not waited for
        continue;
      }
      let body = "";
      res.setEncoding("utf8");
      for await (const chunk of res) body += chunk;
      expect(messages(res.headers["content-type"] ?? null, body)).toEqual(messages(r.reply.contentType, r.reply.body));
    }
  });
});
