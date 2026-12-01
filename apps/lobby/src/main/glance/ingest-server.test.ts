import { randomBytes } from "node:crypto";
import { request, type OutgoingHttpHeaders } from "node:http";
import { connect, Server, type AddressInfo } from "node:net";
import { networkInterfaces } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessId } from "../../shared/types";
import { startIngestServer, type IngestServer } from "./ingest-server";

const LIMIT = 256 * 1024;

let token: string;
let server: IngestServer;
let events: [HarnessId, unknown][];

beforeEach(async () => {
  token = randomBytes(32).toString("hex");
  events = [];
  server = await startIngestServer({ port: 0, token, onEvent: (harness, payload) => events.push([harness, payload]) });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await server.close();
});

interface Reply { status: number; body: Buffer }

// A plain node:http request, so Host and Origin are exactly what the test sets.
function send(opts: {
  method?: string; path?: string; headers?: OutgoingHttpHeaders; body?: string | Buffer; setHost?: boolean;
} = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request({
      host: "127.0.0.1", port: server.port, agent: false,
      method: opts.method ?? "POST",
      path: opts.path ?? `/hooks/claude-code/${token}`,
      headers: opts.headers,
      setHost: opts.setHost ?? true,
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    req.end(opts.body);
  });
}

const PAYLOAD = { hook_event_name: "Stop", session_id: "00000000-0000-4000-8000-000000000002", cwd: "/work/a" };

