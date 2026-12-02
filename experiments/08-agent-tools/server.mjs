// Experiment 8: a throwaway loopback MCP server with one tool, `lobby_ping`,
// for a Claude Code session that the person starts themselves.
// Hand-written on Node's own http, no packages, nothing from apps/lobby.
//
//   node server.mjs setup <folder> address|command|command2   make a test folder (see README)
//   node server.mjs serve <folder> [--slow <ms>] [--port <n>]   serve the address that setup wrote;
//                                                     --port rewrites the address file with a new port
//
// `setup` picks a free loopback port and a random secret, writes the address to
// <folder>/address with mode 0600, copies bridge.sh beside it, and writes
// <folder>/.mcp.json with one server, "lobby", in the form asked for:
//   address  {"type":"http","url":"http://127.0.0.1:<port>/<secret>/mcp"}
//   command  {"command":"<folder>/bridge.sh"}   (the secret is only in the 0600 file)
//   command2 the same, with bridge2.sh copied in as bridge.sh's place (it answers initialize and tools/list itself)
// `serve` answers on that address only (with --port, on a new port: the address
// file is rewritten, same secret, mode 0600, as Lobby would after a restart). Each request's method, the JSON-RPC
// method and the headers of interest are appended to captured/requests.jsonl
// beside this file. The secret and the path are never logged: a request is
// logged as path "secret" or "other". --slow holds each lobby_ping call for
// that long, so the process list can be read while a call is in flight.
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { appendFileSync, chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const kit = dirname(fileURLToPath(import.meta.url));
const [cmd, folderArg, ...rest] = process.argv.slice(2);
if (!folderArg || !["setup", "serve"].includes(cmd)) {
  console.error("usage: node server.mjs setup <folder> address|command|command2 | serve <folder> [--slow <ms>] [--port <n>]");
  process.exit(2);
}
const folder = resolve(folderArg);

function freePort() {
  return new Promise((ok, fail) => {
    const s = createServer();
    s.on("error", fail);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });
}

if (cmd === "setup") {
  const form = rest[0];
  if (!["address", "command", "command2"].includes(form)) throw new Error("form must be address, command or command2");
  mkdirSync(folder, { recursive: true });
  const url = `http://127.0.0.1:${await freePort()}/${randomBytes(24).toString("hex")}/mcp`;
  const addressFile = join(folder, "address");
  writeFileSync(addressFile, url + "\n", { mode: 0o600 });
  chmodSync(addressFile, 0o600);
  const bridge = join(folder, "bridge.sh");
  copyFileSync(join(kit, form === "command2" ? "bridge2.sh" : "bridge.sh"), bridge);
  chmodSync(bridge, 0o700);
  const entry = form === "address" ? { type: "http", url } : { command: bridge };
  writeFileSync(join(folder, ".mcp.json"), JSON.stringify({ mcpServers: { lobby: entry } }, null, 2) + "\n");
  console.log(`SETUP ${form} ${folder}`);
  process.exit(0);
}

// serve
const slowAt = rest.indexOf("--slow");
const slowMs = slowAt >= 0 ? Number(rest[slowAt + 1]) : 0;
const url = new URL(readFileSync(join(folder, "address"), "utf8").trim());
const portAt = rest.indexOf("--port");
if (portAt >= 0) {
  url.port = String(Number(rest[portAt + 1]));
  writeFileSync(join(folder, "address"), url.href + "\n", { mode: 0o600 });
}
const port = Number(url.port);
const secretPath = url.pathname;
mkdirSync(join(kit, "captured"), { recursive: true });
const logFile = join(kit, "captured", "requests.jsonl");
const log = (o) => appendFileSync(logFile, JSON.stringify({ t: new Date().toISOString(), ...o }) + "\n");

const OF_INTEREST = ["host", "origin", "user-agent", "content-type", "accept", "mcp-session-id", "mcp-protocol-version", "authorization", "cookie"];
const headersOfInterest = (h) => {
  const o = {};
  for (const k of OF_INTEREST) if (h[k] !== undefined) o[k] = k === "authorization" || k === "cookie" ? "<present>" : h[k];
  return o;
};

const TOOL = {
  name: "lobby_ping",
  description: "Experiment 8: returns the time on the machine Lobby runs on.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function answer(msg) {
  const { id, method, params } = msg;
  const ok = (result) => ({ jsonrpc: "2.0", id, result });
  switch (method) {
    case "initialize":
      return ok({
        protocolVersion: params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "lobby-experiment-8", version: "0.0.0" },
      });
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: [TOOL] });
    case "tools/call":
      if (params?.name !== TOOL.name) return { jsonrpc: "2.0", id, error: { code: -32602, message: "unknown tool" } };
      if (slowMs) await sleep(slowMs);
      return ok({ content: [{ type: "text", text: `lobby_ping: ${new Date().toISOString()}` }] });
    default:
      return { jsonrpc: "2.0", id, error: { code: -32601, message: "method not found" } };
  }
}

const server = createServer((req, res) => {
  const pathKind = req.url === secretPath ? "secret" : "other";
  const base = { http: req.method, path: pathKind, headers: headersOfInterest(req.headers) };
  const refuse = (status, why) => {
    log({ ...base, refused: status, why });
    res.writeHead(status).end();
  };
  if (pathKind !== "secret") return refuse(404, "path");
  if (req.headers.host !== `127.0.0.1:${port}`) return refuse(403, "host");
  if (req.headers.origin !== undefined) return refuse(403, "origin");
  if (req.method !== "POST") return refuse(405, "method");
  let body = "";
  req.setEncoding("utf8");
  req.on("data", (c) => (body += c));
  req.on("end", async () => {
    let msg;
    try {
      msg = JSON.parse(body);
    } catch {
      return refuse(400, "json");
    }
    log({ ...base, rpc: msg.method, tool: msg.params?.name });
    if (msg.id === undefined) return res.writeHead(202).end(); // a notification
    const reply = await answer(msg);
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(reply));
  });
});
server.listen(port, "127.0.0.1", () => {
  log({ event: "listening" });
  console.log(`LISTENING 127.0.0.1:${port}`);
});
