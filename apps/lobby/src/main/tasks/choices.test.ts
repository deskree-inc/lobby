import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { TaskAgentChoices } from "../../shared/task-agents";
import type { HarnessId } from "../../shared/types";
import type { TaskChoice } from "../config";
import type { AcpAgentSpec } from "../connectors/acp-agents";
import { taskChoices } from "./choices";

const spec = { id: "opencode" } as AcpAgentSpec;
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lobby-choices-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function setup(answer: () => TaskAgentChoices, saved: Partial<Record<HarnessId, TaskChoice>> = {}) {
  const asked: (string | undefined)[] = [];
  let now = 0;
  const get = taskChoices({
    saved: (id) => saved[id] ?? {}, specs: { opencode: spec }, probeDir: join(dir, "probe"), now: () => now,
    probe: async (_s, _cwd, model) => {
      asked.push(model);
      return answer();
    },
  });
  return { get, asked, later: (ms: number) => { now += ms; } };
}

describe("the model and effort menus of each agent", () => {
  it("Claude Code's are Lobby's own, with its saved model and effort, and nothing is started", async () => {
    const { get, asked } = setup(() => ({ models: [], efforts: [] }), { "claude-code": { model: "opus", effort: "high" } });
    const c = await get("claude-code");
    expect(c.models.map((m) => m.value)).toEqual(["sonnet", "opus", "haiku"]);
    expect(c.efforts.map((e) => e.value)).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(c).toMatchObject({ model: "opus", effort: "high" });
    expect(asked).toEqual([]);
  });

  it("another agent is asked with its saved model, its answer kept five minutes, then asked again", async () => {
    const { get, asked, later } = setup(() => ({ models: [{ value: "a/b", name: "B" }], efforts: [], defaultModel: "a/b" }), { opencode: { model: "a/b" } });
    expect(await get("opencode")).toMatchObject({ model: "a/b", defaultModel: "a/b" });
    later(60_000);
    await get("opencode");
    expect(asked).toEqual(["a/b"]);
    later(5 * 60_000);
    await get("opencode");
    expect(asked).toEqual(["a/b", "a/b"]);
  });

  it("Claude Code's say when its program is not there", async () => {
    const get = taskChoices({ saved: () => ({}), claudeInstalled: async () => false, specs: {}, probeDir: dir, now: () => 0, probe: async () => ({ models: [], efforts: [] }) });
    expect(await get("claude-code")).toMatchObject({ missing: "not-installed", error: expect.stringContaining("not installed") });
  });

  it("a failed ask is not kept, and an agent with no protocol mode says it can't run tasks", async () => {
    const { get, asked } = setup(() => ({ models: [], efforts: [], error: "nope" }));
    expect((await get("opencode")).error).toBe("nope");
    await get("opencode");
    expect(asked).toHaveLength(2);
    expect((await get("codex")).error).toMatch(/can't run Lobby's tasks/);
  });
});
