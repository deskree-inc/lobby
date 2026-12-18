// Runs resources/hook-forward.ps1, the Windows forwarder (ADR 0070), with Windows PowerShell on Windows, or with pwsh
// wherever it is installed. Skipped where neither is.
import { spawn, spawnSync } from "node:child_process";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeIngestAddresses } from "../src/main/config";

const SCRIPT = fileURLToPath(new URL("../resources/hook-forward.ps1", import.meta.url));
const SHELL = ["powershell.exe", "pwsh"].find((p) => spawnSync(p, ["-NoProfile", "-Command", "exit 0"], { stdio: "ignore" }).status === 0);
// Made-up test value, never a real token.
const TOKEN = "a".repeat(64);
const BODY = '{"hook_event_name":"Stop","note":"h\u00e9llo \u2713"}';

let dir: string;
let server: Server | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lobby-forward-ps-"));
  await copyFile(SCRIPT, join(dir, "hook-forward.ps1"));
});

afterEach(async () => {
  if (server) await new Promise((resolve) => server!.close(resolve));
  server = undefined;
  await rm(dir, { recursive: true, force: true });
});

function forward(harness: string, input: string): Promise<number | null> {
  return new Promise((resolve) => {
    const child = spawn(SHELL!, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", join(dir, "hook-forward.ps1"), harness],
      { stdio: ["pipe", "ignore", "ignore"], windowsHide: true });
    child.stdin.end(input);
    child.on("exit", (code) => resolve(code));
  });
}

function listen(): Promise<{ port: number; got: { url?: string; headers?: IncomingHttpHeaders; body?: string }[] }> {
  const got: { url?: string; headers?: IncomingHttpHeaders; body?: string }[] = [];
  return new Promise((resolve) => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => { got.push({ url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString("utf8") }); res.end(); });
    });
    server.listen(0, "127.0.0.1", () => resolve({ port: (server!.address() as { port: number }).port, got }));
  });
}

describe.skipIf(SHELL === undefined)("hook-forward.ps1", () => {
  it("posts the hook's input, byte for byte, to the harness's address as JSON, and exits 0", async () => {
    const { port, got } = await listen();
    await writeIngestAddresses(dir, { ingestPort: port, ingestToken: TOKEN, taskModel: "sonnet" }, ["claude-code"]);
    expect(await forward("claude-code", BODY)).toBe(0);
    expect(got).toHaveLength(1);
    expect(got[0].url).toBe(`/hooks/claude-code/${TOKEN}`);
    expect(got[0].headers?.["content-type"]).toBe("application/json");
    expect(got[0].body).toBe(BODY);
  }, 30_000);

  it("exits 0 and sends nothing when Lobby is not running, the file is missing, or the harness is not a plain name", async () => {
    const { port, got } = await listen();
    expect(await forward("claude-code", BODY)).toBe(0);
    await writeIngestAddresses(dir, { ingestPort: port, ingestToken: TOKEN, taskModel: "sonnet" }, ["claude-code"]);
    expect(await forward("..\\claude-code", BODY)).toBe(0);
    await new Promise((resolve) => server!.close(resolve));
    server = undefined;
    expect(await forward("claude-code", BODY)).toBe(0);
    expect(got).toHaveLength(0);
  }, 30_000);
});
