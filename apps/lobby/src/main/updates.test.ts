import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  appBundleOf, CHECK_EVERY_MS, COULD_NOT_CHECK, createUpdates, feedUrl, FIRST_CHECK_MS, NOT_FROM_A_RELEASE, NOT_IN_APPLICATIONS,
  NOT_INSTALLED, NOT_ON_THIS_SYSTEM, NOT_SIGNED, newestRelease, plainNotes, releaseIsNewer, RELEASES_API_URL, UPDATE_REPO, whyCannotUpdate,
  type UpdaterEvents,
} from "./updates";
import { expectMode } from "../../test/mode";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lobby-updates-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

// A fake updater that records what it was asked and lets the test answer as Electron's would, and timers the test
// fires by hand.
function make(opts: { unavailable?: string; setFeedThrows?: boolean; version?: string; releases?: () => Promise<unknown> } = {}) {
  const calls: string[] = [];
  let events: UpdaterEvents | undefined;
  const timers: { kind: "after" | "every"; ms: number; fn: () => void; cleared: boolean }[] = [];
  let now = 1_000;
  const updates = createUpdates({
    dir, version: opts.version ?? "0.2.0", platform: "darwin", arch: "arm64",
    unavailable: async () => opts.unavailable,
    updater: {
      setFeed: (url) => {
        calls.push(`feed ${url}`);
        if (opts.setFeedThrows) throw new Error("Could not get code signature for running application");
      },
      check: () => void calls.push("check"),
      install: () => void calls.push("install"),
      listen: (e) => {
        events = e;
      },
    },
    timers: {
      after: (ms, fn) => {
        const t = { kind: "after" as const, ms, fn, cleared: false };
        timers.push(t);
        return t;
      },
      every: (ms, fn) => {
        const t = { kind: "every" as const, ms, fn, cleared: false };
        timers.push(t);
        return t;
      },
      clear: (handle) => {
        (handle as { cleared: boolean }).cleared = true;
      },
    },
    now: () => now,
    ...(opts.releases === undefined ? {} : { releases: opts.releases }),
  });
  const live = () => timers.filter((t) => !t.cleared);
  return { updates, calls, timers, live, events: () => events!, tick: (ms: number) => (now += ms) };
}

describe("feedUrl", () => {
  it("is update.electronjs.org's address for the releases repository, the platform and the running version", () => {
    expect(feedUrl("darwin", "arm64", "0.2.0")).toBe(`https://update.electronjs.org/${UPDATE_REPO}/darwin-arm64/0.2.0`);
  });

  it("refuses a version or a platform that could change the address", () => {
    expect(() => feedUrl("darwin", "arm64", "0.2.0/../../x")).toThrow();
    expect(() => feedUrl("darwin/..", "arm64", "0.2.0")).toThrow();
    expect(() => feedUrl("darwin", "arm64?x=1", "0.2.0")).toThrow();
  });
});

describe("plainNotes", () => {
  it("takes markup and Markdown marks out and keeps the words", () => {
    expect(plainNotes("## What's new\n\n- **Faster** <b>board</b>\n- `fix`")).toBe("What's new - Faster board - fix");
  });

  it("shortens long notes", () => {
    expect(plainNotes("a".repeat(1000), 10)).toBe(`${"a".repeat(9)}…`);
  });
});

describe("a build that cannot update", () => {
  it("never names the feed, never checks and says why", async () => {
    const { updates, calls, timers } = make({ unavailable: NOT_SIGNED });
    await updates.start();
    expect(updates.state().phase).toEqual({ kind: "unavailable", reason: NOT_SIGNED });
    updates.check();
    expect(calls).toEqual([]);
    expect(timers).toEqual([]);
  });

  it("an updater that refuses the feed (an unverifiable app) leaves it unavailable, and it never checks", async () => {
    const { updates, calls, timers } = make({ setFeedThrows: true });
    await updates.start();
    expect(updates.state().phase).toEqual({ kind: "unavailable", reason: NOT_SIGNED });
    updates.check();
    expect(calls.filter((c) => c === "check")).toEqual([]);
    expect(timers).toEqual([]);
  });

  it("a version the feed cannot name leaves it unavailable and names no feed", async () => {
    const { updates, calls } = make({ version: "not a version" });
    await updates.start();
    expect(updates.state().phase.kind).toBe("unavailable");
    expect(calls).toEqual([]);
  });
});

