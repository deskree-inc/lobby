import { describe, expect, it } from "vitest";
import fc from "fast-check";
import type { HarnessId, SessionRecord, SessionStatus } from "../../shared/types";
import { callsPerson, needsYou, reduce, sweep, type GlanceEvent, type GlanceState } from "./state";

type Kind = GlanceEvent["kind"];
type EventFields = {
  harness?: HarnessId; sessionId?: string; cwd?: string; title?: string; at?: number;
  surface?: "desktop" | "terminal"; toolName?: string;
};

const KINDS: Kind[] = ["started", "prompted", "permission-asked", "permission-settled", "idle", "turn-ended", "ended"];
const STATUSES: SessionStatus[] = ["running", "waiting", "idle", "finished", "stale"];
const KEY = "claude-code:s1";
const MINUTES_30 = 30 * 60_000;

function ev(kind: Kind, fields: EventFields = {}): GlanceEvent {
  return { harness: "claude-code", sessionId: "s1", cwd: "/work/a", at: 2_000, ...fields, kind } as GlanceEvent;
}

function rec(status: SessionStatus, fields: Partial<SessionRecord> = {}): SessionRecord {
  return {
    key: KEY, harness: "claude-code", sessionId: "s1", cwd: "/work/a",
    origin: "outside", status, lastEventAt: 1_000, ...fields,
  };
}

function stateOf(...records: SessionRecord[]): GlanceState {
  return new Map(records.map((r) => [r.key, r]));
}

