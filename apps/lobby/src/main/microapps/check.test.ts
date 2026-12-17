import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkFolder, type CheckCode, type CheckReport } from "./check";
import { ManifestError, parseManifest } from "./manifest";

// These need what Windows does not have (ADR 0070): a save made to fail by chmod, a FIFO, a file name Windows refuses,
// a relative path to another drive, or an executable script.
const POSIX_ONLY = process.platform === "win32";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "../../../test/fixtures/microapps");
const LIMITS = { maxFiles: 2000, maxBytes: 50 * 1024 * 1024 };
const BUILD_WORDS = "Lobby uses these files as they are and never runs a build";

let tmp: string;

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "lobby-check-"));
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

const PAGE = "<!doctype html><title>Fixture</title>";
const manifest = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({ id: "checked", name: "Checked", version: "1.0.0", description: "", page: "page.html", ...extra });
const size = async (path: string) => (await stat(path)).size;
const codes = (report: CheckReport) => report.findings.map((f) => f.code);
const count = (report: CheckReport, code: CheckCode) => codes(report).filter((c) => c === code).length;
const mkfifo = (path: string) => execFileSync("mkfifo", [path]);

// A folder with a valid lobby.json and page.html, then the extra files given.
async function app(extra: Record<string, unknown> = {}, at = join(tmp, "app")): Promise<string> {
  await mkdir(at, { recursive: true });
  await writeFile(join(at, "lobby.json"), manifest(extra));
  await writeFile(join(at, "page.html"), PAGE);
  return at;
}

async function manyFiles(dir: string, from: number, to: number): Promise<void> {
  await Promise.all(Array.from({ length: to - from }, (_, i) => writeFile(join(dir, `f${from + i}.txt`), "x")));
}

