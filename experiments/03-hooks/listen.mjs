// Experiment 3 listener: saves every hook body posted to /http or /script.
// Usage: node listen.mjs [port]   (default 47823, the port in hooks.json and the address file)
import { createServer } from "node:http";
import { mkdirSync, writeFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "captured");
mkdirSync(out, { recursive: true });
const port = Number(process.argv[2] ?? 47823);

// Carry on numbering after files already captured, so a restart never overwrites one.
let n = readdirSync(out).filter((f) => /^\d+-/.test(f)).length;

const server = createServer((req, res) => {
  const path = (req.url ?? "").split("?")[0];
  if (req.method !== "POST" || (path !== "/http" && path !== "/script")) {
    res.writeHead(404).end();
    return;
  }
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const receivedMs = Date.now();
    const raw = Buffer.concat(chunks).toString("utf8");
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      body = { unparsed: raw };
    }
    const event = String(body.hook_event_name ?? "unknown").replace(/[^A-Za-z]/g, "");
    const name = `${String(++n).padStart(4, "0")}-${path.slice(1)}-${event}.json`;
    const headers = {
      host: req.headers.host,
      origin: req.headers.origin ?? null,
      "content-type": req.headers["content-type"] ?? null,
      "user-agent": req.headers["user-agent"] ?? null,
    };
    writeFileSync(
      join(out, name),
      JSON.stringify({ received_ms: receivedMs, received_at: new Date(receivedMs).toISOString(), path, headers, body }, null, 2),
    );
    console.log(`${new Date(receivedMs).toISOString().slice(11, 23)} ${path.padEnd(7)} ${event} ${body.session_id ?? ""}`);
    res.writeHead(200).end();
  });
});

server.listen(port, "127.0.0.1", () => console.log(`listening on 127.0.0.1:${port}, saving to ${out}`));
