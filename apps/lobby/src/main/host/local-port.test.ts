import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { localInit, localPath, sendLocal } from "./local-port";

describe("localPath", () => {
  it("takes an absolute path with a query", () => {
    expect(localPath("/api/info")).toBe("/api/info");
    expect(localPath("/api/messages?limit=200")).toBe("/api/messages?limit=200");
  });

  it("refuses anything that could name another host or break the request line", () => {
    for (const bad of ["api/info", "//evil.example/x", "http://127.0.0.1/x", "/a\\b", "/a b", "/a\r\nHost: x", "/é", `/${"a".repeat(2048)}`, 7, undefined]) {
      expect(localPath(bad), String(bad)).toBeUndefined();
    }
  });
});

describe("localInit", () => {
  it("defaults to a GET with no headers", () => {
    expect(localInit(undefined)).toEqual({ method: "GET", headers: {} });
  });

  it("keeps a method, plain headers and a text body", () => {
    expect(localInit({ method: "post", headers: { "Content-Type": "application/json", "x-obysphere-auth": "s" }, body: "{}" }))
      .toEqual({ method: "POST", headers: { "content-type": "application/json", "x-obysphere-auth": "s" }, body: "{}" });
  });

  it("refuses headers that say who is calling or how the connection runs", () => {
    for (const name of ["Host", "Origin", "Referer", "Cookie", "Connection", "Content-Length", "Transfer-Encoding", "Upgrade", "Proxy-Authorization", "Sec-Fetch-Site"]) {
      expect(localInit({ headers: { [name]: "x" } }), name).toBeUndefined();
    }
  });

  it("refuses a value that would start another header, and anything not plain", () => {
    expect(localInit({ headers: { "x-a": "1\r\nCookie: y" } })).toBeUndefined();
    expect(localInit({ headers: { "x a": "1" } })).toBeUndefined();
    expect(localInit({ headers: { "x-a": 1 } })).toBeUndefined();
    expect(localInit({ method: "CONNECT" })).toBeUndefined();
    expect(localInit({ body: {} })).toBeUndefined();
    expect(localInit({ body: "x".repeat(1024 * 1024 + 1) })).toBeUndefined();
    expect(localInit([])).toBeUndefined();
    expect(localInit("GET")).toBeUndefined();
  });
});

describe("sendLocal", () => {
  let server: Server | undefined;
  afterEach(() => new Promise<void>((done) => (server ? server.close(() => done()) : done())));

  // A program on 127.0.0.1 that answers with `answer`, keeping what each request sent.
  function program(answer: (res: import("node:http").ServerResponse) => void): Promise<{ port: number; seen: IncomingHttpHeaders[] }> {
    const seen: IncomingHttpHeaders[] = [];
    server = createServer((req, res) => {
      seen.push(req.headers);
      req.resume();
      req.on("end", () => answer(res));
    });
    return new Promise((ready) => server!.listen(0, "127.0.0.1", () => ready({ port: (server!.address() as AddressInfo).port, seen })));
  }

  it("sends as a program, not a browser page, and gives back status, type and text", async () => {
    const { port, seen } = await program((res) => { res.writeHead(200, { "content-type": "application/json" }); res.end('{"ok":true}'); });
    const r = await sendLocal(port, "/api/info", { method: "POST", headers: { "x-a": "1" }, body: "{}" });
    expect(r).toEqual({ ok: true, status: 200, type: "application/json", body: '{"ok":true}', truncated: false });
    expect(seen[0]!.origin).toBeUndefined();
    expect(seen[0]!.cookie).toBeUndefined();
    expect(Object.keys(seen[0]!).some((h) => h.startsWith("sec-"))).toBe(false);
    expect(seen[0]!["x-a"]).toBe("1");
  });

  it("never follows a redirect", async () => {
    const { port, seen } = await program((res) => { res.writeHead(302, { location: "http://example.com/" }); res.end(); });
    const r = await sendLocal(port, "/", { method: "GET", headers: {} });
    expect(r).toMatchObject({ ok: true, status: 302 });
    expect(seen).toHaveLength(1);
  });

  it("gives up on a program that never answers", async () => {
    const { port } = await program(() => undefined);
    expect(await sendLocal(port, "/", { method: "GET", headers: {} }, 100)).toEqual({ ok: false, reason: "Nothing answered in time." });
  });

  it("says when nothing is listening", async () => {
    const { port } = await program((res) => res.end());
    await new Promise<void>((done) => server!.close(() => done()));
    server = undefined;
    expect(await sendLocal(port, "/", { method: "GET", headers: {} })).toEqual({ ok: false, reason: `Nothing is listening on port ${port}.` });
  });
});
