// Opt-in live test: it starts the real, installed `agy` in a home folder of its own, on a stand-in model served on the
// loopback address, with Lobby's hook connected. Run it only on purpose, with
// LOBBY_LIVE_ANTIGRAVITY=<path of agy> pnpm --filter lobby test antigravity.live. It needs no account and no key.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startSessions, type SessionsService } from "../sessions";

const AGY = process.env.LOBBY_LIVE_ANTIGRAVITY ?? "";

describe.skipIf(AGY === "")("Antigravity, live", () => {
  let home: string;
  let work: string;
  let service: SessionsService;
  let statuses: string[]; // the statuses Lobby showed, in order

  beforeEach(async () => {
    home = await realpath(await mkdtemp(join(tmpdir(), "lobby-live-")));
    work = join(home, "work");
    await mkdir(work);
    await mkdir(join(home, "lobby"));
    await mkdir(join(home, ".gemini", "antigravity-cli"), { recursive: true });
    await writeFile(join(home, ".gemini", "antigravity-cli", "settings.json"), JSON.stringify({ modelProvider: "gemini" }));
    const hooks = join(home, ".gemini", "config", "hooks.json");
    // A file as a person may have it, which Lobby must leave readable to agy.
    await mkdir(dirname(hooks), { recursive: true });
    await writeFile(hooks, '{\n  "mine": { "Stop": [{ "command": "true" }] }\n}\n');
    service = await startSessions({
      dir: join(home, "lobby"), claudeSettingsPath: join(home, "none", "settings.json"), antigravityHooksPath: hooks,
      env: { PATH: dirname(AGY), HOME: home }, now: Date.now,
    });
    statuses = [];
    service.onChange(() => {
      for (const r of service.store.snapshot()) if (statuses.at(-1) !== r.status) statuses.push(r.status);
    });
  });

  afterEach(async () => {
    await service.close();
    await rm(home, { recursive: true, force: true });
  });

  async function run(): Promise<string> {
    const model = createServer((req, res) => {
      req.resume().on("end", () => {
        const reply = { candidates: [{ content: { role: "model", parts: [{ text: "Hello." }] }, finishReason: "STOP", index: 0 }] };
        res.setHeader("content-type", "text/event-stream");
        res.end(`data: ${JSON.stringify(reply)}\n\n`);
      });
    });
    await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));
    try {
      const child = promisify(execFile)(AGY, ["-p", "say hi", "--no-server"], {
        cwd: work, timeout: 60_000,
        env: {
          PATH: process.env.PATH, HOME: home, GEMINI_API_KEY: "made-up",
          GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${(model.address() as AddressInfo).port}`,
        },
      });
      child.child.stdin?.end();
      return (await child).stdout;
    } finally {
      model.closeAllConnections();
      await new Promise((resolve) => model.close(resolve));
    }
  }

  it("a connected conversation shows idle, running, then idle again, and after disconnect nothing arrives", async () => {
    expect((await service.harnessConnect("antigravity")).hooks).toBe("installed-silent");
    expect(await run()).toContain("Hello.");
    expect(service.store.snapshot()).toEqual([expect.objectContaining({ harness: "antigravity", cwd: work, status: "idle" })]);
    expect(statuses).toEqual(["idle", "running", "idle"]);

    await service.harnessDisconnect("antigravity");
    await service.clear();
    expect(await run()).toContain("Hello.");
    expect(service.store.snapshot()).toEqual([]);
  }, 150_000);

  it("a conversation runs as usual while Lobby is closed", async () => {
    await service.harnessConnect("antigravity");
    await service.close();
    expect(await run()).toContain("Hello.");
  }, 90_000);
});
