import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, readlink, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { launcher, MARKER } from "./launcher";
import { expectMode } from "../../test/mode";

const LOBBY = fileURLToPath(new URL("../..", import.meta.url));
const BUILDS = join(LOBBY, "test", "fixtures", "microapps", "builds-at-import");
const PROFILE_LINE = 'export PATH="$HOME/.local/bin:$PATH"';
const TARGET = "/nowhere/lobby.mjs";

// The build:cli build, run with Vite's own bin, into a temp folder of this file's own whose name holds a space and a
// quote, so the launcher's quoting is run too.
const require = createRequire(import.meta.url);
const VITE_PKG = require.resolve("vite/package.json");
const VITE = join(dirname(VITE_PKG), (JSON.parse(readFileSync(VITE_PKG, "utf8")) as { bin: { vite: string } }).bin.vite);

interface Run { code: number | null; stdout: string; stderr: string }

function run(command: string, args: string[], options: { cwd?: string; env?: Record<string, string> }): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, options);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

let build: string;
let tool: string;

beforeAll(async () => {
  build = await mkdtemp(join(tmpdir(), "lobby-launcher-build-"));
  const out = join(build, "it's built");
  const result = await run(process.execPath, [VITE, "build", "--config", "vite.cli.config.ts", "--logLevel", "warn", "--outDir", out, "--emptyOutDir"], { cwd: LOBBY });
  expect(result.code, result.stdout + result.stderr).toBe(0);
  tool = join(out, "lobby.mjs");
}, 60_000);

afterAll(async () => {
  await rm(build, { recursive: true, force: true });
});

let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "lobby-launcher-home-"));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

const binOf = (dir: string) => join(dir, ".local", "bin");
const launcherOf = (dir: string) => join(binOf(dir), "lobby");

// Every path under the folder, with its type, mode, size and contents.
async function snapshot(root: string): Promise<Record<string, string>> {
  const seen: Record<string, string> = {};
  const walk = async (dir: string, prefix: string) => {
    for (const name of (await readdir(dir)).sort()) {
      const full = join(dir, name);
      const rel = prefix === "" ? name : `${prefix}/${name}`;
      const info = await lstat(full);
      const mode = (info.mode & 0o7777).toString(8);
      if (info.isDirectory()) {
        seen[rel] = `dir ${mode}`;
        await walk(full, rel);
      } else if (info.isSymbolicLink()) {
        seen[rel] = `link ${await readlink(full)}`;
      } else {
        seen[rel] = `file ${mode} ${info.size} ${(await readFile(full)).toString("base64")}`;
      }
    }
  };
  await walk(root, "");
  return seen;
}

it("install writes the launcher with mode 0755 and it runs check", async () => {
  const status = await launcher({ home, pathVar: "/usr/bin:/bin", target: tool }).install();
  expect(status).toMatchObject({ installed: true, path: launcherOf(home) });
  expectMode((await stat(launcherOf(home))), 0o755);
  expect(await readFile(launcherOf(home), "utf8")).toBe(`#!/bin/sh\n${MARKER}\nexec node -- '${tool.replaceAll("'", "'\\''")}' "$@"\n`);

  const spaced = await mkdtemp(join(tmpdir(), "lobby launcher app "));
  try {
    const app = join(spaced, "my app");
    await cp(BUILDS, app, { recursive: true });
    const result = await run(launcherOf(home), ["check", app], { env: { HOME: home, PATH: `${dirname(process.execPath)}:/usr/bin:/bin` } });
    expect(result.code, result.stdout + result.stderr).toBe(0);
    expect(result.stdout.trimEnd().split("\n").at(-1)).toBe("ok");
  } finally {
    await rm(spaced, { recursive: true, force: true });
  }
});

it("a build with no tool installs nothing and says it is not available", async () => {
  const lobby = launcher({ home, pathVar: "", target: TARGET, available: false });
  expect(await lobby.install()).toMatchObject({ installed: false, available: false });
  expect(await lobby.status()).toMatchObject({ installed: false, available: false });
  await expect(lstat(join(home, ".local", "bin", "lobby"))).rejects.toThrow();
});

