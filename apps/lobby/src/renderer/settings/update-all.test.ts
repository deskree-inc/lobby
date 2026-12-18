import { describe, expect, it } from "vitest";
import type { Staged } from "./microapp-page";
import { updateAll, updateAllWords, type UpdateAllApi } from "./update-all";

const staged = (id: string, extra: Partial<Staged> = {}): Staged => ({
  token: `t-${id}`, id, name: id, version: "1.1.0", description: "", source: { kind: "git" }, heading: "",
  asks: [{ key: "agent-read", label: "", text: "", weight: "normal", startOn: false }, { key: "folder:0", label: "", text: "", weight: "normal", startOn: false }],
  findings: [], ...extra,
});
const update = (needsApproval: boolean) => ({ fromVersion: "1.0.0", added: [], removed: [], toolsChanged: [], needsApproval });

function fakeApi(answers: Record<string, Staged | Error>, approveFails: string[] = []) {
  const calls: string[] = [];
  const api: UpdateAllApi = {
    async checkForUpdate(id) {
      calls.push(`check ${id}`);
      const a = answers[id]!;
      if (a instanceof Error) throw a;
      return a;
    },
    async approveImport(token, on) {
      calls.push(`approve ${token} ${on.join(",")}`);
      return approveFails.includes(token) ? { ok: false, reason: "no" } : { ok: true, id: token.slice(2) };
    },
    async discardImport(token) {
      calls.push(`discard ${token}`);
    },
  };
  return { api, calls };
}

describe("Update all", () => {
  it("approves, in turn, each update that adds no permission, with every switch but a folder's as it is", async () => {
    const { api, calls } = fakeApi({ a: staged("a", { update: update(false) }), b: staged("b", { update: update(false) }) });
    const steps: string[] = [];
    const done = await updateAll([{ id: "a", name: "A" }, { id: "b", name: "B" }], api, (app, n, of) => steps.push(`${app.name} ${n}/${of}`));
    expect(calls).toEqual(["check a", "approve t-a agent-read", "check b", "approve t-b agent-read"]);
    expect(steps).toEqual(["A 1/2", "B 2/2"]);
    expect(done).toEqual({ updated: ["A", "B"], review: [], failed: [], upToDate: [] });
  });

  it("never approves an update that asks for more: it is discarded and left for its own review", async () => {
    const { api, calls } = fakeApi({ a: staged("a", { update: update(true) }), b: staged("b") });
    const done = await updateAll([{ id: "a", name: "A" }, { id: "b", name: "B" }], api);
    expect(calls).toEqual(["check a", "discard t-a", "check b", "discard t-b"]);
    expect(done.review).toEqual(["A", "B"]);
    expect(done.updated).toEqual([]);
  });

  it("goes on past a refusal, a failed check, a failed approval and an app already up to date", async () => {
    const { api, calls } = fakeApi({
      a: staged("a", { refusal: "Lobby couldn't find this repository." }), b: new Error("gone"),
      c: staged("c", { update: update(false) }), d: staged("d", { upToDate: true }), e: staged("e", { update: update(false) }),
    }, ["t-c"]);
    const done = await updateAll(["a", "b", "c", "d", "e"].map((id) => ({ id, name: id.toUpperCase() })), api);
    expect(calls).toEqual(["check a", "discard t-a", "check b", "check c", "approve t-c agent-read", "check d", "discard t-d", "check e", "approve t-e agent-read"]);
    expect(done).toEqual({ updated: ["E"], review: [], failed: ["A", "B", "C"], upToDate: ["D"] });
  });

  it("says what it did", () => {
    expect(updateAllWords({ updated: ["Sketch", "Poker", "Bingo"], review: [], failed: [], upToDate: [] })).toBe("Updated Sketch, Poker and Bingo.");
    expect(updateAllWords({ updated: ["Sketch"], review: ["Poker"], failed: ["Bingo"], upToDate: [] }))
      .toBe("Updated Sketch. Poker asks for more, so review it on its own page. Bingo couldn't be updated. Open it to see why.");
    expect(updateAllWords({ updated: [], review: ["Poker", "Bingo"], failed: [], upToDate: [] }))
      .toBe("Poker and Bingo ask for more, so review them on their own page.");
    expect(updateAllWords({ updated: [], review: [], failed: [], upToDate: ["Poker"] })).toBe("Nothing needed updating.");
  });
});