describe("reduce", () => {
  it("follows the transition table for each of the seven kinds", () => {
    const rows: { kind: Kind; fields?: EventFields; from?: SessionRecord; status?: SessionStatus; waitingTool?: string }[] = [
      { kind: "started", status: "idle" },
      { kind: "prompted", from: rec("idle"), status: "running" },
      { kind: "permission-asked", fields: { toolName: "Bash" }, from: rec("running"), status: "waiting", waitingTool: "Bash" },
      { kind: "permission-settled", from: rec("waiting", { waitingTool: "Bash" }), status: "running", waitingTool: undefined },
      { kind: "idle", from: rec("running"), status: "idle" },
      { kind: "turn-ended", from: rec("running"), status: "finished" },
      { kind: "ended", from: rec("running") },
    ];
    expect(rows.map((row) => row.kind)).toEqual(KINDS);
    for (const row of rows) {
      const before = row.from ? stateOf(row.from) : stateOf();
      const after = reduce(before, ev(row.kind, row.fields)).get(KEY);
      if (row.status === undefined) {
        expect(after, row.kind).toBeUndefined();
        continue;
      }
      expect(after?.status, row.kind).toBe(row.status);
      if (row.kind === "permission-asked" || row.kind === "permission-settled") {
        expect(after?.waitingTool, row.kind).toBe(row.waitingTool);
      }
    }
  });

  it("turn-ended makes a terminal session finished and a desktop session idle", () => {
    const running = stateOf(rec("running"));
    expect(reduce(running, ev("turn-ended", { surface: "terminal" })).get(KEY)?.status).toBe("finished");
    expect(reduce(running, ev("turn-ended", { surface: "desktop" })).get(KEY)?.status).toBe("idle");
  });

  it("turn-ended with no surface gives finished", () => {
    const after = reduce(stateOf(rec("running")), ev("turn-ended"));
    expect(after.get(KEY)?.status).toBe("finished");
  });

  it("a waiting session leaves waiting on the next event of every kind except permission-asked, and waitingTool is cleared", () => {
    const waiting = stateOf(rec("waiting", { waitingTool: "Bash" }));
    for (const kind of KINDS.filter((k) => k !== "permission-asked")) {
      const after = reduce(waiting, ev(kind)).get(KEY);
      if (kind === "ended") {
        expect(after, kind).toBeUndefined();
        continue;
      }
      expect(after?.status, kind).not.toBe("waiting");
      expect(after?.waitingTool, kind).toBeUndefined();
      expect(after !== undefined && "waitingTool" in after, kind).toBe(false);
    }
  });

  it("a second permission-asked with no tool name keeps waiting and the tool name", () => {
    let state = reduce(stateOf(rec("running")), ev("permission-asked", { toolName: "Bash", at: 2_000 }));
    state = reduce(state, ev("permission-asked", { at: 8_000 }));
    expect(state.get(KEY)?.status).toBe("waiting");
    expect(state.get(KEY)?.waitingTool).toBe("Bash");

    state = reduce(state, ev("permission-asked", { toolName: "Edit", at: 9_000 }));
    expect(state.get(KEY)?.status).toBe("waiting");
    expect(state.get(KEY)?.waitingTool).toBe("Edit");
  });

  it("unknown session is created by any event", () => {
    const expected: [Kind, SessionStatus][] = [
      ["started", "idle"],
      ["prompted", "running"],
      ["permission-asked", "waiting"],
      ["permission-settled", "running"],
      ["idle", "idle"],
      ["turn-ended", "finished"],
    ];
    for (const [kind, status] of expected) {
      const e = ev(kind, { cwd: "/work/b", at: 5_000 });
      const after = reduce(stateOf(), e).get(KEY);
      expect(after, kind).toBeDefined();
      expect(after?.key, kind).toBe(KEY);
      expect(after?.cwd, kind).toBe("/work/b");
      expect(after?.lastEventAt, kind).toBe(e.at);
      expect(after?.status, kind).toBe(status);
    }
    expect(reduce(stateOf(), ev("ended")).size).toBe(0);
  });

  it("permission-settled does not wake a finished session", () => {
    const after = reduce(stateOf(rec("finished")), ev("permission-settled"));
    expect(after.get(KEY)?.status).toBe("finished");
  });

  it("a stale session becomes running on its next tool event", () => {
    const after = reduce(stateOf(rec("stale")), ev("permission-settled"));
    expect(after.get(KEY)?.status).toBe("running");
  });

  it("a record keeps the origin it was created with", () => {
    // Created with "lobby" then the default origin; then created with the default and later "lobby".
    for (const [created, later, expected] of [["lobby", undefined, "lobby"], [undefined, "lobby", "outside"]] as const) {
      let state = reduce(stateOf(), ev("started", { cwd: "/work/a", title: "First title", at: 1_000 }), created);
      state = reduce(state, ev("prompted", { cwd: "/work/b", at: 2_000 }), later);
      const r = state.get(KEY);
      expect(r?.origin).toBe(expected);
      expect(r?.cwd).toBe("/work/b");
      expect(r?.title).toBe("First title");
    }
  });

  it("reduce does not mutate its input", () => {
    const input = stateOf(
      rec("waiting", { waitingTool: "Bash", title: "One" }),
      rec("running", { key: "codex:s2", harness: "codex", sessionId: "s2", cwd: "/work/b" }),
      rec("finished", { key: "cursor:s3", harness: "cursor", sessionId: "s3", cwd: "/work/c" }),
    );
    const snapshot = structuredClone(input);
    reduce(input, ev("permission-settled", { cwd: "/work/z", title: "Two" }));
    reduce(input, ev("permission-asked", { toolName: "Edit" }));
    reduce(input, ev("ended", { harness: "codex", sessionId: "s2" }));
    reduce(input, ev("prompted", { harness: "cursor", sessionId: "s3" }), "lobby");
    reduce(input, ev("started", { sessionId: "s9" }));
    expect(input).toEqual(snapshot);

    const swept = sweep(input, 1_000 + MINUTES_30 + 1);
    expect(swept.get("codex:s2")?.status).toBe("stale");
    expect(input).toEqual(snapshot);
  });
});

describe("sweep", () => {
  it("sweep marks a running session stale after 30 minutes and leaves a waiting one alone", () => {
    const state = stateOf(
      rec("running", { lastEventAt: 1_000 }),
      rec("waiting", { key: "claude-code:s2", sessionId: "s2", waitingTool: "Bash", lastEventAt: 1_000 }),
    );

    const atBoundary = sweep(state, 1_000 + MINUTES_30);
    expect(atBoundary.get(KEY)?.status).toBe("running");

    const after = sweep(state, 1_000 + MINUTES_30 + 1);
    expect(after.get(KEY)?.status).toBe("stale");
    expect(after.get(KEY)?.lastEventAt).toBe(1_000);
    expect(after.get("claude-code:s2")?.status).toBe("waiting");
    expect(after.get("claude-code:s2")?.waitingTool).toBe("Bash");
  });
});

describe("needsYou", () => {
  it("needsYou is true for waiting, idle, finished and false for running, stale", () => {
    expect(needsYou(rec("waiting"))).toBe(true);
    expect(needsYou(rec("idle"))).toBe(true);
    expect(needsYou(rec("finished"))).toBe(true);
    expect(needsYou(rec("running"))).toBe(false);
    expect(needsYou(rec("stale"))).toBe(false);
  });
});

