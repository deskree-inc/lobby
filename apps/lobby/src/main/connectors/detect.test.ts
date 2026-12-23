import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findPresence, isPresent, PRESENCE } from "./detect";

// Runs on every platform: the platform is passed in, and every folder is the test's own.
let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lobby-detect-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function touch(...parts: string[]): Promise<void> {
  await mkdir(join(root, ...parts.slice(0, -1)), { recursive: true });
  await writeFile(join(root, ...parts), "");
}

describe("isPresent on Windows", () => {
  const win = (env: NodeJS.ProcessEnv, appFolders: string[] = []) => ({ env, platform: "win32" as const, appFolders });

  it("an npm shim (.cmd or .ps1) on the PATH counts, as does an .exe", async () => {
    await touch("npm", "codex.cmd");
    await touch("bin", "opencode.ps1");
    await touch("local", "claude.exe");
    const env = { PATH: [join(root, "npm"), join(root, "bin"), `"${join(root, "local")}"`].join(";") };
    expect(await isPresent(PRESENCE.codex, win(env))).toBe(true);
    expect(await isPresent(PRESENCE.opencode, win(env))).toBe(true);
    expect(await isPresent(PRESENCE["claude-code"], win(env))).toBe(true);
    expect(await isPresent(PRESENCE.cursor, win(env))).toBe(false);
  });

  it("finds npm's and Claude Code's own folders when they are not on the PATH, and reads Path as well as PATH", async () => {
    await touch("Roaming", "npm", "codex.cmd");
    await touch("home", ".local", "bin", "claude.exe");
    const env = { Path: "", APPDATA: join(root, "Roaming"), USERPROFILE: join(root, "home") };
    expect(await isPresent(PRESENCE.codex, win(env))).toBe(true);
    expect(await isPresent(PRESENCE["claude-code"], win(env))).toBe(true);
    expect(await isPresent(PRESENCE.opencode, win(env))).toBe(false);
  });

  it("Cursor's desktop app under %LOCALAPPDATA%\\Programs counts", async () => {
    await touch("LocalAppData", "Programs", "cursor", "Cursor.exe");
    expect(await isPresent(PRESENCE.cursor, win({ PATH: "" }, [join(root, "LocalAppData")]))).toBe(true);
    expect(await isPresent(PRESENCE.cursor, win({ PATH: "" }, []))).toBe(false);
  });

  it("a folder with no program in it counts for nothing", async () => {
    await mkdir(join(root, "codex"));
    expect(await isPresent(PRESENCE.codex, win({ PATH: join(root, "codex") }))).toBe(false);
  });
});

describe.skipIf(process.platform === "win32")("isPresent on macOS and Linux", () => {
  it("Codex counts when it is inside ChatGPT.app, and a ChatGPT.app without it does not (ADR 0086)", async () => {
    const mac = { env: { PATH: "" }, platform: "darwin" as const, appFolders: [join(root, "Applications")] };
    await mkdir(join(root, "Applications", "ChatGPT.app", "Contents"), { recursive: true });
    expect(await isPresent(PRESENCE.codex, mac)).toBe(false);
    await touch("Applications", "ChatGPT.app", "Contents", "Resources", "codex-cli", "bin", "codex");
    expect(await isPresent(PRESENCE.codex, mac)).toBe(true);
  });

  it("an executable on the PATH counts, and an app only on macOS", async () => {
    await touch("bin", "agent");
    const { chmod } = await import("node:fs/promises");
    await chmod(join(root, "bin", "agent"), 0o755);
    expect(await isPresent(PRESENCE.cursor, { env: { PATH: join(root, "bin") }, platform: "linux" })).toBe(true);
    await mkdir(join(root, "Applications", "Codex.app"), { recursive: true });
    const apps = [join(root, "Applications")];
    expect(await isPresent(PRESENCE.codex, { env: { PATH: "" }, platform: "darwin", appFolders: apps })).toBe(true);
    expect(await isPresent(PRESENCE.codex, { env: { PATH: "" }, platform: "linux", appFolders: apps })).toBe(false);
  });

  it("finds ~/.local/bin, where Claude Code's installer puts claude, when the PATH lacks it", async () => {
    await touch("home", ".local", "bin", "claude");
    const { chmod } = await import("node:fs/promises");
    await chmod(join(root, "home", ".local", "bin", "claude"), 0o755);
    expect(await isPresent(PRESENCE["claude-code"], { env: { PATH: "", HOME: join(root, "home") }, platform: "darwin" })).toBe(true);
  });

  it("returns the path it found, so a later look can check that path with a stat; a folder named like the program counts for nothing", async () => {
    await mkdir(join(root, "home", ".local", "bin", "codex"), { recursive: true });
    const env = { PATH: "", HOME: join(root, "home"), SHELL: "/nonexistent" };
    expect(await findPresence(PRESENCE.codex, { env, platform: "linux" })).toBeNull();
    await touch("home", ".bun", "bin", "codex");
    const { chmod } = await import("node:fs/promises");
    await chmod(join(root, "home", ".bun", "bin", "codex"), 0o755);
    expect(await findPresence(PRESENCE.codex, { env, platform: "linux" })).toBe(join(root, "home", ".bun", "bin", "codex"));
  });

  it("finds Antigravity's agy in ~/.gemini/bin, where it installs it, and either of its apps on macOS", async () => {
    const env = { PATH: "", HOME: join(root, "home"), SHELL: "/nonexistent" };
    const apps = [join(root, "Applications")];
    expect(await isPresent(PRESENCE.antigravity, { env, platform: "darwin", appFolders: apps })).toBe(false);
    await mkdir(join(root, "Applications", "Antigravity.app"), { recursive: true });
    expect(await isPresent(PRESENCE.antigravity, { env, platform: "darwin", appFolders: apps })).toBe(true);
    expect(await isPresent(PRESENCE.antigravity, { env, platform: "linux", appFolders: apps })).toBe(false);
    await touch("home", ".gemini", "bin", "agy");
    const { chmod } = await import("node:fs/promises");
    await chmod(join(root, "home", ".gemini", "bin", "agy"), 0o755);
    expect(await findPresence(PRESENCE.antigravity, { env, platform: "linux" })).toBe(join(root, "home", ".gemini", "bin", "agy"));
  });
});