describe("a build that can update", () => {
  it("sets the feed once and checks a minute after start, then every few hours", async () => {
    const { updates, calls, live } = make();
    await updates.start();
    expect(calls).toEqual([`feed https://update.electronjs.org/${UPDATE_REPO}/darwin-arm64/0.2.0`]);
    expect(live().map((t) => [t.kind, t.ms])).toEqual([["after", FIRST_CHECK_MS], ["every", CHECK_EVERY_MS]]);
    live()[0]!.fn();
    expect(calls.at(-1)).toBe("check");
    expect(updates.state().phase).toEqual({ kind: "checking" });
  });

  it("automatic checks are on by default and off when the person turns them off, kept across starts", async () => {
    const first = make();
    await first.updates.start();
    expect(first.updates.state().automatic).toBe(true);
    first.updates.setAutomatic(false);
    expect(first.live()).toEqual([]);
    expectMode(statSync(join(dir, "updates.json")), 0o600);

    const again = make();
    await again.updates.start();
    expect(again.updates.state().automatic).toBe(false);
    expect(again.timers).toEqual([]);
    // Check now still works with automatic checks off.
    again.updates.check();
    expect(again.calls.at(-1)).toBe("check");
  });

  it("turning automatic checks on again schedules them", async () => {
    writeFileSync(join(dir, "updates.json"), JSON.stringify({ automatic: false }));
    const { updates, live } = make();
    await updates.start();
    expect(live()).toEqual([]);
    updates.setAutomatic(true);
    expect(live().map((t) => t.kind)).toEqual(["after", "every"]);
  });

  it("refuses a setting that is not on or off", async () => {
    const { updates } = make();
    await updates.start();
    expect(() => updates.setAutomatic("yes")).toThrow("on or off");
  });

  it("up to date: the time it heard back is kept", async () => {
    const { updates, events, tick } = make();
    await updates.start();
    updates.check();
    tick(5_000);
    events().notAvailable();
    expect(updates.state()).toMatchObject({ phase: { kind: "up-to-date" }, checkedAt: 6_000 });
    expect(JSON.parse(readFileSync(join(dir, "updates.json"), "utf8"))).toEqual({ automatic: true, checkedAt: 6_000 });
  });

  it("a newer release downloads, then is ready with its version and notes as plain text, and installs on Restart", async () => {
    const { updates, events, calls } = make();
    await updates.start();
    expect(updates.install()).toBe(false);
    updates.check();
    events().available();
    expect(updates.state().phase).toEqual({ kind: "downloading" });
    // Check now does nothing while it downloads.
    updates.check();
    expect(calls.filter((c) => c === "check")).toHaveLength(1);
    events().downloaded("0.3.0", "<p>A <em>new</em> board</p>");
    expect(updates.state().phase).toEqual({ kind: "ready", version: "0.3.0", notes: "A new board" });
    expect(updates.install()).toBe(true);
    expect(calls.at(-1)).toBe("install");
  });

  it("a failure says so in Lobby's words, never the feed's, and the next check can run", async () => {
    const { updates, events, calls } = make();
    await updates.start();
    updates.check();
    events().error();
    expect(updates.state().phase).toEqual({ kind: "failed", reason: COULD_NOT_CHECK });
    updates.check();
    expect(calls.filter((c) => c === "check")).toHaveLength(2);
  });

  it("a failure after a download is ready keeps it ready", async () => {
    const { updates, events } = make();
    await updates.start();
    updates.check();
    events().downloaded("0.3.0", "");
    events().error();
    expect(updates.state().phase.kind).toBe("ready");
  });

  it("tells each listener of a change, and one that throws stops none of the others", async () => {
    const { updates, events } = make();
    let heard = 0;
    updates.onChange(() => {
      throw new Error("boom");
    });
    const off = updates.onChange(() => void heard++);
    await updates.start();
    const before = heard;
    updates.check();
    events().notAvailable();
    expect(heard).toBe(before + 2);
    off();
    events().error();
    expect(heard).toBe(before + 2);
  });

  it("a broken updates.json gives the defaults", async () => {
    writeFileSync(join(dir, "updates.json"), "{not json");
    const { updates } = make();
    await updates.start();
    expect(updates.state()).toEqual({ version: "0.2.0", phase: { kind: "idle" }, automatic: true });
  });

  it("stop clears the timers", async () => {
    const { updates, live } = make();
    await updates.start();
    updates.stop();
    expect(live()).toEqual([]);
  });
});

