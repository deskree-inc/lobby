import { describe, expect, it } from "vitest";
import { updateAll, updateAllWords, type StagedUpdate, type UpdateAllApi } from "./update-all";

const staged = (id: string, extra: Partial<StagedUpdate> = {}): StagedUpdate => ({
  token: `t-${id}`, asks: [{ key: "agent-read" }, { key: "folder:0" }], ...extra,
});
const update = (needsApproval: boolean) => ({ needsApproval });

function fakeApi(answers: Record<string, StagedUpdate | Error>, approveFails: string[] = []) {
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
    expect(done).toEqual({ updated: ["A", "B"], review: [], failed: [], upToDate: [], reviewIds: [] });
  });

  it("never approves an update that asks for more: it is discarded and left for its own review", async () => {
    const { api, calls } = fakeApi({ a: staged("a", { update: update(true) }), b: staged("b") });
    const done = await updateAll([{ id: "a", name: "A" }, { id: "b", name: "B" }], api);
    expect(calls).toEqual(["check a", "discard t-a", "check b", "discard t-b"]);
    expect(done.review).toEqual(["A", "B"]);
    expect(done.reviewIds).toEqual(["a", "b"]);
    expect(done.updated).toEqual([]);
  });

  it("goes on past a refusal, a failed check, a failed approval and an app already up to date", async () => {
    const { api, calls } = fakeApi({
      a: staged("a", { refusal: "Lobby couldn't find this repository." }), b: new Error("gone"),
      c: staged("c", { update: update(false) }), d: staged("d", { upToDate: true }), e: staged("e", { update: update(false) }),
    }, ["t-c"]);
    const done = await updateAll(["a", "b", "c", "d", "e"].map((id) => ({ id, name: id.toUpperCase() })), api);
    expect(calls).toEqual(["check a", "discard t-a", "check b", "check c", "approve t-c agent-read", "check d", "discard t-d", "check e", "approve t-e agent-read"]);
    expect(done).toEqual({ updated: ["E"], review: [], failed: ["A", "B", "C"], upToDate: ["D"], reviewIds: [] });
  });

  it("says what it did", () => {
    expect(updateAllWords({ updated: ["Sketch", "Poker", "Bingo"], review: [], failed: [], upToDate: [], reviewIds: [] })).toBe("Updated Sketch, Poker and Bingo.");
    expect(updateAllWords({ updated: ["Sketch"], review: ["Poker"], failed: ["Bingo"], upToDate: [], reviewIds: [] }))
      .toBe("Updated Sketch. Poker asks for new permissions, so it needs your review below. Bingo couldn't be updated. Open it to see why.");
    expect(updateAllWords({ updated: [], review: ["Poker", "Bingo"], failed: [], upToDate: [], reviewIds: [] }))
      .toBe("Poker and Bingo ask for new permissions, so each needs your review below.");
    expect(updateAllWords({ updated: [], review: [], failed: [], upToDate: ["Poker"], reviewIds: [] })).toBe("Nothing needed updating.");
  });
});
