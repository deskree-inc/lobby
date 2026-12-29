import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCommunity, NEEDS_GIT } from "./catalog";
import { findGh, findGit } from "./find-git";
import { NO_GIT, systemGit } from "./git";

let tmp: string;
beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "lobby-find-git-"));
});
afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

async function gitAt(...parts: string[]): Promise<string> {
  const file = join(tmp, ...parts);
  await mkdir(join(file, ".."), { recursive: true });
  await writeFile(file, "");
  return file;
}

describe("finding git", () => {
  it("is plain git on macOS and Linux, found on the PATH as before", async () => {
    expect(await findGit({}, "darwin")).toBe("git");
    expect(await findGit({}, "linux")).toBe("git");
  });

  it("on Windows takes git.exe from the PATH first", async () => {
    const onPath = await gitAt("bin", "git.exe");
    await gitAt("pf", "Git", "cmd", "git.exe");
    expect(await findGit({ PATH: join(tmp, "bin"), ProgramFiles: join(tmp, "pf") }, "win32")).toBe(onPath);
  });

  it("on Windows finds Git for Windows in Program Files when the PATH does not name it", async () => {
    const installed = await gitAt("pf", "Git", "cmd", "git.exe");
    expect(await findGit({ PATH: join(tmp, "nothing"), ProgramFiles: join(tmp, "pf") }, "win32")).toBe(installed);
  });

  it("on Windows finds a git installed for one person under their Programs folder", async () => {
    const installed = await gitAt("local", "Programs", "Git", "cmd", "git.exe");
    expect(await findGit({ ProgramFiles: join(tmp, "pf"), LOCALAPPDATA: join(tmp, "local") }, "win32")).toBe(installed);
  });

  it("on Windows is null when there is no git", async () => {
    expect(await findGit({ PATH: tmp, ProgramFiles: join(tmp, "pf"), LOCALAPPDATA: join(tmp, "local") }, "win32")).toBeNull();
  });
});

describe("finding GitHub's gh", () => {
  it("on Windows is gh.exe from the PATH, then the one its installer puts in Program Files, or null", async () => {
    const installed = await gitAt("pf", "GitHub CLI", "gh.exe");
    expect(await findGh({ PATH: join(tmp, "bin"), ProgramFiles: join(tmp, "pf") }, "win32")).toBe(installed);
    const onPath = await gitAt("bin", "gh.exe");
    expect(await findGh({ PATH: join(tmp, "bin"), ProgramFiles: join(tmp, "pf") }, "win32")).toBe(onPath);
    expect(await findGh({ PATH: join(tmp, "nothing"), ProgramFiles: join(tmp, "none") }, "win32")).toBeNull();
  });
});

describe("a clone with no git", () => {
  const lookup = async () => ["140.82.112.3"];

  it("says Git is needed when none is found, before anything starts", async () => {
    const git = systemGit({ program: async () => null, timeoutMs: 5000, env: {}, lookup });
    await expect(git.clone("https://github.com/someone/sketch", join(tmp, "clone"))).rejects.toThrow(NO_GIT);
  });

  it("says Git is needed when the program named is not there", async () => {
    const git = systemGit({ program: join(tmp, "no-such-git"), timeoutMs: 5000, env: {}, lookup });
    await expect(git.clone("https://github.com/someone/sketch", join(tmp, "clone"))).rejects.toThrow(NO_GIT);
  });

  it("says Git is needed when the private-repository login is asked for too", async () => {
    const git = systemGit({ program: join(tmp, "no-such-git"), timeoutMs: 5000, env: {}, lookup, github: { use: false } });
    await expect(git.clone("https://github.com/someone/sketch", join(tmp, "clone"))).rejects.toThrow(NO_GIT);
  });

  it("on macOS and Linux, with no git on the PATH, the Community list says Git is needed", async () => {
    const env = { PATH: tmp };
    const git = systemGit({ program: () => findGit(env, "linux"), timeoutMs: 5000, env, lookup });
    expect(await createCommunity({ git, tempDir: tmp }).read()).toEqual({ ok: false, reason: NEEDS_GIT });
  });

  it("the Community list says Git is needed, not to check the connection", async () => {
    const community = createCommunity({ git: systemGit({ program: async () => null, timeoutMs: 5000, env: {}, lookup }), tempDir: tmp });
    expect(await community.read()).toEqual({ ok: false, reason: NEEDS_GIT });
  });
});
