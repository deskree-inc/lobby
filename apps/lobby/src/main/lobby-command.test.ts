// The scripts a packaged Lobby writes for the lobby command (ADR 0099), on every system: what they run, how they stay
// right after Lobby moves or updates, and what the Windows uninstaller takes away. `node` stands in for Lobby's
// executable: told to be Node alone, that is what it is.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { CMD_MARKER, forgetCommand, launcher, MARKER } from "./launcher";

const windows = process.platform === "win32";
// Prints what it was run with, as JSON, and exits with 3.
const TOOL = `console.log(JSON.stringify({ args: process.argv.slice(2), node: process.env.ELECTRON_RUN_AS_NODE })); process.exitCode = 3;`;

let base: string;
let home: string;
let bin: string;

beforeEach(() => {
  // A space, a quote, a percent sign and an accent: all of them can stand in a person's folder names.
  base = mkdtempSync(join(tmpdir(), "lobby it's 100% José "));
  home = join(base, "home");
  bin = join(home, ".local", "bin");
  mkdirSync(home);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

function tool(...folders: string[]): string {
  const dir = join(base, ...folders, "resources", "app", "out", "cli");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "lobby.mjs"), TOOL);
  return join(dir, "lobby.mjs");
}
// The person's folders as Windows names them, which the cmd script spells by variable.
const env = () => ({ ...process.env, LOCALAPPDATA: base, USERPROFILE: home });
const packaged = (target: string, program = process.execPath, platform = process.platform) =>
  launcher({ home, pathVar: "", target, program, platform, env: env() });
const scripts = () => readdirSync(bin).sort().map((name) => readFileSync(join(bin, name), "utf8"));

function runs(args: string[]): { code: number | null; out: string; err: string }[] {
  const all: [string, string[]][] = windows
    ? [["cmd.exe", ["/d", "/s", "/c", `""${join(bin, "lobby.cmd")}" ${args.map((a) => `"${a}"`).join(" ")}"`]], ["C:\\Program Files\\Git\\bin\\bash.exe", [join(bin, "lobby"), ...args]]]
    : [["/bin/sh", [join(bin, "lobby"), ...args]]];
  return all.map(([file, argv]) => {
    const r = spawnSync(file, argv, { env: env(), encoding: "utf8", windowsVerbatimArguments: file === "cmd.exe" });
    return { code: r.status, out: r.stdout, err: r.stderr };
  });
}

it("a packaged Lobby's command runs the tool on Lobby's own program, as Node, with its words and exit code", async () => {
  const status = await packaged(tool("app")).install();
  expect(status).toMatchObject({ installed: true, path: join(bin, windows ? "lobby.cmd" : "lobby") });
  expect(readdirSync(bin).sort()).toEqual(windows ? ["lobby", "lobby.cmd"] : ["lobby"]);
  for (const { code, out, err } of runs(["check", "my notes", "--json"])) {
    expect(err).toBe("");
    expect(JSON.parse(out)).toEqual({ args: ["check", "my notes", "--json"], node: "1" });
    expect(code).toBe(3);
  }
});

it("a command whose Lobby is gone says so in one line and exits 1", async () => {
  await packaged(tool("app")).install();
  rmSync(join(base, "app"), { recursive: true });
  for (const { code, out, err } of runs(["check", "x"])) {
    expect(out).toBe("");
    expect(err.trim()).toBe("lobby: Lobby is not where this command last found it. Open Lobby once, then try again.");
    expect(code).toBe(1);
  }
});

it("on Linux the command alone, with a link or with a switch opens Lobby, and with words runs the tool", async () => {
  if (windows) return;
  const program = join(base, "program");
  writeFileSync(program, '#!/bin/sh\necho "$ELECTRON_RUN_AS_NODE|$*"\n', { mode: 0o755 });
  const target = tool("app");
  await packaged(target, program, "linux").install();
  const says = (args: string[]) => runs(args)[0]!.out.trim();
  expect(says([])).toBe("|");
  expect(says(["lobby:join"])).toBe("|lobby:join");
  expect(says(["--no-sandbox"])).toBe("|--no-sandbox");
  expect(says(["check", "x"])).toBe(`1|${target} check x`);
  expect(says(["--help"])).toBe(`1|${target} --help`);
  // On a Mac the command is the tool alone.
  await packaged(target, program, "darwin").install();
  expect(says([])).toBe(`1|${target}`);
});

