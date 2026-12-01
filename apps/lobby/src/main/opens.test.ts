import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openedDays, recordOpen } from "./opens";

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
    expect((await stat(file)).mode & 0o777).toBe(0o600);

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
});
