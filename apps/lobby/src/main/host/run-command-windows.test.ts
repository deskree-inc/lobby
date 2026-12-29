// Direct commands on Windows, with the real git and gh of the computer the tests run on (ADR 0109). The rest of what a
// command does is in run-command.test.ts, whose stand-in programs Windows can't start.
import { execFileSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commandEnvNames } from "../platform";
import type { Grants } from "../microapps/grants";
import type { Microapp } from "../microapps/manifest";
import { createDirectCommands, whyNoAlways, type CommandAnswer, type DirectCommands } from "./run-command";

const CHANGEABLE = "the program is in a folder the microapp can change";
const NAMES_WRITABLE = "an argument names a folder the microapp can change";
const HOME_WRITABLE = "the microapp can change the settings programs read from your home folder";
const SYSTEM = "C:\\Windows\\System32";
const WHERE = join(SYSTEM, "where.exe");

describe.runIf(process.platform === "win32")("direct commands on Windows", () => {
  let dir: string;
  let repo: string;
  let home: string;
  let work: string;
  let writable: string[];
  let answer: CommandAnswer;
  let asked: { argv: string[]; why: string | undefined }[];
  let commands: DirectCommands;

  beforeEach(async () => {
    // (by its real name, as Lobby's own folder is: the temporary folder of a build machine is given by a short one)
    dir = realpathSync.native(await mkdtemp(join(tmpdir(), "lobby-commands-")));
    home = join(dir, "home");
    repo = join(dir, "code", "orbit");
    work = join(dir, "data", "probe", "work");
    for (const folder of [home, repo, work]) mkdirSync(folder, { recursive: true });
    writable = [];
    answer = "run-once";
    asked = [];
    commands = createDirectCommands({
      dir, grants: { has: () => true, onChange: () => () => undefined } as unknown as Grants,
      registry: { list: () => [], get: (id) => ({ id, name: "Made-up probe" }) as Microapp },
      workDir: () => work, env: commandEnvNames(), installOf: () => "install-1", writableFolders: () => writable, home,
      ask: async (_name, argv, _cwd, why) => { asked.push({ argv, why }); return answer; },
      maxOutputBytes: 1024 * 1024, maxTimeoutMs: 90_000,
    });
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    commands.stopAll("probe");
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { stdio: "pipe" });

  it("a command for /usr/bin/git reads a project with the installed git, whose full path is what the person is asked about", async () => {
    git("init", "-q", "-b", "main");
    mkdirSync(join(repo, "src"));
    writeFileSync(join(repo, "src", "café.ts"), "one\n");
    git("add", ".");
    git("commit", "-q", "-m", "first");
    const args = ["-C", repo, "-c", "core.quotePath=false", "ls-tree", "-r", "-l", "-z", "--full-tree", "HEAD"];
    const r = await commands.run("probe", ["/usr/bin/git", ...args]);
    expect(r).toMatchObject({ ok: true, code: 0, stderr: "" });
    expect(r.ok && r.stdout).toMatch(/^100644 blob [0-9a-f]+ +4\tsrc\/café\.ts\0$/);
    expect(asked).toHaveLength(1);
    expect(asked[0].argv[0]).toMatch(/^[A-Z]:\\.*\\git\.exe$/i);
    expect(asked[0].argv.slice(1)).toEqual(args);
  });

  it("a command for /usr/bin/env gh runs the installed gh", async () => {
    const r = await commands.run("probe", ["/usr/bin/env", "gh", "--version"]);
    expect(r).toMatchObject({ ok: true, code: 0 });
    expect(r.ok && r.stdout).toMatch(/^gh version /);
    expect(asked[0].argv).toEqual([expect.stringMatching(/^[A-Z]:\\.*\\gh\.exe$/i), "--version"]);
  });

  it("Always is offered for git, is remembered by its full path, and then runs without asking in a new, empty folder", async () => {
    answer = "always";
    const argv = ["/usr/bin/git", "rev-parse", "--show-prefix"];
    await commands.run("probe", argv);
    expect(asked).toHaveLength(1);
    expect(asked[0].why).toBeUndefined();
    expect(await commands.run("probe", argv)).toMatchObject({ ok: true });
    expect(asked).toHaveLength(1);
    expect(commands.remembered("probe").map((r) => r.argv)).toEqual([asked[0].argv]);
    await commands.run("probe", ["/usr/bin/git", "rev-parse", "--show-cdup"]);
    expect(asked).toHaveLength(2);
    answer = "always";
    const cwd = await commands.run("probe", [join(SYSTEM, "cmd.exe"), "/d", "/c", "cd"]);
    expect(cwd.ok && basename(cwd.stdout.trim())).toMatch(/^lobby-run-/);
    expect(readdirSync(work)).toEqual([]);
  });

  it("when neither is installed, the microapp is told which and the person isn't asked", async () => {
    vi.stubEnv("PATH", SYSTEM);
    for (const name of ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)", "LOCALAPPDATA"]) vi.stubEnv(name, join(dir, "nothing"));
    expect(await commands.run("probe", ["/usr/bin/git", "status"])).toEqual({ ok: false, reason: "Git is not installed on this computer, or Lobby could not find it." });
    expect(await commands.run("probe", ["/usr/bin/env", "gh", "api"])).toEqual({ ok: false, reason: "GitHub's gh is not installed on this computer, or Lobby could not find it." });
    expect(asked).toEqual([]);
  });

  const why = (argv: string[], granted: string[] = [], path = SYSTEM) => whyNoAlways(argv, work, granted, true, home, path);

  it("Always is not offered for a program in a folder the microapp can write, or while one is on PATH", () => {
    const granted = join(dir, "code");
    mkdirSync(join(granted, "bin"), { recursive: true });
    writeFileSync(join(granted, "bin", "tool.exe"), "");
    expect(why([WHERE, "x"], [granted])).toBeUndefined();
    // A second name outside the folders only an administrator can write is one the microapp could change it by.
    writeFileSync(join(home, "own.exe"), "");
    expect(why([join(home, "own.exe")], [granted])).toBeUndefined();
    linkSync(join(home, "own.exe"), join(granted, "same.exe"));
    expect(why([join(home, "own.exe")], [granted])).toBe(CHANGEABLE);
    expect(why([join(granted, "bin", "tool.exe")], [granted])).toBe(CHANGEABLE);
    expect(why([join(granted, "bin", "TOOL.EXE").replaceAll("\\", "/")], [granted])).toBe(CHANGEABLE);
    expect(why([WHERE], [granted], `${SYSTEM};${join(granted, "bin")}`)).toBe(CHANGEABLE);
    expect(why([WHERE], [granted], `${SYSTEM};"${join(granted, "bin")}"`)).toBe(CHANGEABLE);
    expect(why([WHERE], [granted], `bin;${SYSTEM}`)).toBe(CHANGEABLE);
    // (an empty one, as a last ";" leaves, is nothing on Windows)
    expect(why([WHERE], [granted], `${SYSTEM};;C:\\Windows;`)).toBeUndefined();
  });

  it("Always is not offered when an argument names a folder the microapp can write, in any of the ways Windows writes one", () => {
    const granted = join(home, "notes");
    mkdirSync(granted);
    for (const arg of [granted, granted.toUpperCase(), granted.replaceAll("\\", "/"), `--out=${granted}\\x`, granted.replaceAll("\\", "\\\\"), work,
      "~\\notes", "%USERPROFILE%\\notes\\x", "$env:USERPROFILE/notes", "C:\\Users\\SOMEON~1\\notes"]) expect(why([WHERE, arg], [granted]), arg).toBe(NAMES_WRITABLE);
    for (const arg of ["HEAD~1", "origin/main~2", repo, "C:\\Windows", "--since=1.day.ago"]) expect(why([WHERE, arg], [granted]), arg).toBeUndefined();
    vi.stubEnv("APPDATA", join(dir, "data"));
    expect(why([WHERE, "%APPDATA%\\probe\\work\\x"])).toBe(NAMES_WRITABLE);
    expect(why([WHERE, "$env:APPDATA\\probe\\work"])).toBe(NAMES_WRITABLE);
  });

  it("Always is not offered while a folder granted for writing holds the settings programs read", () => {
    for (const parts of [[], [".config", "git"], ["AppData", "Roaming", "GitHub CLI"], ["Documents"], ["OneDrive", "Documents"], ["Documents", "PowerShell"]]) {
      const folder = join(home, ...parts);
      mkdirSync(folder, { recursive: true });
      expect(why([WHERE, "x"], [folder]), folder).toBe(HOME_WRITABLE);
    }
    mkdirSync(join(home, "Documents", "invoices"), { recursive: true });
    expect(why([WHERE, "x"], [join(home, "Documents", "invoices")])).toBeUndefined();
  });

  it("the time limit ends the command and what it started", async () => {
    const note = join(dir, "pid");
    const script = `const c = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], { stdio: "ignore" });
require("node:fs").writeFileSync(${JSON.stringify(note)}, String(c.pid)); setTimeout(() => {}, 20000);`;
    const r = await commands.run("probe", [process.execPath, "-e", script], { timeoutMs: 3000 });
    expect(r).toEqual({ ok: false, reason: "The command was ended before it finished." });
    expect(existsSync(note)).toBe(true);
    const pid = Number(readFileSync(note, "utf8"));
    const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
    for (let i = 0; i < 100 && alive(); i += 1) await new Promise((ok) => setTimeout(ok, 100));
    expect(alive()).toBe(false);
  });

  it("a program the command starts opens no window", async () => {
    const look = `Add-Type -Namespace W -Name U -MemberDefinition '[DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow(); [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);'; [W.U]::IsWindowVisible([W.U]::GetConsoleWindow())`;
    const script = `process.stdout.write(require("node:child_process").execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", process.argv[1]], { stdio: ["ignore", "pipe", "ignore"] }))`;
    const r = await commands.run("probe", [process.execPath, "-e", script, look]);
    expect(r).toMatchObject({ ok: true, code: 0 });
    expect(r.ok && r.stdout.trim()).toBe("False");
  }, 120_000);
});
