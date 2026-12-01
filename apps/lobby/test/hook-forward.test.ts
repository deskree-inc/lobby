import { execFile, spawn } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeIngestAddresses } from "../src/main/config";

const SCRIPT = fileURLToPath(new URL("../resources/hook-forward.sh", import.meta.url));
// Made-up test value, never a real token.
const TOKEN = "a".repeat(64);
const BODY = '{"hook_event_name":"Stop","session_id":"00000000-0000-4000-8000-000000000001"}';
const TIMEOUT = 10_000;

interface Received { method?: string; url?: string; headers: IncomingHttpHeaders; body: Buffer }
interface Run { code: number | null; stdout: string; stderr: string; ms: number }

let dir: string;
let servers: Server[];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lobby-forward-"));
  await copyFile(SCRIPT, join(dir, "hook-forward.sh"));
  servers = [];
});

afterEach(async () => {
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  await rm(dir, { recursive: true, force: true });
});

// A child never inherits this process's environment: it gets only these, plus what a test adds.
function baseEnv(extra: Record<string, string> = {}): Record<string, string> {
  return { PATH: "/usr/bin:/bin", HOME: dir, CURL_HOME: dir, XDG_CONFIG_HOME: dir, ...extra };
}

function run(file: string, args: string[], env: Record<string, string>, input: string): Promise<Run> {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    const child = spawn(file, args, { cwd: dir, env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr, ms: performance.now() - start }));
    child.stdin.end(input);
  });
}

function runScript(env: Record<string, string>, input = BODY): Promise<Run> {
  return run("/bin/sh", [join(dir, "hook-forward.sh"), "claude-code"], env, input);
}

// A loopback listener that records every request and lets the test decide when to reply.
async function listen(onRequest: (req: Received, res: ServerResponse) => void | Promise<void> = (_req, res) => { res.end(); }) {
  const received: Received[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const got = { method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks) };
      received.push(got);
      void onRequest(got, res);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { received, port: (server.address() as { port: number }).port };
}

function writeAddress(port: number): Promise<void> {
  return writeIngestAddresses(dir, { ingestPort: port, ingestToken: TOKEN, taskModel: "sonnet" }, ["claude-code"]);
}

async function exists(file: string): Promise<boolean> {
  return stat(file).then(() => true, () => false);
}

describe("hook-forward.sh", () => {
  it("with no listener it exits 0 within 2 seconds and prints nothing", async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const port = (closed.address() as { port: number }).port;
    await new Promise((resolve) => closed.close(resolve));
    await writeAddress(port);

    const result = await runScript(baseEnv());
    expect(result.code).toBe(0);
    expect(result.ms).toBeLessThan(2000);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
  }, TIMEOUT);

  it("with no address file it exits 0 and prints nothing", async () => {
    const bin = join(dir, "bin");
    const marker = join(dir, "curl-was-called");
    await mkdir(bin);
    await writeFile(join(bin, "curl"), `#!/bin/sh\n: > "${marker}"\n`, { mode: 0o755 });
    const env = baseEnv({ PATH: `${bin}:/usr/bin:/bin` });

    const result = await runScript(env);
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
    expect(await exists(marker)).toBe(false);

    // Control: with an address file, the same environment reaches the fake curl.
    await writeAddress(1);
    expect((await runScript(env)).code).toBe(0);
    expect(await exists(marker)).toBe(true);
  }, TIMEOUT);

  it("with a listener the posted body equals its standard input", async () => {
    const { received, port } = await listen();
    await writeAddress(port);

    const result = await runScript(baseEnv());
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
    expect(received.length).toBe(1);
    const [req] = received;
    expect(req.body.equals(Buffer.from(BODY, "utf8"))).toBe(true);
    expect(req.method).toBe("POST");
    expect(req.url === `/hooks/claude-code/${TOKEN}`).toBe(true);
    expect(req.headers.host).toBe(`127.0.0.1:${port}`);
    expect(Object.hasOwn(req.headers, "origin")).toBe(false);
    expect(req.headers["content-type"]).toBe("application/json");
  }, TIMEOUT);

  it("the token appears in no process's arguments while the post is in flight", async () => {
    const conf = join(dir, "ingest-claude-code.conf");
    let listed!: (seen: { sawCurl: boolean; sawToken: boolean } | undefined) => void;
    const listing = new Promise<{ sawCurl: boolean; sawToken: boolean } | undefined>((resolve) => { listed = resolve; });
    const { received, port } = await listen((_req, res) => {
      // The script's curl is still waiting for this reply, so it is in the listing.
      execFile("/bin/ps", ["-A", "-ww", "-o", "command="], { env: baseEnv(), maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
        const lines = error ? undefined : stdout.split("\n");
        listed(lines && { sawCurl: lines.some((line) => line.includes(conf)), sawToken: lines.some((line) => line.includes(TOKEN)) });
        res.end();
      });
    });
    await writeAddress(port);

    const result = await runScript(baseEnv());
    const seen = await listing;
    expect(result.code).toBe(0);
    expect(received.length).toBe(1);
    expect(seen?.sawCurl).toBe(true);
    expect(seen?.sawToken).toBe(false);
  }, TIMEOUT);

  it("a proxy variable and a personal curl settings file are ignored", async () => {
    const { received, port } = await listen();
    const proxy = await listen();
    await writeAddress(port);
    const proxyUrl = `http://127.0.0.1:${proxy.port}`;
    await writeFile(join(dir, ".curlrc"), `proxy = "${proxyUrl}"\nheader = "x-lobby-curlrc: read"\n`);
    const env = baseEnv({ http_proxy: proxyUrl, HTTP_PROXY: proxyUrl, all_proxy: proxyUrl, ALL_PROXY: proxyUrl });

    const result = await runScript(env);
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
    expect(received.length).toBe(1);
    expect(received[0].body.equals(Buffer.from(BODY, "utf8"))).toBe(true);
    expect(Object.hasOwn(received[0].headers, "x-lobby-curlrc")).toBe(false);
    expect(proxy.received.length).toBe(0);

    // Control: without -q and --noproxy, the same environment sends the post to the proxy, so the trap was live.
    const conf = join(dir, "ingest-claude-code.conf");
    await run("/usr/bin/curl", ["-s", "-m", "1", "-K", conf, "-X", "POST", "--data-binary", "@-"], env, BODY);
    expect(proxy.received.length).toBeGreaterThan(0);
    expect(received.length).toBe(1);
  }, TIMEOUT);
});