describe("callsPerson", () => {
  it("a microapp's own task calls the person only while it waits on them; any other session calls as needsYou says", () => {
    for (const cwd of ["/data/microapp-data/notes/work", "C:\\data\\microapp-data\\notes\\work", "/data/microapp-data/notes/work/sub"]) {
      expect(callsPerson(rec("waiting", { cwd }))).toBe(true);
      expect(callsPerson(rec("finished", { cwd }))).toBe(false);
      expect(callsPerson(rec("idle", { cwd }))).toBe(false);
      expect(callsPerson(rec("running", { cwd }))).toBe(false);
    }
    expect(callsPerson(rec("finished"))).toBe(true);
    expect(callsPerson(rec("finished", { cwd: "/data/microapp-data/notes/workshop" }))).toBe(true);
    expect(callsPerson(rec("running"))).toBe(false);
  });
});

describe("properties over generated event sequences", () => {
  // Up to three sessions, across more than one harness.
  const SESSIONS: { harness: HarnessId; sessionId: string }[] = [
    { harness: "claude-code", sessionId: "s1" },
    { harness: "codex", sessionId: "s2" },
    { harness: "cursor", sessionId: "s3" },
  ];

  const step = fc.record({
    session: fc.constantFrom(...SESSIONS),
    kind: fc.constantFrom(...KINDS),
    toolName: fc.option(fc.constantFrom("Bash", "Edit", "Write"), { nil: undefined }),
    surface: fc.constantFrom<("desktop" | "terminal" | undefined)[]>("desktop", "terminal", undefined),
    cwd: fc.constantFrom("/work/a", "/work/b", "/tmp/project-a"),
    title: fc.option(fc.constantFrom("One", "Two"), { nil: undefined }),
    delta: fc.nat({ max: 2 * MINUTES_30 }),
  });

  // Times never decrease along a sequence: a start time plus non-negative deltas.
  const events = fc.tuple(fc.nat({ max: 1_000_000_000 }), fc.array(step, { maxLength: 40 })).map(([start, steps]) => {
    let at = start;
    return steps.map((s): GlanceEvent => {
      at += s.delta;
      const e: EventFields = { ...s.session, cwd: s.cwd, at };
      if (s.title !== undefined) e.title = s.title;
      if (s.surface !== undefined) e.surface = s.surface;
      if (s.kind === "permission-asked" && s.toolName !== undefined) e.toolName = s.toolName;
      return ev(s.kind, e);
    });
  });

  function run(sequence: GlanceEvent[], check: (state: GlanceState, prev: GlanceState, e: GlanceEvent) => void): GlanceState[] {
    const states: GlanceState[] = [];
    let state: GlanceState = new Map();
    for (const e of sequence) {
      const next = reduce(state, e);
      check(next, state, e);
      states.push(next);
      state = next;
    }
    return states;
  }

  it("status is always one of the five", () => {
    fc.assert(fc.property(events, (sequence) => {
      run(sequence, (state) => {
        for (const r of state.values()) expect(STATUSES).toContain(r.status);
      });
    }));
  });

  it("waitingTool is set only while waiting", () => {
    fc.assert(fc.property(events, (sequence) => {
      run(sequence, (state) => {
        for (const r of state.values()) {
          if (r.waitingTool !== undefined) expect(r.status).toBe("waiting");
        }
      });
    }));
  });

  it("no record exists for a session after its ended event until a later event", () => {
    fc.assert(fc.property(events, (sequence) => {
      const ended = new Set<string>();
      run(sequence, (state, _prev, e) => {
        const key = `${e.harness}:${e.sessionId}`;
        if (e.kind === "ended") ended.add(key);
        else ended.delete(key);
        for (const k of ended) expect(state.has(k)).toBe(false);
      });
    }));
  });

  it("lastEventAt never goes backwards", () => {
    fc.assert(fc.property(events, (sequence) => {
      run(sequence, (state, prev) => {
        for (const [key, r] of state) {
          const before = prev.get(key);
          if (before !== undefined) expect(r.lastEventAt).toBeGreaterThanOrEqual(before.lastEventAt);
        }
      });
    }));
  });

  it("two runs over the same sequence give equal states", () => {
    fc.assert(fc.property(events, (sequence) => {
      const first = run(sequence, () => {});
      const second = run(sequence, () => {});
      expect(second).toHaveLength(first.length);
      first.forEach((state, i) => expect(second[i]).toEqual(state));
    }));
  });
});
