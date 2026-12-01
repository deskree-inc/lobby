// Experiment 4, step 1: a loopback MCP server with one tool, `approve`, that a
// launched `claude` calls as its permission prompt tool.
// For call n it saves the raw arguments to <out>/request-<n>.json, prints
// "CALL <n>", then waits for one line on stdin: "a" allow, "d" deny, or a number
// of seconds to sleep before allowing. It saves the tool result it returned to
// <out>/reply-<n>.json. Every HTTP request's method, path and headers are saved
// to <out>/http-<k>.json, and nothing is refused on Origin or Host: this server
// is here to observe them.
// Usage: node server.mjs <out folder> [reply shape]   (prints "PORT <port>")
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const out = process.argv[2];
if (!out) throw new Error("usage: node server.mjs <out folder> [reply shape]");
mkdirSync(out, { recursive: true });
const shapeName = process.argv[3] ?? "behavior";

// The reply shapes tried in step 3, in order. "behavior" is the plan's starting
// point; the program refused its deny and named the missing message, giving "message".
const shapes = {
  behavior: (allow) => ({ behavior: allow ? "allow" : "deny" }),
  message: (allow) => (allow ? { behavior: "allow" } : { behavior: "deny", message: "The person denied this." }),
};
const shape = shapes[shapeName];
if (!shape) throw new Error(`unknown reply shape ${shapeName}`);

const save = (name, value) => writeFileSync(`${out}/${name}`, JSON.stringify(value, null, 2) + "\n");

// Answers are queued, so a line written before the call arrives is still used.
const lines = [];
const waiting = [];
createInterface({ input: process.stdin }).on("line", (line) => {
  const w = waiting.shift();
  if (w) w(line.trim());
  else lines.push(line.trim());
});
const nextLine = () => (lines.length ? Promise.resolve(lines.shift()) : new Promise((r) => waiting.push(r)));

let calls = 0;
const makeServer = () => {
  const server = new Server({ name: "lobby_perm", version: "0.0.0" }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: "approve",
        description: "Asks the person whether a tool may run.",
        inputSchema: { type: "object", additionalProperties: true },
      },
    ],
  }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const n = ++calls;
    const args = request.params.arguments ?? {};
    save(`request-${n}.json`, { received_at: new Date().toISOString(), name: request.params.name, arguments: args });
    console.log(`CALL ${n}`);
    const line = await nextLine();
    const seconds = Number(line);
    if (line !== "a" && line !== "d" && !(line !== "" && Number.isFinite(seconds))) throw new Error(`bad answer ${line}`);
    if (line !== "a" && line !== "d") await new Promise((r) => setTimeout(r, seconds * 1000));
    const result = { content: [{ type: "text", text: JSON.stringify(shape(line !== "d")) }] };
    save(`reply-${n}.json`, { sent_at: new Date().toISOString(), shape: shapeName, result });
    console.log(`REPLIED ${n}`);
    return result;
  });
  return server;
};

// One transport per MCP session, found by its mcp-session-id header.
const transports = new Map();
let requests = 0;
const http = createServer(async (req, res) => {
  save(`http-${String(++requests).padStart(3, "0")}.json`, {
    received_at: new Date().toISOString(),
    method: req.method,
    url: req.url,
    headers: req.headers,
    origin_present: "origin" in req.headers,
  });
  if ((req.url ?? "").split("?")[0] !== "/mcp") {
    res.writeHead(404).end();
    return;
  }
  const id = req.headers["mcp-session-id"];
  let transport = typeof id === "string" ? transports.get(id) : undefined;
  if (!transport) {
    if (id) {
      res.writeHead(404).end();
      return;
    }
    transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (sid) => transports.set(sid, transport),
    });
    transport.onclose = () => transport.sessionId && transports.delete(transport.sessionId);
    await makeServer().connect(transport);
  }
  await transport.handleRequest(req, res);
});

http.listen(0, "127.0.0.1", () => console.log(`PORT ${http.address().port}`));
