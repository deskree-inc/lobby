import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { LABELS, allRows, emptyMessage, needsYouRows } from "../../../microapps/glance/rows.js";

const rec = (key, status, lastEventAt, extra = {}) => ({
  key,
  harness: "codex",
  sessionId: key,
  cwd: `/work/${key}`,
  origin: "hook",
  status,
  lastEventAt,
  ...extra,
});

const deepFreeze = (value) => {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
};

const KEYS = ["key", "title", "status", "label", "detail", "canCopy"];

describe("the glance's rows", () => {
  test("needsYouRows keeps only waiting, idle and finished sessions, waiting first", () => {
    const rows = needsYouRows([
      rec("fin", "finished", 5),
      rec("run", "running", 9),
      rec("idl", "idle", 4),
      rec("sta", "stale", 8),
      rec("wai", "waiting", 1),
    ]);
    expect(rows.map((r) => r.key)).toEqual(["wai", "idl", "fin"]);
    expect(rows.map((r) => r.label)).toEqual(["Waiting", "Idle", "Finished"]);
    for (const row of rows) expect(Object.keys(row)).toEqual(KEYS);
    expect(LABELS).toEqual({
      running: "Running",
      waiting: "Waiting",
      idle: "Idle",
      finished: "Finished",
      stale: "Stale",
    });
  });

  test("inside one status the newest event comes first", () => {
    const rows = needsYouRows([
      rec("old", "waiting", 1),
      rec("new", "waiting", 3),
      rec("mid", "waiting", 2),
      rec("none", "waiting", undefined),
      rec("b", "waiting", 2),
      rec("a", "waiting", 2),
    ]);
    // a tie on time is ordered by key; a missing time sorts last
    expect(rows.map((r) => r.key)).toEqual(["new", "a", "b", "mid", "old", "none"]);
  });

  test("a waiting row's detail is the tool's name, and empty when the record has none", () => {
    const [withTool, without, empty] = needsYouRows([
      rec("a", "waiting", 3, { waitingTool: "Bash" }),
      rec("b", "waiting", 2),
      rec("c", "waiting", 1, { waitingTool: "" }),
    ]);
    expect(withTool.detail).toBe("Bash");
    expect(without.detail).toBe("");
    expect(empty.detail).toBe("");
  });

  test("an idle row's detail is Waiting for your next message", () => {
    const [row] = needsYouRows([rec("a", "idle", 1, { waitingTool: "Bash" })]);
    expect(row.detail).toBe("Waiting for your next message");
    const [fin] = needsYouRows([rec("b", "finished", 1, { waitingTool: "Bash" })]);
    expect(fin.detail).toBe("");
  });

  test("a session with no title is titled by the last part of its folder, and a folder that ends in a slash still gives a name", () => {
    const rows = allRows([
      rec("a", "idle", 4, { cwd: "/work/alpha/" }),
      rec("b", "idle", 3, { cwd: "/work/beta" }),
      rec("c", "idle", 2, { cwd: "/work/gamma", title: "Named" }),
      rec("d", "idle", 1, { cwd: "/work/delta", title: "  " }),
    ]);
    expect(rows.map((r) => r.title)).toEqual(["alpha", "beta", "Named", "delta"]);
  });

  test("canCopy is true only for Claude Code", () => {
    const rows = allRows([
      rec("a", "idle", 4, { harness: "claude-code" }),
      rec("b", "idle", 3, { harness: "codex" }),
      rec("c", "idle", 2, { harness: "cursor" }),
      rec("d", "idle", 1, { harness: "Claude-Code" }),
      rec("e", "idle", 0, { harness: undefined }),
    ]);
    expect(rows.map((r) => r.canCopy)).toEqual([true, false, false, false, false]);
  });

  test("allRows keeps stale and running sessions, newest first", () => {
    const rows = allRows([
      rec("fin", "finished", 3),
      rec("run", "running", 9),
      rec("sta", "stale", 1),
      rec("wai", "waiting", 5),
      rec("idl", "idle", 5),
    ]);
    // idl and wai tie on time, so the key decides
    expect(rows.map((r) => r.key)).toEqual(["run", "idl", "wai", "fin", "sta"]);
    expect(rows.map((r) => r.label)).toEqual(["Running", "Idle", "Waiting", "Finished", "Stale"]);
  });

  test("emptyMessage: not granted wins, then no harness that is installed-silent or receiving, then nothing needs you, and null when a row exists", () => {
    const off = "Lobby's access to your sessions is switched off for this microapp";
    const waiting = [rec("w", "waiting", 1)];
    const receiving = [{ id: "codex", state: "receiving" }];
    expect(emptyMessage({ granted: false, records: waiting, harnesses: receiving })).toBe(off);
    expect(emptyMessage({ granted: false, records: [], harnesses: [] })).toBe(off);
    expect(emptyMessage({ granted: true, records: waiting, harnesses: [] })).toBeNull();
    expect(
      emptyMessage({ granted: true, records: [], harnesses: [{ id: "codex", state: "not-installed" }] }),
    ).toBe("No harness is connected");
    expect(emptyMessage({ granted: true, records: [], harnesses: [] })).toBe("No harness is connected");
    expect(emptyMessage({ granted: true, records: [], harnesses: receiving })).toBe("Nothing needs you");
    expect(
      emptyMessage({ granted: true, records: [], harnesses: [{ id: "codex", state: "installed-silent" }] }),
    ).toBe("Nothing needs you");
    expect(
      emptyMessage({
        granted: true,
        records: [rec("r", "running", 1), rec("s", "stale", 2)],
        harnesses: receiving,
      }),
    ).toBe("Nothing needs you");
  });

  test("a title of <img src=x onerror=alert(1)> comes back as those same characters", () => {
    const title = "<img src=x onerror=alert(1)>";
    const [row] = needsYouRows([rec("a", "waiting", 1, { title })]);
    expect(row.title).toBe(title);
  });

  test("an empty list, and records with fields missing, give rows or an empty list and never throw", () => {
    expect(needsYouRows([])).toEqual([]);
    expect(allRows([])).toEqual([]);
    expect(needsYouRows("nope")).toEqual([]);
    expect(allRows(undefined)).toEqual([]);
    expect(allRows(null)).toEqual([]);

    const rows = allRows([
      null,
      "text",
      42,
      {},
      { key: "nostatus", cwd: "/work/x", lastEventAt: 1 },
      { key: "weird", status: "constructor", lastEventAt: 2 },
      { key: "proto", status: "__proto__", lastEventAt: 3 },
      { key: "empty", status: "idle", title: "", cwd: "", lastEventAt: 4 },
      { key: "slash", status: "idle", cwd: "/", lastEventAt: 5 },
      { key: "bare", status: "idle" },
    ]);
    expect(rows.map((r) => r.key)).toEqual(["slash", "empty", "proto", "weird", "nostatus", "", "bare"]);
    const byKey = Object.fromEntries(rows.map((r) => [r.key, r]));
    expect(byKey.nostatus).toEqual({
      key: "nostatus",
      title: "x",
      status: "",
      label: "",
      detail: "",
      canCopy: false,
    });
    expect(byKey.weird.label).toBe("");
    expect(byKey.proto.label).toBe("");
    expect(byKey.empty.title).toBe("");
    expect(byKey.slash.title).toBe("");
    expect(byKey.bare.title).toBe("");
    expect(byKey[""].status).toBe("");
    expect(needsYouRows([{ key: "nostatus" }, { key: "weird", status: "constructor" }])).toEqual([]);

    expect(emptyMessage()).toBe("Lobby's access to your sessions is switched off for this microapp");
    expect(emptyMessage(null)).toBe("Lobby's access to your sessions is switched off for this microapp");
    expect(emptyMessage({ granted: true })).toBe("No harness is connected");
    expect(emptyMessage({ granted: true, records: "x", harnesses: "y" })).toBe("No harness is connected");
  });

  test("the input array and its records are not changed", () => {
    const records = [
      rec("a", "idle", 1, { title: "A", harness: "claude-code" }),
      rec("b", "waiting", 3, { waitingTool: "Bash" }),
      rec("c", "running", 2),
    ];
    const feed = { granted: true, records, harnesses: [{ id: "codex", state: "receiving" }] };
    deepFreeze(records);
    deepFreeze(feed);
    for (const call of [
      () => needsYouRows(records),
      () => allRows(records),
      () => emptyMessage(feed),
    ]) {
      const before = structuredClone(feed);
      const result = call();
      expect(feed).toEqual(before);
      if (Array.isArray(result)) {
        expect(result).not.toBe(records);
        for (const row of result) expect(records).not.toContain(row);
      }
    }
  });

  test("rows.js imports nothing and builds no markup", () => {
    const source = readFileSync(new URL("../../../microapps/glance/rows.js", import.meta.url), "utf8");
    expect(source).not.toMatch(/^\s*import\b/m);
    expect(source).not.toMatch(/\bimport\s*\(/);
    expect(source).not.toMatch(/\brequire\s*\(/);
    expect(source).not.toMatch(/\bfrom\s+["']/);
    expect(source).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|createElement|DOMParser|\bdocument\b/);
  });
});
