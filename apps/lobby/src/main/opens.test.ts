import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearOpens, openedDays, recordOpen } from "./opens";
import { expectMode } from "../../test/mode";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lobby-opens-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("the record of opens", () => {
  it("recordOpen writes today once however many times it is called", async () => {
    const file = join(dir, "opens.log");
    await recordOpen(dir, "2026-12-01");
    await recordOpen(dir, "2026-12-01");
    await Promise.all([recordOpen(dir, "2026-12-01"), recordOpen(dir, "2026-12-01"), recordOpen(dir, "2026-12-01")]);
    expect(await readFile(file, "utf8")).toBe("2026-12-01\n");
    expectMode((await stat(file)), 0o600);

    await Promise.all([recordOpen(dir, "2026-12-02"), recordOpen(dir, "2026-12-02")]);
    expect(await readFile(file, "utf8")).toBe("2026-12-01\n2026-12-02\n");
  });

  it("openedDays counts distinct days in the last 14 and ignores older ones", async () => {
    await writeFile(join(dir, "opens.log"), [
      "2025-12-01", // a year before
      "2026-11-17", // 14 days before: outside
      "2026-11-18", // 13 days before: inside
      "2026-11-30",
      "2026-12-01",
      "2026-12-01",
    ].join("\n") + "\n");
    expect(await openedDays(dir, "2026-12-01")).toEqual({ last14: 3 });
    expect(await openedDays(dir, "2026-11-18")).toEqual({ last14: 2 });
  });

  it("a missing file counts as zero", async () => {
    expect(await openedDays(dir, "2026-12-01")).toEqual({ last14: 0 });
  });

  it("openedDays ignores dates after today and lines that are not dates", async () => {
    await writeFile(join(dir, "opens.log"), [
      "2026-12-02",
      "2027-01-01",
      "2026-02-30",
      "2026-1-1",
      " 2026-11-30",
      "not a date",
      "",
      "2026-11-29",
    ].join("\n"));
    expect(await openedDays(dir, "2026-12-01")).toEqual({ last14: 1 });

    for (const bad of ["2026-02-30", "2026-1-01", "2026-12-01\n", ""]) {
      await expect(openedDays(dir, bad)).rejects.toThrow("Not a date: YYYY-MM-DD expected");
      await expect(recordOpen(dir, bad)).rejects.toThrow("Not a date: YYYY-MM-DD expected");
    }
    // A file that does not end in a newline still gets today on a line of its own.
    await recordOpen(dir, "2026-12-01");
    expect(await openedDays(dir, "2026-12-01")).toEqual({ last14: 2 });
  });

  it("a cleared line stops the days on or before it from counting, and later days count", async () => {
    const file = join(dir, "opens.log");
    await writeFile(file, [
      "2026-11-20",
      "2026-11-25",
      "cleared 2026-11-25",
      "2026-11-28",
      "cleared 2026-11-10", // an earlier Clear: the latest one holds
      "cleared not-a-date",
      "2026-12-01",
    ].join("\n") + "\n");
    expect(await openedDays(dir, "2026-12-01")).toEqual({ last14: 2 });
    expect(await openedDays(dir, "2026-11-25")).toEqual({ last14: 0 });

    // A day on or before the Clear is not written again; a later one is.
    const before = await readFile(file, "utf8");
    await recordOpen(dir, "2026-11-25");
    await recordOpen(dir, "2026-11-24");
    expect(await readFile(file, "utf8")).toBe(before);
    await recordOpen(dir, "2026-12-02");
    expect(await openedDays(dir, "2026-12-02")).toEqual({ last14: 3 });
  });

  it("clearOpens leaves one cleared line, owner-only even when the file was not", async () => {
    const file = join(dir, "opens.log");
    await writeFile(file, "2026-11-30\n2026-12-01\n");
    await chmod(file, 0o644);
    await clearOpens(dir, "2026-12-01");
    expect(await readFile(file, "utf8")).toBe("cleared 2026-12-01\n");
    expectMode((await stat(file)), 0o600);
    expect(await openedDays(dir, "2026-12-01")).toEqual({ last14: 0 });
    await expect(clearOpens(dir, "2026-12-1")).rejects.toThrow("Not a date: YYYY-MM-DD expected");
  });
});