it("a target that starts with - is never read as a node option", async () => {
  // Without the script's `--`, node would run this as --eval and write the file.
  const target = '--eval=require("fs").writeFileSync("evaluated", "")';
  const work = await mkdtemp(join(tmpdir(), "lobby-launcher-dash-"));
  try {
    await launcher({ home, pathVar: "", target }).install();
    const result = await run(launcherOf(home), [], { cwd: work, env: { HOME: home, PATH: `${dirname(process.execPath)}:/usr/bin:/bin` } });
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain(`Cannot find module '${target}'`);
    expect(await readdir(work)).toEqual([]);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

it("install makes .local/bin when it is missing", async () => {
  await expect(lstat(join(home, ".local"))).rejects.toThrow();
  const status = await launcher({ home, pathVar: "", target: TARGET }).install();
  expect(status.installed).toBe(true);
  expect((await lstat(launcherOf(home))).isFile()).toBe(true);
});

it("a folder not on the path gives the note and installs anyway", async () => {
  const off = await launcher({ home, pathVar: "/usr/bin:/bin", target: TARGET }).install();
  expect(off).toMatchObject({ installed: true, onPath: false, path: launcherOf(home) });
  expect(off.note).toContain(PROFILE_LINE);
  expect(off.note).not.toContain(home);
  expect((await lstat(launcherOf(home))).isFile()).toBe(true);

  const on = await launcher({ home, pathVar: `/usr/bin::${binOf(home)}/:/bin`, target: TARGET }).install();
  expect(on).toEqual({ installed: true, onPath: true, path: launcherOf(home) });
  expect("note" in on).toBe(false);
});

it("an existing lobby that Lobby did not write is left as it is and install is refused", async () => {
  await mkdir(binOf(home), { recursive: true });
  await writeFile(launcherOf(home), "#!/bin/sh\necho the person's own lobby\n", { mode: 0o700 });
  const before = await snapshot(home);
  const status = await launcher({ home, pathVar: "", target: TARGET }).install();
  expect(status.installed).toBe(false);
  expect(status.note).toBeTruthy();
  expect(await launcher({ home, pathVar: "", target: TARGET }).status()).toEqual(status);
  expect(await snapshot(home)).toEqual(before);

  // A symlink to a file that holds the marker is still not Lobby's: it is never followed or replaced.
  await rm(launcherOf(home));
  const pointed = join(home, "elsewhere-lobby");
  await writeFile(pointed, `#!/bin/sh\n${MARKER}\necho pointed at\n`, { mode: 0o755 });
  await symlink(pointed, launcherOf(home));
  const linked = await snapshot(home);
  const again = await launcher({ home, pathVar: "", target: TARGET }).install();
  expect(again.installed).toBe(false);
  expect(again.note).toBeTruthy();
  expect(await snapshot(home)).toEqual(linked);
});

it("remove deletes only Lobby's launcher", async () => {
  const lobby = launcher({ home, pathVar: "", target: TARGET });
  await lobby.install();
  expect(await lobby.remove()).toEqual({ installed: false, onPath: false, path: launcherOf(home) });
  await expect(lstat(launcherOf(home))).rejects.toThrow();
  expect((await lstat(binOf(home))).isDirectory()).toBe(true);
  expect(await lobby.remove()).toEqual({ installed: false, onPath: false, path: launcherOf(home) });

  await writeFile(launcherOf(home), "#!/bin/sh\necho the person's own lobby\n", { mode: 0o755 });
  const foreign = await snapshot(home);
  const status = await lobby.remove();
  expect(status.installed).toBe(false);
  expect(status.note).toBeTruthy();
  expect(await snapshot(home)).toEqual(foreign);

  await rm(launcherOf(home));
  const pointed = join(home, "elsewhere-lobby");
  await writeFile(pointed, `#!/bin/sh\n${MARKER}\n`, { mode: 0o755 });
  await symlink(pointed, launcherOf(home));
  const linked = await snapshot(home);
  expect((await lobby.remove()).installed).toBe(false);
  expect(await snapshot(home)).toEqual(linked);
});

it("nothing is written outside .local/bin", async () => {
  await mkdir(join(home, "Documents", "notes"), { recursive: true });
  await writeFile(join(home, "Documents", "notes", "today.txt"), "a note");
  await writeFile(join(home, ".profile"), "# the person's profile\n");
  await mkdir(join(home, ".config"));
  await writeFile(join(home, ".config", "settings"), "kept");
  const before = await snapshot(home);

  const lobby = launcher({ home, pathVar: "/usr/bin:/bin", target: TARGET });
  await lobby.install();
  await lobby.status();
  const after = await snapshot(home);
  const changed = Object.keys(after).filter((key) => after[key] !== before[key]).sort();
  expect(changed).toEqual([".local", ".local/bin", ".local/bin/lobby"]);
  expect(Object.keys(before).filter((key) => !(key in after))).toEqual([]);
  expect(await readdir(binOf(home))).toEqual(["lobby"]);

  await lobby.remove();
  const removed = await snapshot(home);
  expect(removed).toEqual({ ...before, ".local": after[".local"], ".local/bin": after[".local/bin"] });
});

it("a linked bin folder is followed and the script lands in the folder it points to", async () => {
  // .local/bin linked to a folder elsewhere, as a dotfiles manager does.
  const real = join(home, "dotfiles", "bin");
  await mkdir(real, { recursive: true });
  await mkdir(join(home, ".local"));
  await symlink(real, binOf(home));
  const lobby = launcher({ home, pathVar: `/usr/bin:${binOf(home)}`, target: TARGET });
  expect(await lobby.install()).toEqual({ installed: true, onPath: true, path: launcherOf(home) });
  expect((await lstat(binOf(home))).isSymbolicLink()).toBe(true);
  expect(await readdir(real)).toEqual(["lobby"]);
  expect((await lstat(join(real, "lobby"))).isFile()).toBe(true);
  expectMode((await stat(join(real, "lobby"))), 0o755);
  expect((await lobby.status()).installed).toBe(true);
  expect((await lobby.remove()).installed).toBe(false);
  expect(await readdir(real)).toEqual([]);
  expect(await readlink(binOf(home))).toBe(real);

  // A linked .local is followed the same way.
  const other = await mkdtemp(join(tmpdir(), "lobby-launcher-home-"));
  try {
    const realLocal = join(other, "dotfiles", "local");
    await mkdir(realLocal, { recursive: true });
    await symlink(realLocal, join(other, ".local"));
    expect((await launcher({ home: other, pathVar: "", target: TARGET }).install()).installed).toBe(true);
    expect(await readdir(join(realLocal, "bin"))).toEqual(["lobby"]);
    expect((await lstat(join(other, ".local"))).isSymbolicLink()).toBe(true);
  } finally {
    await rm(other, { recursive: true, force: true });
  }
});