describe("check", () => {
  it("a valid folder is ok with no findings", async () => {
    const dir = join(fixtures, "page-only");
    const report = await checkFolder(dir, LIMITS);
    expect(report).toMatchObject({ ok: true, findings: [], files: 2 });
    expect(report.bytes).toBe(await size(join(dir, "lobby.json")) + await size(join(dir, "page.html")));
    expect(report.microapp?.id).toBe("page-only");
  });

  it("inside-links is ok and counts each linked file once per link", async () => {
    const dir = await app();
    await mkdir(join(dir, "assets"));
    await writeFile(join(dir, "assets", "a.txt"), "some text");
    await symlink("page.html", join(dir, "page-link.html"));
    await symlink("assets", join(dir, "assets-link"));
    const report = await checkFolder(dir, LIMITS);
    expect(report).toMatchObject({ ok: true, findings: [], files: 5 });
    expect(report.bytes).toBe(await size(join(dir, "lobby.json")) + 2 * await size(join(dir, "page.html")) + 2 * await size(join(dir, "assets", "a.txt")));
  });

  it("a link pointing outside the folder is link-outside", async () => {
    const dir = await app();
    const alone = await checkFolder(dir, LIMITS);
    await writeFile(join(tmp, "secret.txt"), "a secret that must not be counted");
    await mkdir(join(tmp, "app2"));
    await writeFile(join(tmp, "app2", "other.txt"), "another folder's file");
    await symlink("../secret.txt", join(dir, "out"));
    await symlink("../app2", join(dir, "near"));
    await symlink(join(tmp, "secret.txt"), join(dir, "abs"));
    const report = await checkFolder(dir, LIMITS);
    expect(report.ok).toBe(false);
    expect(report.findings).toHaveLength(3);
    expect(report.findings.every((f) => f.code === "link-outside" && f.level === "error")).toBe(true);
    for (const name of ["out", "near", "abs"]) expect(report.findings.some((f) => f.message.includes(name))).toBe(true);
    expect({ files: report.files, bytes: report.bytes }).toEqual({ files: alone.files, bytes: alone.bytes });
  });

  it("two links pointing at each other are link-loop", async () => {
    const dir = await app();
    await symlink("b", join(dir, "a"));
    await symlink("a", join(dir, "b"));
    const report = await checkFolder(dir, LIMITS);
    expect(report.ok).toBe(false);
    expect(count(report, "link-loop")).toBeGreaterThanOrEqual(1);
  });

  it("a link to its own parent folder is link-loop and the check ends", async () => {
    const dir = await app();
    await mkdir(join(dir, "sub"));
    await symlink("..", join(dir, "sub", "up"));
    await symlink(".", join(dir, "self"));
    const report = await checkFolder(dir, LIMITS);
    expect(report.ok).toBe(false);
    const loops = report.findings.filter((f) => f.code === "link-loop");
    expect(loops).toHaveLength(2);
    expect(loops.some((f) => f.message.includes("sub/up"))).toBe(true);
    expect(loops.some((f) => f.message.includes("self"))).toBe(true);
    expect(report.files).toBe(2);
  });

  it("a named file that is missing is an error naming its path inside the folder", async () => {
    const dir = join(tmp, "app");
    await mkdir(dir);
    await writeFile(join(dir, "lobby.json"), manifest({ page: "pages/main.html", icon: "icon.svg" }));
    const report = await checkFolder(dir, LIMITS);
    expect(report.ok).toBe(false);
    const missing = report.findings.filter((f) => f.code === "missing-file");
    expect(missing).toHaveLength(2);
    expect(missing.every((f) => f.level === "error")).toBe(true);
    expect(missing.some((f) => f.message.includes("pages/main.html"))).toBe(true);
    expect(missing.some((f) => f.message.includes("icon.svg"))).toBe(true);
  });

  it.skipIf(POSIX_ONLY)("with maxFiles 2000, 2001 files is an error and the walk stops there", async () => {
    const dir = await app();
    await manyFiles(dir, 0, 1998);
    const exact = await checkFolder(dir, LIMITS);
    expect(exact).toMatchObject({ ok: true, findings: [], files: 2000 });

    await manyFiles(dir, 1998, 1999);
    const over = await checkFolder(dir, LIMITS);
    expect(over.ok).toBe(false);
    expect(codes(over)).toEqual(["too-many-files"]);
    expect(over.files).toBe(2001);

    await manyFiles(dir, 1999, 2008);
    const further = await checkFolder(dir, LIMITS);
    expect(codes(further)).toEqual(["too-many-files"]);
    expect(further.files).toBe(2001);

    // Folders of links to folders and no plain file: the walk is bounded all the same.
    const links = await app({}, join(tmp, "links"));
    for (let n = 0; n <= 40; n++) {
      await mkdir(join(links, `d${n}`));
      await symlink(`../d${n + 1}`, join(links, `d${n}`, "x"));
      await symlink(`../d${n + 1}`, join(links, `d${n}`, "y"));
    }
    const bounded = await checkFolder(links, LIMITS);
    expect(bounded.ok).toBe(false);
    expect(count(bounded, "too-many-files")).toBe(1);
  }, 30_000);

  it("with maxBytes passed, the check is too-large and the walk stops there", async () => {
    const dir = await app();
    await writeFile(join(dir, "more.txt"), "more text");
    const total = (await checkFolder(dir, LIMITS)).bytes;
    const over = await checkFolder(dir, { maxFiles: 2000, maxBytes: total - 1 });
    expect(over.ok).toBe(false);
    expect(codes(over)).toEqual(["too-large"]);
    expect(await checkFolder(dir, { maxFiles: 2000, maxBytes: total })).toMatchObject({ ok: true, findings: [], bytes: total });
  });

  it("a folder declaring a service is refused as a local program", async () => {
    const dir = await app({ service: "service/" });
    const report = await checkFolder(dir, LIMITS);
    expect(report.ok).toBe(false);
    expect(report.findings).toEqual([{ level: "error", code: "local-program", message: expect.any(String) }]);
    expect(report.microapp?.later?.localProgram).toBe("service/");
  });

  it("a folder declaring shared sessions with a host.js is ok with no findings", async () => {
    const dir = await app({ sharedSessions: true });
    await writeFile(join(dir, "host.js"), "// host");
    expect(await checkFolder(dir, LIMITS)).toMatchObject({ ok: true, findings: [] });
    expect(await checkFolder(join(fixtures, "session-probe"), LIMITS)).toMatchObject({ ok: true, findings: [] });
    const full = await checkFolder(join(fixtures, "full-manifest"), LIMITS);
    expect(full.ok).toBe(false);
    expect(codes(full)).toContain("local-program");
    expect(codes(full)).not.toContain("host-js-missing");
  });

  it("a folder declaring shared sessions with no host.js is an error", async () => {
    const dir = await app({ sharedSessions: true });
    const report = await checkFolder(dir, LIMITS);
    expect(report.ok).toBe(false);
    expect(report.findings).toEqual([{
      level: "error", code: "host-js-missing", message: "This app uses shared sessions but has no host.js.",
    }]);

    // A host.js that is a folder, or only deeper down, is not one at the top.
    await mkdir(join(dir, "host.js"));
    expect(codes(await checkFolder(dir, LIMITS))).toEqual(["host-js-missing"]);
    await rm(join(dir, "host.js"), { recursive: true });
    await mkdir(join(dir, "lib"));
    await writeFile(join(dir, "lib", "host.js"), "// host");
    expect(codes(await checkFolder(dir, LIMITS))).toEqual(["host-js-missing"]);
  });

  it("check reports sessions-with-acting as a warning and still passes", async () => {
    const sentence = (name: string) =>
      `Anyone in a shared session with ${name} could get it to change files or run commands.`;
    for (const permissions of [["agent-act"], ["commands"]]) {
      const dir = await app({ sharedSessions: true, permissions });
      await writeFile(join(dir, "host.js"), "// host");
      expect(await checkFolder(dir, LIMITS)).toMatchObject({
        ok: true, findings: [{ level: "warning", code: "sessions-with-acting", message: sentence("Checked") }],
      });
      await rm(dir, { recursive: true });
    }

    const reading = await app({ sharedSessions: true, permissions: ["agent-read"] });
    await writeFile(join(reading, "host.js"), "// host");
    const report = await checkFolder(reading, LIMITS);
    expect(report.ok).toBe(true);
    expect(codes(report)).not.toContain("sessions-with-acting");
    await rm(reading, { recursive: true });

    // A name that could fake another line is not repeated.
    for (const name of ["Checked\nwarning made-up: a line of its own", "Checked\u202Edekcehc"]) {
      const dir = await app({ name, sharedSessions: true, permissions: ["agent-act"] });
      await writeFile(join(dir, "host.js"), "// host");
      const named = await checkFolder(dir, LIMITS);
      expect(named.ok).toBe(true);
      expect(named.findings).toEqual([{ level: "warning", code: "sessions-with-acting", message: sentence("this microapp") }]);
      expect(named.findings[0]!.message).not.toContain(name);
      await rm(dir, { recursive: true });
    }
  });

  it("a host.js in a folder that does not declare shared sessions is ignored", async () => {
    const dir = await app();
    const before = await checkFolder(dir, LIMITS);
    await writeFile(join(dir, "host.js"), "// host");
    const report = await checkFolder(dir, LIMITS);
    expect(report).toMatchObject({ ok: true, findings: [] });
    expect(report.findings).toEqual(before.findings);
  });

  it("an unknown top-level field is an unknown-field warning", async () => {
    const dir = await app({ colour: "red" });
    const report = await checkFolder(dir, LIMITS);
    expect(report.ok).toBe(true);
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]).toMatchObject({ level: "warning", code: "unknown-field" });
    expect(report.findings[0]!.message).toContain("colour");
  });

  it("builds-at-import is ok with a build-files warning, and its marker file is absent after the check", async () => {
    const dir = join(fixtures, "builds-at-import");
    const report = await checkFolder(dir, LIMITS);
    expect(report.ok).toBe(true);
    expect(report.files).toBe(3);
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]).toMatchObject({ level: "warning", code: "build-files" });
    expect(report.findings[0]!.message).toContain(BUILD_WORDS);
    expect((await readdir(dir)).sort()).toEqual(["lobby.json", "package.json", "page.html"]);
  });

  it.skipIf(POSIX_ONLY)("a FIFO in the folder is special-file, and the check does not block", async () => {
    const dir = await app();
    mkfifo(join(dir, "pipe"));
    const report = await checkFolder(dir, LIMITS);
    expect(report.ok).toBe(false);
    expect(report.findings).toEqual([{ level: "error", code: "special-file", message: expect.stringContaining("pipe") }]);

    const fifoManifest = join(tmp, "fifo-manifest");
    await mkdir(fifoManifest);
    mkfifo(join(fifoManifest, "lobby.json"));
    const refused = await checkFolder(fifoManifest, LIMITS);
    expect(count(refused, "manifest")).toBe(1);
    expect(count(refused, "special-file")).toBe(1);
    expect(refused.microapp).toBeUndefined();

    const dangling = await app({}, join(tmp, "dangling"));
    await symlink("nowhere.txt", join(dangling, "gone"));
    expect(codes(await checkFolder(dangling, LIMITS))).toEqual(["special-file"]);
  });

  it("a missing, unreadable or refused lobby.json is one manifest error and no microapp", async () => {
    const cases: [string, string | undefined][] = [["none", undefined], ["not-json", "{not json"], ["refused", manifest({ id: "Bad.Id" })]];
    for (const [name, text] of cases) {
      const dir = join(tmp, name);
      await mkdir(dir);
      await writeFile(join(dir, "page.html"), PAGE);
      if (text !== undefined) await writeFile(join(dir, "lobby.json"), text);
      const report = await checkFolder(dir, LIMITS);
      expect(report.ok, name).toBe(false);
      expect(codes(report), name).toEqual(["manifest"]);
      expect(report.microapp, name).toBeUndefined();
    }
    let thrown: unknown;
    try {
      parseManifest(JSON.parse(manifest({ id: "Bad.Id" })), join(tmp, "refused"));
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ManifestError);
    expect((await checkFolder(join(tmp, "refused"), LIMITS)).findings[0]!.message).toBe((thrown as ManifestError).message);

    const absent = join(tmp, "does-not-exist");
    const report = await checkFolder(absent, LIMITS);
    expect(report.ok).toBe(false);
    expect(codes(report)).toEqual(["manifest"]);
    expect(report.findings[0]!.message).not.toContain(absent);
  });

  it.skipIf(POSIX_ONLY)("no message holds the folder's absolute path", async () => {
    const outside = join(tmp, "secret.txt");
    await writeFile(outside, "outside");
    const dir = await app({ page: "missing.html", service: "service/", sharedSessions: true, colour: "red" });
    await writeFile(join(dir, "package.json"), "{}");
    await symlink(outside, join(dir, "out"));
    await symlink(".", join(dir, "self"));
    mkfifo(join(dir, "pipe"));
    const broken = join(tmp, "broken");
    await mkdir(broken);
    await writeFile(join(broken, "lobby.json"), "{not json");

    const first = await checkFolder(dir, LIMITS);
    expect(new Set(codes(first))).toEqual(new Set<CheckCode>(["missing-file", "link-outside", "link-loop", "special-file", "local-program", "host-js-missing", "unknown-field", "build-files"]));
    expect(codes(await checkFolder(broken, LIMITS))).toEqual(["manifest"]);

    const forbidden = [dir, await realpath(dir), broken, await realpath(broken), outside, await realpath(outside)];
    for (const path of [dir, await realpath(dir), broken, await realpath(broken)]) {
      for (const finding of (await checkFolder(path, LIMITS)).findings) {
        for (const text of forbidden) expect(finding.message).not.toContain(text);
      }
    }
  });

  it("a .git folder is not counted", async () => {
    const dir = await app();
    const without = await checkFolder(dir, LIMITS);
    await mkdir(join(dir, ".git", "hooks"), { recursive: true });
    await writeFile(join(dir, ".git", "hooks", "post-checkout"), "#!/bin/sh\ntouch ran.marker\n");
    await writeFile(join(dir, ".git", "package.json"), "{}");
    await writeFile(join(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
    const report = await checkFolder(dir, LIMITS);
    expect(report).toMatchObject({ ok: true, findings: [], files: without.files, bytes: without.bytes });
  });

  it("a .git link pointing outside the folder is refused", async () => {
    await mkdir(join(tmp, "elsewhere"));
    await writeFile(join(tmp, "elsewhere", "HEAD"), "ref: refs/heads/main\n");
    const dir = await app();
    await symlink("../elsewhere", join(dir, ".git"));
    const report = await checkFolder(dir, LIMITS);
    expect(report.ok).toBe(false);
    expect(report.findings).toEqual([{ level: "error", code: "link-outside", message: expect.stringContaining(".git") }]);
  });

  it.skipIf(POSIX_ONLY)("a nested .git folder is checked like any other folder", async () => {
    const dir = await app();
    const without = await checkFolder(dir, LIMITS);
    await mkdir(join(dir, "sub", ".git"), { recursive: true });
    await writeFile(join(dir, "sub", ".git", "package.json"), "{}");
    mkfifo(join(dir, "sub", ".git", "pipe"));
    const report = await checkFolder(dir, LIMITS);
    expect(report.ok).toBe(false);
    expect(report.files).toBe(without.files + 1);
    expect(report.findings).toEqual([
      { level: "error", code: "special-file", message: expect.stringContaining("sub/.git/pipe") },
      { level: "warning", code: "build-files", message: expect.stringContaining(BUILD_WORDS) },
    ]);

    // A top-level .git that is a plain file is counted like any other file.
    const file = await app({}, join(tmp, "git-file"));
    await writeFile(join(file, ".git"), "gitdir: elsewhere\n");
    expect(await checkFolder(file, LIMITS)).toMatchObject({ ok: true, findings: [], files: without.files + 1 });
  });

  it.skipIf(POSIX_ONLY)("a file name with a line break or a bidi override is not repeated in any message", async () => {
    const outside = join(tmp, "secret.txt");
    await writeFile(outside, "outside");
    const dir = await app({ page: "pages/main\u202Ehtml.exe" });
    mkfifo(join(dir, "pipe\nfake.txt"));
    await symlink(outside, join(dir, "out\u202Etxt.exe"));
    await mkdir(join(dir, "dir\u0007bell"));
    await symlink("nowhere", join(dir, "dir\u0007bell", "gone"));
    await symlink(".", join(dir, "loop\r\nsecond line"));
    const report = await checkFolder(dir, LIMITS);
    expect(new Set(codes(report))).toEqual(new Set<CheckCode>(["missing-file", "special-file", "link-outside", "link-loop"]));
    expect(report.findings).toHaveLength(5);
    for (const finding of report.findings) {
      expect(finding.message).toContain("a file whose name is not shown");
      expect(finding.message).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\u2028\u2029]/);
      for (const part of ["fake.txt", "txt.exe", "html.exe", "bell", "second line"]) expect(finding.message).not.toContain(part);
    }
  });
});