describe("startIngestServer", () => {
  it("valid post reaches onEvent and gets an empty 200", async () => {
    const reply = await send({ body: JSON.stringify(PAYLOAD), headers: { "content-type": "application/json" } });
    expect(reply.status).toBe(200);
    expect(reply.body.length).toBe(0);
    expect(events).toEqual([["claude-code", PAYLOAD]]);
  });

  it("accepts the localhost Host form and every harness id", async () => {
    for (const harness of ["claude-code", "codex", "cursor"] as const) {
      const reply = await send({
        path: `/hooks/${harness}/${token}`, headers: { host: `localhost:${server.port}` }, body: "{}",
      });
      expect(reply.status, harness).toBe(200);
    }
    expect(events.map(([h]) => h)).toEqual(["claude-code", "codex", "cursor"]);
  });

  it("wrong token gets 403 and no event", async () => {
    const wrong = [
      randomBytes(32).toString("hex"),
      token.slice(0, 63),
      `${token}0`,
      `${token.slice(0, 63)}x`,
    ];
    for (const t of wrong) {
      const reply = await send({ path: `/hooks/claude-code/${t}`, body: JSON.stringify(PAYLOAD) });
      expect(reply.status).toBe(403);
      expect(reply.body.length).toBe(0);
    }
    expect(events).toEqual([]);
  });

  it("oversized body gets 413", async () => {
    // A declared length over the limit is refused before any body is sent.
    const reply = await new Promise<Reply>((resolve, reject) => {
      const req = request({
        host: "127.0.0.1", port: server.port, agent: false, method: "POST", path: `/hooks/claude-code/${token}`,
        headers: { "content-length": String(LIMIT + 1) },
      }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks) });
          req.destroy();
        });
      });
      req.on("error", reject);
      req.flushHeaders();
    });
    expect(reply.status).toBe(413);
    expect(reply.body.length).toBe(0);
    expect(events).toEqual([]);
  });

  it("a streamed body with no declared length gets 413 once it passes the limit", async () => {
    const reply = await new Promise<Reply>((resolve, reject) => {
      let status: number | undefined;
      const chunks: Buffer[] = [];
      const done = () => resolve({ status: status ?? 0, body: Buffer.concat(chunks) });
      const req = request({
        host: "127.0.0.1", port: server.port, agent: false, method: "POST", path: `/hooks/claude-code/${token}`,
        headers: { "transfer-encoding": "chunked" },
      }, (res) => {
        status = res.statusCode;
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", done);
        res.on("error", done);
      });
      // The server stops reading, so the rest of the write may fail; that counts only once the status arrived.
      req.on("error", (error) => (status === undefined ? reject(error) : done()));
      req.write(Buffer.alloc(LIMIT, 0x20));
      req.end(Buffer.alloc(1024, 0x20));
    });
    expect(reply.status).toBe(413);
    expect(reply.body.length).toBe(0);
    expect(events).toEqual([]);
  });

  it("a body of exactly 256 KB is accepted", async () => {
    const head = '{"pad":"';
    const body = `${head}${"x".repeat(LIMIT - head.length - 2)}"}`;
    expect(Buffer.byteLength(body)).toBe(LIMIT);
    expect((await send({ body })).status).toBe(200);
    expect((await send({ body, headers: { "transfer-encoding": "chunked" } })).status).toBe(200);
    expect(events).toHaveLength(2);
  });

  it("server is not reachable on a non-loopback address", async () => {
    await server.close();
    const listen = vi.spyOn(Server.prototype, "listen");
    server = await startIngestServer({ port: 0, token, onEvent: () => {} });
    expect(listen).toHaveBeenCalledTimes(1);
    const bound = (listen.mock.contexts[0] as Server).address() as AddressInfo;
    expect(bound.address).toBe("127.0.0.1");
    expect(bound.port).toBe(server.port);

    const others = Object.values(networkInterfaces())
      .flat()
      .filter((i) => i !== undefined && i.family === "IPv4" && !i.internal)
      .map((i) => i!.address);
    for (const host of [...others, "::1"]) {
      expect(await reachable(host, server.port), host).toBe(false);
    }
    expect(await reachable("127.0.0.1", server.port)).toBe(true);
  });

  it("a request with an Origin header gets 403 and no event", async () => {
    for (const origin of ["http://example.test", "null", ""]) {
      const reply = await send({ headers: { origin }, body: JSON.stringify(PAYLOAD) });
      expect(reply.status, origin).toBe(403);
      expect(reply.body.length).toBe(0);
    }
    expect(events).toEqual([]);
  });

  it("a request with a foreign Host header gets 403 and no event", async () => {
    const port = server.port;
    const hosts = ["example.test", `example.test:${port}`, "127.0.0.1", `127.0.0.1:${port + 1}`, `0.0.0.0:${port}`,
      `[::1]:${port}`, `localhost.example.test:${port}`];
    for (const host of hosts) {
      const reply = await send({ headers: { host }, body: JSON.stringify(PAYLOAD) });
      expect(reply.status, host).toBe(403);
      expect(reply.body.length).toBe(0);
    }
    const missing = await send({ setHost: false, body: JSON.stringify(PAYLOAD) });
    expect(missing.status).toBe(403);
    expect(missing.body.length).toBe(0);
    expect(events).toEqual([]);
  });

  it("an Origin request with a wrong token and a wrong path still gets 403", async () => {
    const wrongToken = await send({ path: `/hooks/claude-code/${"0".repeat(64)}`, headers: { origin: "http://example.test" } });
    const wrongPath = await send({ path: "/nowhere", headers: { origin: "http://example.test" } });
    const foreignHost = await send({ path: "/nowhere", headers: { host: "example.test" } });
    expect([wrongToken.status, wrongPath.status, foreignHost.status]).toEqual([403, 403, 403]);
    expect([wrongToken.body.length, wrongPath.body.length, foreignHost.body.length]).toEqual([0, 0, 0]);
    expect(events).toEqual([]);
  });

  it("an unknown harness id and a GET both get 404 and no event", async () => {
    const replies = await Promise.all([
      send({ path: `/hooks/other/${token}`, body: "{}" }),
      send({ method: "GET", path: `/hooks/claude-code/${token}` }),
      send({ path: "/", body: "{}" }),
      send({ path: `/hooks/claude-code/${token}/extra`, body: "{}" }),
      send({ path: `/hooks/claude-code/${token}?x=1`, body: "{}" }),
    ]);
    for (const reply of replies) {
      expect(reply.status).toBe(404);
      expect(reply.body.length).toBe(0);
    }
    expect(events).toEqual([]);
  });

  it("a body that is not JSON gets 400 and no event", async () => {
    for (const body of ["not json", "", '{"a":']) {
      const reply = await send({ body });
      expect(reply.status, body).toBe(400);
      expect(reply.body.length).toBe(0);
    }
    expect(events).toEqual([]);
  });

  it("close resolves while a client holds a keep-alive connection", async () => {
    const socket = connect({ host: "127.0.0.1", port: server.port });
    await new Promise<void>((resolve) => socket.once("connect", () => resolve()));
    socket.write(`POST /hooks/claude-code/${token} HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nContent-Length: 2\r\n\r\n{}`);
    await new Promise<void>((resolve) => socket.once("data", () => resolve()));
    await server.close();
    socket.destroy();
    expect(events).toHaveLength(1);
    server = await startIngestServer({ port: 0, token, onEvent: () => {} });
  });

  it("rejects when the port is taken, and does not move to another", async () => {
    await expect(startIngestServer({ port: server.port, token, onEvent: () => {} })).rejects.toMatchObject({
      code: "EADDRINUSE",
    });
  });
});

function reachable(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port, timeout: 2_000 });
    socket.once("connect", () => { socket.destroy(); resolve(true); });
    socket.once("error", () => resolve(false));
    socket.once("timeout", () => { socket.destroy(); resolve(false); });
  });
}
