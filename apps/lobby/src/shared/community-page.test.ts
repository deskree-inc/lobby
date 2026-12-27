import { describe, expect, it } from "vitest";
import { GROUPS, MAX_REQUEST, groupsOf, notesOf, reachOf, readiness, requestFor, requestWithGuide, searchApps, summaryOf, type Here } from "./community-page";

const here: Here = { lobby: "0.1.13", agent: true, anyAgent: true, git: true, gh: true };
const ask = (key: string, weight: "normal" | "strong" | "strongest" = "normal") => ({ key, label: `Label ${key}`, text: `Text ${key}.`, weight });

describe("ready on this computer", () => {
  it("an app that needs nothing is ready, and says it works with this Lobby", () => {
    expect(readiness({ needs: [] }, here)).toEqual({ ready: true, tooOld: false, steps: [],
      checks: [{ state: "yes", label: "Works with your Lobby, 0.1.13" }] });
  });

  it("an app that needs a newer Lobby isn't ready, and the step names the version", () => {
    const r = readiness({ needs: [], minLobby: "0.2.0" }, here);
    expect(r).toMatchObject({ ready: false, tooOld: true, steps: ["Lobby 0.2.0"] });
    expect(r.checks[0]).toMatchObject({ state: "no", label: "Needs Lobby 0.2.0", detail: "You have 0.1.13." });
  });

  it("the very version it asks for is enough", () => {
    expect(readiness({ needs: [], minLobby: "0.1.13" }, here).ready).toBe(true);
  });

  it("a program that is missing is a step left; one that is there is a check", () => {
    const r = readiness({ needs: ["git", "gh"] }, { ...here, gh: false });
    expect(r.ready).toBe(false);
    expect(r.steps).toEqual(["GitHub’s gh tool"]);
    expect(r.checks.map((c) => c.state)).toEqual(["yes", "yes", "no"]);
  });

  it("an agent that isn't installed is a step left", () => {
    expect(readiness({ needs: ["agent"] }, { ...here, agent: false, anyAgent: false }).steps).toEqual(["a coding agent"]);
  });

  it("with another agent here than the one chosen for tasks, an app that gives tasks says to choose it, and one that only follows sessions is ready", () => {
    const other = { ...here, agent: false };
    const asks = readiness({ needs: ["agent"], asks: [ask("agent-read")] }, other);
    expect(asks.steps).toEqual(["choose your agent in Settings"]);
    expect(asks.checks[1]).toMatchObject({ state: "no", label: "Choose your agent for Lobby’s tasks" });
    expect(readiness({ needs: ["agent"], asks: [ask("sessions")] }, other).ready).toBe(true);
  });

  it("what the person chooses once it is open is said, and keeps nothing from being ready", () => {
    const r = readiness({ needs: ["project", "people", "computers"] }, here);
    expect(r.ready).toBe(true);
    expect(r.checks.slice(1).map((c) => c.state)).toEqual(["later", "later", "later"]);
  });

  it("what Lobby can't check is a step, never a tick", () => {
    const r = readiness({ needs: [{ text: "Obysphere open on this Mac" }] }, here);
    expect(r.ready).toBe(false);
    expect(r.checks[1]).toEqual({ state: "unknown", label: "Obysphere open on this Mac", detail: "Lobby can’t check this one." });
  });

  it("the bar counts the ready ones and says how many are left", () => {
    const apps = [{ needs: [] }, { needs: ["gh" as const] }, { needs: ["gh" as const, "git" as const] }];
    expect(summaryOf(apps, here)).toEqual({ ready: 3, label: "All 3 apps are ready on this computer", rest: "" });
    expect(summaryOf(apps, { ...here, gh: false })).toEqual({ ready: 1, label: "1 of 3 apps is ready on this computer", rest: "2 need one more step" });
    expect(summaryOf(apps.slice(0, 2), { ...here, gh: false }).rest).toBe("1 needs one more step");
    expect(summaryOf(apps, { ...here, gh: false, git: false }).rest).toBe("2 need a little more");
  });
});

