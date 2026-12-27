import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseManifest } from "../microapps/manifest";
import { OFF, trialAnswers } from "./trial-answers";

const app = (over: object = {}) => parseManifest({ id: "tea", name: "Tea", version: "1.0.0", description: "Tea.", page: "page.html", permissions: ["commands", "agent-act"],
  tools: [{ name: "add", description: "Adds.", inputSchema: { type: "object", properties: {} } }], folders: [{ purpose: "notes", write: true }], ...over }, "/nowhere");
const preload = readFileSync(fileURLToPath(new URL("../../preload/lobby.ts", import.meta.url)), "utf8");

describe("what an app being tried is answered", () => {
  it("has an answer for every call the preload can make, so none reaches Lobby's own", () => {
    const pushed = new Set([...preload.matchAll(/(?:\.on|\.removeListener|listen<.*?>+)\("(lobby:[a-z-]+)"/g)].map((m) => m[1]!));
    const channels = new Set([...preload.matchAll(/"(lobby:[a-z-]+)"/g)].map((m) => m[1]!).filter((c) => !pushed.has(c)));
    expect(channels.size).toBeGreaterThanOrEqual(70);
    expect([...channels].filter((c) => trialAnswers(app())[c] === undefined)).toEqual([]);
  });

  it("refuses everything that would act, whatever its lobby.json asks for", () => {
    const answers = trialAnswers(app());
    for (const c of ["lobby:commands-run", "lobby:agent-run", "lobby:local-fetch", "lobby:tool-call", "lobby:shared-open", "lobby:folders-write", "lobby:notify", "lobby:desk-turn"]) {
      expect(answers[c]!("x"), c).toEqual({ ok: false, reason: OFF });
    }
    expect(answers["lobby:permissions-request"]!(["commands"])).toBe(false);
    expect(answers["lobby:open-link"]!("https://example.com")).toBe(false);
    expect(answers["lobby:sessions-read"]!()).toEqual({ granted: false, records: [], harnesses: [] });
  });

  it("keeps what it saves in memory, for one opening", () => {
    const answers = trialAnswers(app());
    expect(answers["lobby:state-get"]!("a")).toEqual({ ok: true, value: undefined });
    expect(answers["lobby:state-set"]!("a", { n: 1 })).toEqual({ ok: true, value: null });
    expect(answers["lobby:state-get"]!("a")).toEqual({ ok: true, value: { n: 1 } });
    expect(answers["lobby:state-keys"]!()).toEqual({ ok: true, value: ["a"] });
    expect(answers["lobby:state-remove"]!("a")).toEqual({ ok: true, value: null });
    expect(answers["lobby:state-keys"]!()).toEqual({ ok: true, value: [] });
    expect(answers["lobby:state-set"]!("no spaces", 1)).toEqual({ ok: false, reason: "The key is not valid." });
    expect(answers["lobby:state-set"]!("a", Number.NaN)).toMatchObject({ ok: false });
    expect(answers["lobby:state-set"]!("a", "x".repeat(6_000_000))).toMatchObject({ ok: false });
    expect(trialAnswers(app())["lobby:state-get"]!("a")).toEqual({ ok: true, value: undefined });
  });

  it("knows its own tools and folders", () => {
    const answers = trialAnswers(app());
    expect(answers["lobby:tool-register"]!("add")).toEqual({ ok: true });
    expect(answers["lobby:tool-register"]!("other")).toEqual({ ok: false });
    expect(answers["lobby:folders-list"]!()).toEqual({ ok: true, value: [{ index: 0, purpose: "notes", write: true, ready: false, name: null }] });
    expect(answers["lobby:surface"]!()).toBe("page");
    expect(trialAnswers(app({ page: undefined, widget: { file: "w.html", sizes: ["small"] } }))["lobby:surface"]!()).toBe("widget");
  });
});
