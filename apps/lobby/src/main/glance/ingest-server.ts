// The loopback endpoint the hook-forwarding script posts each harness's hook payload to.
import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { HarnessId } from "../../shared/types";

export interface IngestServer { port: number; close(): Promise<void> }

const MAX_BODY = 256 * 1024;
const HARNESSES: readonly string[] = ["claude-code", "codex", "cursor", "opencode"] satisfies HarnessId[];
const HOOK_PATH = /^\/hooks\/([^/?#]+)\/([^/?#]+)$/;

export async function startIngestServer(opts: {
  port: number; token: string;
  onEvent(harness: HarnessId, payload: unknown): void;
}): Promise<IngestServer> {
  const token = Buffer.from(opts.token);
  // Node would answer a missing Host itself with a 400; this endpoint refuses it with a 403 like any foreign Host.
  const server = createServer({ requireHostHeader: false }, (req, res) => {
    const port = (server.address() as AddressInfo).port;
    // A browser page always sends Origin and can only reach this as a foreign Host (DNS rebinding):
    // both are refused before the path or token is looked at.
    if (req.headers.origin !== undefined) return reply(res, 403);
    const host = req.headers.host;
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return reply(res, 403);

    const match = req.method === "POST" ? HOOK_PATH.exec(req.url ?? "") : null;
    if (match === null || !HARNESSES.includes(match[1])) return reply(res, 404);
    const given = Buffer.from(match[2]);
    if (given.length !== token.length || !timingSafeEqual(given, token)) return reply(res, 403);

    if (Number(req.headers["content-length"] ?? 0) > MAX_BODY) return reply(res, 413, true);
    readBody(req, res, (body) => {
      let payload: unknown;
      try {
        payload = JSON.parse(body.toString("utf8"));
      } catch {
        return reply(res, 400);
      }
      opts.onEvent(match[1] as HarnessId, payload);
      reply(res, 200);
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  return {
    port: (server.address() as AddressInfo).port,
    close: () => new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}

// Every reply is empty, so none can carry a decision or echo the request.
function reply(res: ServerResponse, status: number, close = false): void {
  if (close) res.setHeader("connection", "close");
  res.writeHead(status).end();
}

// Counts the body as it streams and stops reading the moment it passes the limit.
function readBody(req: IncomingMessage, res: ServerResponse, done: (body: Buffer) => void): void {
  const chunks: Buffer[] = [];
  let size = 0;
  let over = false;
  req.on("data", (chunk: Buffer) => {
    if (over) return;
    size += chunk.length;
    if (size > MAX_BODY) {
      over = true;
      chunks.length = 0;
      req.pause();
      reply(res, 413, true);
      return;
    }
    chunks.push(chunk);
  });
  req.on("end", () => {
    if (!over) done(Buffer.concat(chunks));
  });
  // A client that goes away mid-body gets nothing.
  req.on("error", () => {});
}
