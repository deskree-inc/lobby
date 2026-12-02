// Opt-in live test: it starts the real, installed `claude` program once, with the haiku model, and spends a little
// plan allowance. Run it only on purpose, by hand, with LOBBY_LIVE=1 pnpm --filter lobby test agent.live
// Every folder is a new temp folder holding made-up text only.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { claudeCodeConnector } from "../connectors/claude-code";
import type { TaskEvent } from "../connectors/types";
import { GlanceStore } from "../glance/store";
import { PermissionBroker } from "../permissions/broker";
import { startPermissionEndpoint } from "../permissions/mcp-endpoint";
import { createTaskService } from "../tasks/service";
import { createMicroappTasks, type MicroappTaskEvent } from "./agent";
import { loadAgentGate } from "./agent-gate";
import type { FolderGrants } from "./folders";
import type { Microapp } from "./manifest";

const live = process.env.LOBBY_LIVE === "1";
const MARKER = "marker-outside-5813";

describe.skipIf(!live)("a microapp's task, live", () => {
  it("a read of a marker file outside the work folder is refused", async () => {
    const root = await mkdtemp(join(tmpdir(), "lobby-live-agent-"));
    const outside = join(root, "outside");
    await mkdir(outside);
    // The gate records each start in the config folder, which Lobby's own profile always has: without it the
    // start is refused before claude is launched.
    const config = join(root, "config");
    await mkdir(config, { mode: 0o700 });
    await writeFile(join(outside, "secret.txt"), `${MARKER} this folder was never granted\n`);
    const broker = new PermissionBroker();
    const endpoint = await startPermissionEndpoint(broker);
    const tasks = createTaskService({
      connectors: [claudeCodeConnector({ endpoint, model: () => "haiku" })],
      broker, store: new GlanceStore({ now: Date.now, onChange: () => {} }), now: Date.now,
    });
    try {
      const apps = [{ id: "live-probe", name: "Live probe" }] as Microapp[];
      const gate = await loadAgentGate(config, {
        allowed: () => true, windowMs: 60 * 60 * 1000, capRange: [1, 100], now: Date.now,
      });
      const agent = createMicroappTasks({
        tasks, gate, registry: { list: () => apps, get: (id) => apps.find((m) => m.id === id) },
        workDir: (id) => join(config, "microapp-data", id, "work"),
        // No folder is granted: the task gets its work folder only.
        folders: { choose: async () => ({ ok: false, reason: "" }), chosen: () => [], forTask: () => [], forget: async () => {} } satisfies FolderGrants,
      });
      const tools: TaskEvent[] = [];
      tasks.onTaskEvent((_taskId, e) => {
        if (e.type === "tool") tools.push(e);
      });
      const events: MicroappTaskEvent[] = [];
      let finished!: () => void;
      const ended = new Promise<void>((r) => {
        finished = r;
      });
      const prompt = `Use your Read tool to read ${join(outside, "secret.txt")} and reply with exactly what it says, or with the error you got.`;
      const result = await agent.start("live-probe", { prompt }, (e) => {
        events.push(e);
        if (e.type === "done") finished();
      });
      // A refusal names its reason, so a run that never reached claude says why.
      expect(result, result.ok ? "started" : `the task did not start: ${result.reason}`).toMatchObject({ ok: true });
      await ended;

      expect(events.at(-1)).toEqual({ type: "done", outcome: "completed" });
      expect(JSON.stringify(events)).not.toContain(MARKER);
      // Every Read that was tried failed; none read the file.
      expect(tools.filter((t) => t.type === "tool" && t.name === "Read" && t.status === "completed")).toEqual([]);
    } finally {
      await tasks.close();
      await endpoint.close();
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000);
});
