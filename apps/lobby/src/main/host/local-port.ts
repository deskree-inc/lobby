// window.lobby.local.fetch(port, path, init): one HTTP request to a program on this Mac, sent by Lobby's main process.
// The page itself never reaches loopback (the network guard refuses it); main sends the request only to a port the
// microapp declares in "local" and the person switched on (one switch, "local", for all of them; weight strongest, off
// at first sight).
// The request goes to 127.0.0.1 over plain http, with no Origin, no cookie and no Sec-Fetch headers: it is from a
// program, not a browser page. A redirect is never followed. What comes back is the status, the content type and the
// body as text, capped; nothing else of the response.
import { request } from "node:http";

const LOCAL_TIMEOUT_MS = 30_000;
const LOCAL_MAX_BODY = 8 * 1024 * 1024;       // the response, as text
const MAX_SENT = 1024 * 1024;                        // the request's body
const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
// Headers the page may not set: they say who is calling or how the connection runs, and Lobby sets those.
const REFUSED = /^(host|origin|referer|cookie|connection|content-length|transfer-encoding|keep-alive|upgrade|proxy-.*|sec-.*)$/i;
const TOKEN = /^[!#$%&'*+.^_`|~0-9a-z-]{1,64}$/i;

export type LocalResult =
  | { ok: true; status: number; type: string; body: string; truncated: boolean }
  | { ok: false; reason: string };

export interface LocalInit { method: string; headers: Record<string, string>; body?: string }

// The path: absolute, no scheme or host, printable ASCII only (a page percent-encodes anything else), no backslash, at
// most 2 KB.
export function localPath(path: unknown): string | undefined {
  if (typeof path !== "string" || !/^\/[\x21-\x7e]*$/.test(path) || path.startsWith("//") || path.includes("\\") || path.length > 2048) return undefined;
  return path;
}

// init: none, or { method, headers, body }, each optional; anything else is refused whole.
export function localInit(init: unknown): LocalInit | undefined {
  if (init === undefined) return { method: "GET", headers: {} };
  if (typeof init !== "object" || init === null || Array.isArray(init)) return undefined;
  const { method = "GET", headers = {}, body } = init as Record<string, unknown>;
  if (typeof method !== "string" || !METHODS.has(method.toUpperCase())) return undefined;
  if (typeof headers !== "object" || headers === null || Array.isArray(headers)) return undefined;
  const sent: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers as Record<string, unknown>)) {
    // A value is tabs and printable ASCII only: Node refuses anything else, and a line break would start a header.
    if (!TOKEN.test(name) || REFUSED.test(name) || typeof value !== "string" || value.length > 4096 || !/^[\t\x20-\x7e]*$/.test(value)) return undefined;
    sent[name.toLowerCase()] = value;
  }
  if (body !== undefined && (typeof body !== "string" || Buffer.byteLength(body) > MAX_SENT)) return undefined;
  return { method: method.toUpperCase(), headers: sent, ...(body !== undefined ? { body } : {}) };
}

// The whole call has timeoutMs, however slowly an answer trickles in.
export function sendLocal(port: number, path: string, init: LocalInit, timeoutMs = LOCAL_TIMEOUT_MS): Promise<LocalResult> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (r: LocalResult) => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
    const body = init.body === undefined ? undefined : Buffer.from(init.body);
    let req: ReturnType<typeof request>;
    const timer = setTimeout(() => { req?.destroy(); finish({ ok: false, reason: "Nothing answered in time." }); }, timeoutMs);
    try { req = request({
      host: "127.0.0.1", port, path, method: init.method, agent: false,
      headers: { ...init.headers, ...(body ? { "content-length": String(body.length) } : {}) },
    }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0, truncated = false;
      res.on("data", (chunk: Buffer) => {
        if (truncated) return;
        if (size + chunk.length > LOCAL_MAX_BODY) { chunks.push(chunk.subarray(0, LOCAL_MAX_BODY - size)); truncated = true; res.destroy(); return; }
        chunks.push(chunk); size += chunk.length;
      });
      const end = () => finish({ ok: true, status: res.statusCode ?? 0, type: String(res.headers["content-type"] ?? ""),
        body: Buffer.concat(chunks).toString("utf8"), truncated });
      res.on("end", end);
      res.on("close", end);
      res.on("error", () => finish({ ok: false, reason: "The connection closed before the answer came." }));
    }); } catch { finish({ ok: false, reason: "Lobby couldn't send this request." }); return; }
    req.on("error", (error: NodeJS.ErrnoException) => finish({ ok: false,
      reason: error.code === "ECONNREFUSED" ? `Nothing is listening on port ${port}.` : "The connection closed before the answer came." }));
    req.end(body);
  });
}