describe("what an app can reach", () => {
  it("always gives the same four places, in the same order", () => {
    expect(reachOf([]).map((p) => p.id)).toEqual(["computer", "agents", "people", "internet"]);
  });

  it("puts each permission in its place, and other apps' tools in none of them", () => {
    const places = reachOf(["commands", "local", "folder:0", "desk", "microphone", "servers", "notifications", "sessions", "agent-read", "outside-tools",
      "shared-sessions", "peer-connections", "domain:example.com", "uses:handoff-notes"].map((k) => ask(k)));
    expect(places.map((p) => p.asks.map((a) => a.key))).toEqual([
      ["commands", "local", "folder:0", "desk", "microphone", "servers", "notifications"],
      ["sessions", "agent-read", "outside-tools"], ["shared-sessions", "peer-connections"], ["domain:example.com"]]);
  });

  it("puts the riskiest first in its place and marks the place", () => {
    const [computer, agents] = reachOf([ask("notifications"), ask("commands", "strongest"), ask("folder:0", "strong"), ask("sessions", "strong")]);
    expect(computer!.asks.map((a) => a.key)).toEqual(["commands", "folder:0", "notifications"]);
    expect(computer!.highest).toBe(true);
    expect(agents!.highest).toBe(false);
  });

  it("says what it doesn't ask for, and never that nothing is sent", () => {
    const [computer, , people, internet] = reachOf([]);
    expect([computer!.none, people!.none, internet!.none]).toEqual(["Doesn’t ask for this.", "Doesn’t ask for this.", "Names no outside address."]);
    for (const key of ["commands", "local", "servers", "agent-act"]) {
      expect(reachOf([ask(key)])[3]!.none, key).toBe("Names no outside address. What it runs can still go online.");
    }
    expect(reachOf([ask("agent-read")])[3]!.none).toBe("Names no outside address.");
  });

  it("puts a permission it doesn't know on this computer, so none is left out", () => {
    expect(reachOf([ask("teleport")])[0]!.asks.map((a) => a.key)).toEqual(["teleport"]);
  });

  it("a card carries the highest risk and the steps left, and nothing for a ready app without either", () => {
    const risky = { needs: ["gh" as const], asks: [{ ...ask("commands", "strongest"), label: "Run programs" }] };
    expect(notesOf(risky, { ...here, gh: false })).toEqual([
      { kind: "step", text: "One step left: GitHub’s gh tool" }, { kind: "risk", text: "Runs programs" }]);
    expect(notesOf({ needs: ["gh", "git"], asks: [] }, { ...here, gh: false, git: false })).toEqual([{ kind: "step", text: "2 steps left: Git, GitHub’s gh tool" }]);
    expect(notesOf({ needs: [], asks: [ask("sessions", "strong")] }, here)).toEqual([]);
    // Until Lobby has looked, nothing is said about steps.
    expect(notesOf(risky, undefined)).toEqual([{ kind: "risk", text: "Runs programs" }]);
  });
});

describe("groups", () => {
  it("keeps the fixed order, leaves out empty groups, and puts apps with none under More apps", () => {
    const apps = [{ id: "a", group: "play" as const }, { id: "b" }, { id: "c", group: "think" as const }];
    expect(groupsOf(apps).map((g) => [g.name, g.apps.map((a) => a.id)])).toEqual([["Think it through", ["c"]], ["Play", ["a"]], ["More apps", ["b"]]]);
    expect(GROUPS.map((g) => g.id)).toEqual(["think", "together", "agents", "code", "play"]);
  });
});

