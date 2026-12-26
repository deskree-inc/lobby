import { describe, expect, it } from "vitest";
import { COMMUNITY_REPO } from "../../shared/community";
import { createAppUpdates, FIRST_READ_MS, fromCommunity, READ_EVERY_MS, updatesFrom, type InstalledApp } from "./app-updates";
import type { Catalog, CatalogEntry } from "./catalog";

const entry = (id: string, version: string, path = `${id}/dist`): CatalogEntry => ({
  path, id, name: id, description: "", version, permissions: 0, asks: [], about: "", size: 0, featured: false, icon: false, banner: false, screens: 0, line: "", search: "", needs: [], uses: [],
});
const catalog = (...entries: CatalogEntry[]): Catalog => ({ ok: true, url: COMMUNITY_REPO, entries, soon: [], picks: [] });
const fromRepo = (id: string, version: string, extra: Partial<{ url: string; subfolder: string; invited: true }> = {}): InstalledApp => ({
  id, name: id.toUpperCase(), version,
  source: { kind: "git", url: extra.url ?? COMMUNITY_REPO, subfolder: extra.subfolder ?? `${id}/dist`, commit: "abc", ...(extra.invited ? { invited: true } : {}) },
});

describe("updatesFrom (ADR 0074)", () => {
  it("lists an installed Community app whose catalog version is newer", () => {
    expect(updatesFrom([fromRepo("rocket", "1.0.0"), fromRepo("poker", "2.0.0")], catalog(entry("rocket", "1.1.0"), entry("poker", "2.0.0"))))
      .toEqual([{ id: "rocket", name: "ROCKET", version: "1.0.0", to: "1.1.0" }]);
  });

  it("leaves out an older or unreadable catalog version", () => {
    expect(updatesFrom([fromRepo("rocket", "1.2.0")], catalog(entry("rocket", "1.1.0")))).toEqual([]);
    expect(updatesFrom([fromRepo("rocket", "1.2.0")], catalog(entry("rocket", "next")))).toEqual([]);
  });

  it("counts only what came from Community's own folder for that id", () => {
    const list = catalog(entry("rocket", "9.0.0"));
    expect(updatesFrom([fromRepo("rocket", "1.0.0", { url: "https://github.com/someone/else" })], list)).toEqual([]);
    expect(updatesFrom([fromRepo("rocket", "1.0.0", { subfolder: "other/dist" })], list)).toEqual([]);
    expect(updatesFrom([fromRepo("rocket", "1.0.0", { invited: true })], list)).toEqual([]);
    expect(updatesFrom([{ id: "rocket", name: "R", version: "1.0.0", source: { kind: "folder", path: "/x" } }], list)).toEqual([]);
    expect(updatesFrom([{ id: "rocket", name: "R", version: "1.0.0", source: { kind: "shipped" } }], list)).toEqual([]);
  });

  it("takes the repository's address however git would: case, a trailing slash, .git", () => {
    expect(fromCommunity({ kind: "git", url: `${COMMUNITY_REPO.toUpperCase()}.git/` })).toBe(true);
    expect(fromCommunity({ kind: "git", url: `${COMMUNITY_REPO}-fork` })).toBe(false);
  });

  it("offers no version that needs a newer Lobby than this one", () => {
    const list = catalog({ ...entry("rocket", "2.0.0"), minLobby: "0.2.0" });
    const installed = [fromRepo("rocket", "1.0.0")];
    expect(updatesFrom(installed, list, { lobby: "0.1.13" })).toEqual([]);
    expect(updatesFrom(installed, list, { lobby: "0.2.0" }).map((u) => u.to)).toEqual(["2.0.0"]);
    expect(updatesFrom(installed, list).map((u) => u.to)).toEqual(["2.0.0"]);
  });

  it("a list that couldn't be read offers nothing", () => {
    expect(updatesFrom([fromRepo("rocket", "1.0.0")], { ok: false, reason: "x" })).toEqual([]);
  });
});

describe("createAppUpdates", () => {
  function make(installed: InstalledApp[], read: () => Promise<Catalog>, automatic?: () => boolean) {
    const timers: { ms: number; fn: () => void; cleared: boolean; kind: string }[] = [];
    let reads = 0;
    const u = createAppUpdates({
      installed: () => installed,
      read: () => (reads++, read()),
      ...(automatic === undefined ? {} : { automatic }),
      timers: {
        after: (ms, fn) => { const t = { ms, fn, cleared: false, kind: "after" }; timers.push(t); return t; },
        every: (ms, fn) => { const t = { ms, fn, cleared: false, kind: "every" }; timers.push(t); return t; },
        clear: (h) => { (h as { cleared: boolean }).cleared = true; },
      },
    });
    return { u, timers, reads: () => reads };
  }
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it("reads the list a few minutes after start and every few hours, and tells listeners when the updates change", async () => {
    const installed = [fromRepo("rocket", "1.0.0")];
    const { u, timers, reads } = make(installed, async () => catalog(entry("rocket", "1.1.0")));
    let told = 0;
    u.onChange(() => told++);
    u.start();
    expect(timers.map((t) => [t.kind, t.ms])).toEqual([["after", FIRST_READ_MS], ["every", READ_EVERY_MS]]);
    timers[0]!.fn();
    await settle();
    expect(reads()).toBe(1);
    expect(u.list()).toEqual([{ id: "rocket", name: "ROCKET", version: "1.0.0", to: "1.1.0" }]);
    expect(u.updateOf("rocket")).toBe("1.1.0");
    expect(told).toBe(1);
    // The same answer again tells no one.
    timers[1]!.fn();
    await settle();
    expect(told).toBe(1);
  });

  it("reads nothing while no installed app came from Community", async () => {
    const { u, timers, reads } = make([{ id: "mine", name: "Mine", version: "1", source: { kind: "folder", path: "/x" } }], async () => catalog());
    u.start();
    timers[0]!.fn();
    await settle();
    expect(reads()).toBe(0);
  });

  it("with automatic checks off, the timer reads nothing, and the Community tab's reads still count", async () => {
    const { u, timers, reads } = make([fromRepo("rocket", "1.0.0")], async () => catalog(entry("rocket", "1.1.0")), () => false);
    u.start();
    timers[0]!.fn();
    await settle();
    expect(reads()).toBe(0);
    u.seen(catalog(entry("rocket", "1.1.0")));
    expect(u.list()).toHaveLength(1);
  });

  it("a failed read keeps what the last good one found", async () => {
    let answer: Catalog = catalog(entry("rocket", "1.1.0"));
    const { u, timers } = make([fromRepo("rocket", "1.0.0")], async () => answer);
    u.start();
    timers[0]!.fn();
    await settle();
    answer = { ok: false, reason: "offline" };
    timers[1]!.fn();
    await settle();
    expect(u.list()).toHaveLength(1);
  });

  it("follows a list the Community tab read, and an update installed takes the notice away", () => {
    const installed = [fromRepo("rocket", "1.0.0")];
    const { u } = make(installed, async () => catalog());
    u.seen(catalog(entry("rocket", "1.1.0")));
    expect(u.list()).toHaveLength(1);
    installed[0] = fromRepo("rocket", "1.1.0");
    u.installedChanged();
    expect(u.list()).toEqual([]);
  });

  it("stop clears its timers", () => {
    const { u, timers } = make([], async () => catalog());
    u.start();
    u.stop();
    expect(timers.every((t) => t.cleared)).toBe(true);
  });
});