describe("newestRelease", () => {
  it("is the newest tag on GitHub's list, drafts left out and pre-releases kept, without its v", () => {
    expect(newestRelease([
      { tag_name: "v0.1.0-unsigned", prerelease: true },
      { tag_name: "v0.3.0", draft: true },
      { tag_name: "v0.2.0-unsigned", prerelease: true },
      { tag_name: "v0.1.1-unsigned", prerelease: true },
      { tag_name: "not-a-version" },
      "junk", null,
    ])).toBe("0.2.0-unsigned");
  });

  it("is undefined for anything that isn't a list of releases", () => {
    expect(newestRelease({ message: "Not Found" })).toBeUndefined();
    expect(newestRelease([])).toBeUndefined();
    expect(newestRelease([{ tag_name: 3 }])).toBeUndefined();
  });

  it("compares the numbers only, so the preview's own tag is not newer than the build", () => {
    expect(releaseIsNewer("0.1.1-unsigned", "0.1.1")).toBe(false);
    expect(releaseIsNewer("0.1.2-unsigned", "0.1.1")).toBe(true);
    expect(releaseIsNewer("0.1.0", "0.1.1")).toBe(false);
  });

  it("reads the repository's own releases, from GitHub's API", () => {
    expect(RELEASES_API_URL).toBe(`https://api.github.com/repos/${UPDATE_REPO}/releases?per_page=20`);
  });
});

describe("a packaged build that cannot update itself, reading the list of releases (ADR 0074)", () => {
  const list = (...tags: string[]) => async () => tags.map((tag_name) => ({ tag_name, prerelease: true }));

  it("reads it a minute after start and every few hours, and says when a newer one is out, never naming the feed", async () => {
    let reads = 0;
    const { updates, calls, live } = make({ unavailable: NOT_SIGNED, version: "0.1.1", releases: async () => {
      reads++;
      return [{ tag_name: "v0.1.2-unsigned" }];
    } });
    await updates.start();
    expect(updates.state().phase).toEqual({ kind: "unavailable", reason: NOT_SIGNED, watching: true });
    expect(live().map((t) => [t.kind, t.ms])).toEqual([["after", FIRST_CHECK_MS], ["every", CHECK_EVERY_MS]]);
    live()[0]!.fn();
    await new Promise((r) => setTimeout(r, 0));
    expect(reads).toBe(1);
    expect(updates.state().phase).toEqual({ kind: "unavailable", reason: NOT_SIGNED, watching: true, newer: "0.1.2" });
    expect(updates.state().checkedAt).toBe(1_000);
    expect(calls).toEqual([]);
  });

  it("says nothing new when the newest release is this one", async () => {
    const { updates } = make({ unavailable: NOT_IN_APPLICATIONS, version: "0.1.1", releases: list("v0.1.1-unsigned", "v0.1.0-unsigned") });
    await updates.start();
    updates.check();
    await new Promise((r) => setTimeout(r, 0));
    expect(updates.state().phase).toEqual({ kind: "unavailable", reason: NOT_IN_APPLICATIONS, watching: true });
  });

  it("a list that can't be read changes nothing", async () => {
    const { updates } = make({ unavailable: NOT_SIGNED, version: "0.1.1", releases: async () => { throw new Error("offline"); } });
    await updates.start();
    updates.check();
    await new Promise((r) => setTimeout(r, 0));
    expect(updates.state().phase).toEqual({ kind: "unavailable", reason: NOT_SIGNED, watching: true });
    expect(updates.state().checkedAt).toBeUndefined();
  });

  it("with automatic checks off, only Check now reads it", async () => {
    let reads = 0;
    const { updates, live } = make({ unavailable: NOT_SIGNED, version: "0.1.1", releases: async () => (reads++, []) });
    await updates.start();
    updates.setAutomatic(false);
    expect(live()).toEqual([]);
    updates.check();
    await new Promise((r) => setTimeout(r, 0));
    expect(reads).toBe(1);
  });

  it("a run from source never reads it", async () => {
    let reads = 0;
    const { updates, timers } = make({ unavailable: NOT_FROM_A_RELEASE, releases: async () => (reads++, []) });
    await updates.start();
    updates.check();
    await new Promise((r) => setTimeout(r, 0));
    expect(updates.state().phase).toEqual({ kind: "unavailable", reason: NOT_FROM_A_RELEASE });
    expect(timers).toEqual([]);
    expect(reads).toBe(0);
  });

  it("an updater that refuses the feed reads the list instead", async () => {
    const { updates } = make({ setFeedThrows: true, version: "0.1.1", releases: list("v0.2.0") });
    await updates.start();
    updates.check();
    await new Promise((r) => setTimeout(r, 0));
    expect(updates.state().phase).toEqual({ kind: "unavailable", reason: NOT_SIGNED, watching: true, newer: "0.2.0" });
  });
});