describe("search", () => {
  const app = (id: string, name: string, line: string, search = "", more: object = {}) => ({ id, name, line, search, description: "", about: "", ...more });
  const apps = [
    app("rehearsal", "Rehearsal", "Practise a hard conversation before you have it.", "prepare talk raise interview"),
    app("change-replay", "Change replay", "See what each agent changed while you were away.", "history diff session did"),
    app("what-if-lab", "What-if lab", "See a decision as hundreds of futures.", "plan budget choice"),
    app("planning-poker", "Planning poker", "Estimate stories together.", "sprint points"),
  ];
  const ids = (q: string) => searchApps(apps, q).found.map((a) => a.id);

  it("finds an app by its name, whole or half typed, in any case", () => {
    expect(ids("Rehearsal")).toEqual(["rehearsal"]);
    expect(ids("REHE")).toEqual(["rehearsal"]);
  });

  it("finds an app by what the person wants to do, in a sentence", () => {
    expect(ids("prepare for a hard talk")).toEqual(["rehearsal"]);
    expect(ids("see what my agents did")).toEqual(["change-replay"]);
  });

  it("puts a match in the name before one in the words", () => {
    expect(ids("plan")[0]).toBe("planning-poker");
  });

  it("when no app has it all, gives none and the two that come closest", () => {
    const r = searchApps(apps, "plan a wedding");
    expect(r.found).toEqual([]);
    expect(r.close.map((a) => a.id)).toEqual(["what-if-lab", "planning-poker"]);
  });

  it("keeps what it found while a word is half typed", () => {
    for (const q of ["plan", "plann", "plannin", "planning"]) expect(ids(q), q).toContain("planning-poker");
    for (const q of ["re", "reh"]) expect(ids(q), q).toContain("rehearsal");
    // The word being typed may still become a small one, or is too short to say.
    for (const q of ["prepare f", "prepare fo", "prepare for", "prepare wit"]) expect(ids(q), q).toEqual(["rehearsal"]);
    expect(ids("z")).toHaveLength(4);
  });

  it("a finished word of one or two letters is that word, not the start of another", () => {
    const two = [app("a", "PR radar", "See which pull requests wait."), app("b", "Rehearsal", "Practise a hard talk.", "prepare")];
    expect(searchApps(two, "pr").found.map((a) => a.id)).toEqual(["a", "b"]);
    expect(searchApps(two, "pr ").found.map((a) => a.id)).toEqual(["a"]);
  });

  it("a finished word that no app has still finds none", () => {
    expect(ids("prepare xy ")).toEqual([]);
    // Finished by a small word after it, too, and when it is all there is.
    expect(ids("prepare xy with")).toEqual([]);
    expect(ids("xy for")).toEqual([]);
    expect(ids("xy ")).toEqual([]);
    expect(ids("xy")).toEqual([]);
  });

  it("reads a word with an apostrophe as one word, and a contraction as a small word", () => {
    expect(ids("what's my budget")).toEqual(["what-if-lab"]);
    expect(ids("let’s plan")).toContain("what-if-lab");
    expect(searchApps([app("x", "Radio", "Keep out of each other’s files.")], "others").found).toHaveLength(1);
  });

  it("a question's small words don't count", () => {
    expect(ids("how much of my budget did I see")).toEqual(["what-if-lab"]);
  });

  it("an app that has a word only in its long text is left out while others have it in their name, line or words", () => {
    const two = [app("a", "Notes", "Leave notes for an agent."), app("b", "Rehearsal", "Practise.", "", { about: "Your agent plays the other person." })];
    expect(searchApps(two, "agent").found.map((a) => a.id)).toEqual(["a"]);
    expect(searchApps(two.slice(1), "agent").found.map((a) => a.id)).toEqual(["b"]);
  });

  it("gives neither for words no app has", () => {
    expect(searchApps(apps, "zebra")).toEqual({ found: [], close: [] });
  });

  it("an empty query, or one of small words only, finds every app", () => {
    expect(ids("  ")).toHaveLength(4);
    expect(ids("the")).toHaveLength(4);
  });

  it("reads accents and punctuation as plain letters, and never as a pattern", () => {
    expect(searchApps([app("x", "Café", "")], "cafe").found).toHaveLength(1);
    expect(ids(".*(")).toHaveLength(4);
    expect(ids("what-if")).toContain("what-if-lab");
  });
});

describe("a request for an app no one has made", () => {
  it("starts from what was searched for, as one sentence", () => {
    expect(requestFor(" plan a wedding. ")).toBe("Make me a Lobby app for this: plan a wedding.");
  });

  it("goes with the guide, the person's words first", () => {
    const text = requestWithGuide("Make me a Lobby app for this: plan a wedding.", "# Guide");
    expect(text?.startsWith("Make me a Lobby app for this: plan a wedding.\n\n")).toBe(true);
    expect(text?.endsWith("\n\n# Guide")).toBe(true);
  });

  it("is refused when it isn't words, is empty or is too long", () => {
    for (const bad of [undefined, 7, "", "   ", requestFor("x".repeat(MAX_REQUEST + 1))]) expect(requestWithGuide(bad, "# Guide")).toBeUndefined();
    expect(requestWithGuide(requestFor("x".repeat(MAX_REQUEST)), "# Guide")).toContain("# Guide");
  });
});