it("Windows gets a script for cmd and one for Git Bash, and the line for PowerShell when the folder is not on the PATH", async () => {
  const off = await packaged(tool("app"), process.execPath, "win32").install();
  expect(readdirSync(bin).sort()).toEqual(["lobby", "lobby.cmd"]);
  const cmd = readFileSync(join(bin, "lobby.cmd"), "utf8");
  expect(cmd.split("\r\n")).toContain(CMD_MARKER);
  expect(cmd.replaceAll("\r\n", "")).not.toMatch(/[\r\n]/);
  expect(readFileSync(join(bin, "lobby"), "utf8").split("\n")).toContain(MARKER);
  expect(off.line).toMatch(/^\[Environment\]::SetEnvironmentVariable\("Path", .*\$HOME\\\.local\\bin/);
  expect(off.line).not.toContain(home);
  const on = launcher({ home, pathVar: `C:\\Windows;${bin.toUpperCase()};`, target: "x", program: "y", platform: "win32", env: env() });
  expect(await on.status()).toMatchObject({ installed: true, onPath: true });
  expect(await on.remove()).toMatchObject({ installed: false });
  expect(readdirSync(bin)).toEqual([]);
});

it("either file being someone else's stops an install, and neither is touched", async () => {
  mkdirSync(bin, { recursive: true });
  for (const name of ["lobby", "lobby.cmd"]) {
    writeFileSync(join(bin, name), "theirs");
    expect(await packaged(tool("app"), process.execPath, "win32").install()).toMatchObject({ installed: false, note: expect.stringContaining("did not write") });
    expect(readdirSync(bin)).toEqual([name]);
    expect(readFileSync(join(bin, name), "utf8")).toBe("theirs");
    rmSync(join(bin, name));
  }
});

it("refresh never installs a command the person did not", async () => {
  await packaged(tool("app")).refresh();
  expect(existsSync(bin)).toBe(false);
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "lobby"), "theirs");
  await packaged(tool("app")).refresh();
  expect(readdirSync(bin)).toEqual(["lobby"]);
  expect(scripts()).toEqual(["theirs"]);
});

it("refresh follows a Lobby that was moved, and one whose script an older version wrote", async () => {
  await packaged(tool("downloads")).install();
  rmSync(join(base, "downloads"), { recursive: true });
  const now = tool("applications");
  await packaged(now).refresh();
  expect(runs(["x"]).map((r) => r.code)).toEqual(windows ? [3, 3] : [3]);
  const want = scripts();

  if (windows) return;
  // What Lobby 0.1.0 wrote from its packaged app, for a tool that was not there.
  writeFileSync(join(bin, "lobby"), `#!/bin/sh\n${MARKER}\nexec node -- '${now.replaceAll("'", "'\\''")}' "$@"\n`, { mode: 0o755 });
  await packaged(now).refresh();
  expect(scripts()).toEqual(want);
});

it("refresh follows a Windows update to its new version's folder", async () => {
  await packaged(tool("Lobby", "app-0.1.14"), process.execPath, "win32").install();
  const now = tool("Lobby", "app-0.1.15");
  await packaged(now, process.execPath, "win32").refresh();
  for (const text of scripts()) expect(text).toContain("app-0.1.15");
});

it("refresh leaves a command that runs another Lobby which is still there, and a run from the repository changes none", async () => {
  await packaged(tool("one")).install();
  const before = scripts();
  await packaged(tool("two")).refresh();
  expect(scripts()).toEqual(before);
  await launcher({ home, pathVar: "", target: tool("one") }).refresh();
  expect(scripts()).toEqual(before);
});

it("the Windows uninstaller takes its own Lobby's command away and no other", async () => {
  await packaged(tool("Lobby", "app-0.1.15"), process.execPath, "win32").install();
  forgetCommand(home, join(base, "Lob"));
  expect(readdirSync(bin)).toHaveLength(2);
  forgetCommand(home, join(base, "Lobby"));
  expect(readdirSync(bin)).toEqual([]);
  writeFileSync(join(bin, "lobby.cmd"), "theirs");
  forgetCommand(home, join(base, "Lobby"));
  expect(readdirSync(bin)).toEqual(["lobby.cmd"]);
});