describe("whyCannotUpdate", () => {
  const SIGNED = "Executable=/Applications/Lobby.app/Contents/MacOS/Lobby\nAuthority=Developer ID Application: Example (TEAM123456)\nAuthority=Developer ID Certification Authority\n";
  const build = (over: Partial<Parameters<typeof whyCannotUpdate>[0]> = {}) => ({
    isPackaged: true, platform: "darwin", inApplications: () => true, signature: async () => SIGNED, ...over,
  });

  it("a packaged Mac app in Applications signed with a Developer ID can update", async () => {
    expect(await whyCannotUpdate(build())).toBeUndefined();
  });

  it("a run from source, another system, an ad hoc or unsigned app, or one outside Applications cannot", async () => {
    expect(await whyCannotUpdate(build({ isPackaged: false }))).toBe(NOT_FROM_A_RELEASE);
    expect(await whyCannotUpdate(build({ platform: "linux" }))).toBe(NOT_ON_THIS_SYSTEM);
    expect(await whyCannotUpdate(build({ platform: "win32" }))).toBe(NOT_INSTALLED);
    expect(await whyCannotUpdate(build({ signature: async () => "Executable=x\nSignature=adhoc\n" }))).toBe(NOT_SIGNED);
    expect(await whyCannotUpdate(build({ signature: async () => { throw new Error("code object is not signed at all"); } }))).toBe(NOT_SIGNED);
    expect(await whyCannotUpdate(build({ inApplications: () => false }))).toBe(NOT_IN_APPLICATIONS);
  });

  it("on Windows, a Lobby its installer put in place can, signed or not, and an unzipped copy cannot", async () => {
    const unsigned = async () => { throw new Error("no codesign on Windows"); };
    expect(await whyCannotUpdate(build({ platform: "win32", installed: () => true, signature: unsigned, inApplications: () => false }))).toBeUndefined();
    expect(await whyCannotUpdate(build({ platform: "win32", installed: () => false }))).toBe(NOT_INSTALLED);
    expect(await whyCannotUpdate(build({ platform: "win32", installed: () => true, isPackaged: false }))).toBe(NOT_FROM_A_RELEASE);
    expect(await whyCannotUpdate(build({ platform: "linux", installed: () => true }))).toBe(NOT_ON_THIS_SYSTEM);
  });

  it("finds the .app folder of the running program", () => {
    expect(appBundleOf("/Applications/Lobby.app/Contents/MacOS/Lobby")).toBe("/Applications/Lobby.app");
    expect(appBundleOf("/usr/local/bin/electron")).toBeUndefined();
  });
});
