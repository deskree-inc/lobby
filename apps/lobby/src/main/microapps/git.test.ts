import { execFile, spawn } from "node:child_process";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { connect, type AddressInfo, type Socket } from "node:net";
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import fc from "fast-check";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createCommands } from "../commands";
import { loadAgentGate } from "./agent-gate";
import { checkFolder } from "./check";
import { checkGitUrl, fetchFromGit, OLD_GIT, systemGit, type GitHubLogin, type GitRunner } from "./git";
import { loadGrants } from "./grants";
import { createImporter } from "./importer";
import { loadInstalled } from "./installed";
import { stateStore } from "./state";

const run = promisify(execFile);
const makeRepos = join(dirname(fileURLToPath(import.meta.url)), "../../../test/fixtures/git/make-repos.sh");
const LIMITS = { maxFiles: 2000, maxBytes: 50 * 1024 * 1024 };
const SUBFOLDER = "microapp";

let tmp: string;
let repos: string;
let home: string;
let appUrl: string;
let head: string;
let work: string;

// The environment without any GIT_ variable, with a temp home: the person's own git settings never shape a run here.
function cleanEnv(homeDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) if (!name.startsWith("GIT_")) env[name] = value;
  return { ...env, HOME: homeDir, XDG_CONFIG_HOME: join(homeDir, ".config") };
}

// Plain git, as a person would run it: the control of the tests that need one. System settings are never read.
function plainGit(args: string[], env: NodeJS.ProcessEnv = {}, homeDir = home) {
  return run("git", args, { env: { ...cleanEnv(homeDir), GIT_CONFIG_NOSYSTEM: "1", ...env } });
}

beforeAll(async () => {
  // By its real path, which the fixture writes into the link.
  tmp = await realpath(await mkdtemp(join(tmpdir(), "lobby-git-")));
  repos = join(tmp, "repos");
  home = join(tmp, "home");
  await mkdir(repos);
  await mkdir(home);
  await run(makeRepos, [repos], { env: { ...cleanEnv(home), GIT_CONFIG_NOSYSTEM: "1" } });
  appUrl = `file://${join(repos, "app.git")}`;
  head = (await plainGit(["--git-dir", join(repos, "app.git"), "rev-parse", "HEAD"])).stdout.trim();
}, 60_000);

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

beforeEach(async () => {
  work = await mkdtemp(join(tmp, "work-"));
  for (const marker of ["hook-ran", "filter-ran"]) await rm(join(repos, "markers", marker), { force: true });
});

// systemGit itself, with `program` set to a wrapper written here at run time that execs the real git with the
// transport rule widened to the local (file) transport too. `extra` lines are added for the hooks-and-filters test.
async function wrapper(extra: string[] = []): Promise<string> {
  const path = join(work, "git-wrapper");
  await writeFile(path, ["#!/bin/sh", "GIT_ALLOW_PROTOCOL=https:file", "export GIT_ALLOW_PROTOCOL", ...extra, 'exec git "$@"', ""].join("\n"));
  await chmod(path, 0o755);
  return path;
}

async function runner(opts: { extra?: string[]; env?: NodeJS.ProcessEnv } = {}) {
  return systemGit({ program: await wrapper(opts.extra), timeoutMs: 60_000, env: opts.env ?? cleanEnv(home) });
}

const exists = (path: string) => lstat(path).then(() => true, () => false);
const markers = async () => ({ hook: await exists(join(repos, "markers", "hook-ran")), filter: await exists(join(repos, "markers", "filter-ran")) });

// Every entry under dir, by path relative to it, with what lstat says it is.
async function walk(dir: string, prefix = ""): Promise<{ path: string; link: boolean; folder: boolean }[]> {
  const out: { path: string; link: boolean; folder: boolean }[] = [];
  for (const name of (await readdir(dir)).sort()) {
    const found = await lstat(join(dir, name));
    out.push({ path: prefix + name, link: found.isSymbolicLink(), folder: found.isDirectory() });
    if (found.isDirectory()) out.push(...(await walk(join(dir, name), `${prefix}${name}/`)));
  }
  return out;
}

// The importer over temp folders, with the real services, as importer.test.ts's world() makes it. With git, it fetches
// through fetchFromGit with the runner git(login) gives, as index.ts wires it.
async function importerIn(dir: string, git?: (login: boolean) => GitRunner) {
  const userData = join(dir, "data");
  const shippedDir = join(dir, "shipped");
  await mkdir(join(userData, "microapps"), { recursive: true });
  await mkdir(shippedDir);
  const installed = await loadInstalled({ shippedDir, importedDir: join(userData, "microapps"), recordsFile: join(userData, "installed.json") });
  const grants = await loadGrants(userData, installed, { firstSightGrant: () => false });
  const state = stateStore(join(userData, "microapp-data"), { maxBytes: 64 * 1024 });
  const gate = await loadAgentGate(userData, { allowed: () => false, windowMs: 60 * 60 * 1000, capRange: [1, 100], now: Date.now,
    knownIds: () => installed.list().map((m) => m.id) });
  const surfaces = { where: () => "no" as const, open: async () => undefined, close: async () => undefined, bringForward: () => undefined };
  const commands = createCommands({ registry: installed, dir: userData, layout: { widgets: [] }, surfaces, removing: () => false });
  const stagingDir = join(userData, "staging");
  if (git === undefined) return { stagingDir, installed, importer: createImporter({ installed, grants, state, gate, commands, stagingDir, importLimits: LIMITS }) };
  await mkdir(stagingDir);
  return { stagingDir, installed, importer: createImporter({ installed, grants, state, gate, commands, stagingDir, importLimits: LIMITS,
    fetchGit: (url, subfolder, { login }) => fetchFromGit(git(login), url, subfolder, stagingDir) }) };
}

// Public addresses for a made-up lookup's answer; no test looks a name up for real.
const PUBLIC_V4 = "93.184.215.14";
const PUBLIC_V6 = "2606:2800:21f:cb07:6820:80da:af6b:8b2c";

// A stand-in git that records each run's arguments and environment and prints nothing, so no commit is read. It exits
// with exitCode, so a non-zero one fails the clone run.
async function recordingGit(exitCode = 0) {
  const record = join(work, "record");
  const standIn = join(work, "recording-git");
  await writeFile(standIn, ["#!/usr/bin/env node",
    `require("node:fs").appendFileSync(${JSON.stringify(record)}, JSON.stringify({ argv: process.argv.slice(2), env: process.env }) + "\\n");`,
    `process.exitCode = ${exitCode};`, ""].join("\n"));
  await chmod(standIn, 0o755);
  const runs = async () => (await readFile(record, "utf8").catch(() => "")).split("\n").filter((line) => line !== "")
    .map((line) => JSON.parse(line) as { argv: string[]; env: Record<string, string> });
  return { standIn, runs };
}

describe("git", () => {
  it("checkGitUrl accepts a plain https address and refuses an ssh address, a file address, an ext address, an address starting with a hyphen, an address with a user name, an address with a user name and a password, port 8443, and a host of 127.0.0.1", () => {
    const plain = checkGitUrl("https://example.com/owner/app.git");
    expect(plain.ok && plain.url.href).toBe("https://example.com/owner/app.git");
    const at443 = checkGitUrl("https://example.com:443/owner/app.git");
    expect(at443.ok && at443.url.href).toBe("https://example.com/owner/app.git");

    // Addresses with a user name are joined from parts here, so none sits in this file as one.
    const withUser = ["https://", "owner", "@", "example.com/app.git"].join("");
    const withPassword = ["https://", "owner", ":", "secret", "@", "example.com/app.git"].join("");
    const refused = ["ssh://example.com/app.git", "file:///tmp/app.git", "ext::made-up-command",
      "-uhttps://example.com/app.git", "--upload-pack=touch /tmp/marker", withUser, withPassword,
      "https://example.com:8443/app.git", "https://127.0.0.1/app.git", "http://example.com/app.git", "git://example.com/app.git",
      "https://example.com", "https://example.com/", " https://example.com/app.git", "https://example.com/a\tpp.git",
      "https://example.com/app.git\n", "https://example.com/a\u0000pp.git", "https://example.com/app.git?x=1",
      "https://example.com/app.git#top", "not an address", ""];
    for (const address of refused) {
      const result = checkGitUrl(address);
      expect(result.ok, address).toBe(false);
      // The reason holds no part of the address.
      if (!result.ok) for (const part of ["example", "owner", "secret", "8443", "127.0.0.1", "tmp", "app"]) expect(result.reason).not.toContain(part);
    }
  });

  it("checkGitUrl never throws", () => {
    const text = fc.oneof(fc.string({ unit: "binary" }), fc.string().map((s) => `https://${s}`), fc.string().map((s) => `https://example.com/${s}`));
    fc.assert(fc.property(text, (value) => {
      const result = checkGitUrl(value);
      expect(typeof result.ok).toBe("boolean");
      if (result.ok) expect(result.url.protocol).toBe("https:");
    }), { numRuns: 10_000 });
    for (const value of [undefined, null, 7, {}, ["https://example.com/a.git"]]) {
      expect(checkGitUrl(value as unknown as string).ok).toBe(false);
    }
  });

  it("the microapp in the subfolder is staged with the clone's commit as its source", async () => {
    const tempDir = join(work, "temp");
    await mkdir(tempDir);
    const fetched = await fetchFromGit(await runner(), appUrl, SUBFOLDER, tempDir);
    expect(fetched.source).toEqual({ kind: "git", url: appUrl, commit: head, subfolder: SUBFOLDER });
    expect((await readdir(fetched.dir)).sort()).toEqual(["escape", "lobby.json", "page.html"]);
    // The rest of the clone, its .git included, is gone: only the microapp's folder is left in tempDir.
    expect(await readdir(tempDir)).toEqual([basename(fetched.dir)]);

    const { importer } = await importerIn(join(work, "lobby"));
    const staged = await importer.stageFolder(fetched.dir, fetched.source);
    expect(staged.refusal).toBeUndefined();
    expect(staged.id).toBe("from-git");
    expect(staged.source).toEqual(fetched.source);
  });

  it("a cloned repository's hooks and filters do not run: no marker file", async () => {
    // A template folder holding the fixture's hook, and settings in the environment defining the fixture's filter,
    // re-added after systemGit has dropped every GIT_ variable: only its hook and filter rules stand before the markers.
    const template = join(repos, "template");
    const filter = join(repos, "filter", "smudge");
    const added = { GIT_TEMPLATE_DIR: template, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "filter.marker.smudge", GIT_CONFIG_VALUE_0: filter };
    const git = await runner({ extra: [...Object.entries(added).map(([k, v]) => `${k}='${v}'`), `export ${Object.keys(added).join(" ")}`] });
    expect(await git.clone(appUrl, join(work, "runner"))).toEqual({ commit: head });
    expect(await exists(join(work, "runner", SUBFOLDER, "page.html"))).toBe(true);
    expect(await markers()).toEqual({ hook: false, filter: false });

    // The control: plain git with the same template folder and settings runs both.
    await plainGit(["clone", "--", appUrl, join(work, "control")], added);
    expect(await markers()).toEqual({ hook: true, filter: true });
  });

  // A git that refuses --attr-source and says it is the version given, as Git for Windows 2.40 does; else the real git.
  const olderGit = (version: string) => [`case " $* " in *" --attr-source="*) echo "unknown option: --attr-source=x" >&2; exit 129;; esac`,
    `if [ "$1" = --version ]; then echo "git version ${version}"; exit 0; fi`];

  it("a git from 2.37 to 2.40, which has no --attr-source, still clones, and the repository's hooks and filters still do not run", async () => {
    const template = join(repos, "template");
    const filter = join(repos, "filter", "smudge");
    const added = { GIT_TEMPLATE_DIR: template, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "filter.marker.smudge", GIT_CONFIG_VALUE_0: filter };
    const git = await runner({ extra: [...olderGit("2.40.1.windows.1"), ...Object.entries(added).map(([k, v]) => `${k}='${v}'`), `export ${Object.keys(added).join(" ")}`] });
    expect(await git.clone(appUrl, join(work, "runner"))).toEqual({ commit: head });
    expect(await exists(join(work, "runner", SUBFOLDER, "page.html"))).toBe(true);
    expect(await markers()).toEqual({ hook: false, filter: false });
  });

  it("a git older than 2.37 is refused in words that say to update Git, for Add from git and for the Community list", async () => {
    const git = await runner({ extra: olderGit("2.36.0") });
    await expect(git.clone(appUrl, join(work, "runner"))).rejects.toThrow(OLD_GIT);
    const tempDir = join(work, "temp");
    await mkdir(tempDir);
    await expect(fetchFromGit(git, appUrl, SUBFOLDER, tempDir)).rejects.toThrow(OLD_GIT);
    expect(await readdir(tempDir)).toEqual([]);
  });

  it("the submodule is not fetched", async () => {
    const dir = join(work, "clone");
    await (await runner()).clone(appUrl, dir);
    expect(await readFile(join(dir, ".gitmodules"), "utf8")).toContain("vendor/lib");
    expect(await readdir(join(dir, "vendor", "lib")).catch(() => [])).toEqual([]);
    expect((await walk(dir)).some((e) => e.path.endsWith("lib.txt"))).toBe(false);
  });

  it("the outward symlink is refused by the check", async () => {
    // The link points here, outside the repository; its bytes must reach neither the clone nor the staged copy.
    const target = join(repos, "outside", "secret.txt");
    const secret = `outside-marker-${Date.now()}`;
    await writeFile(target, secret);
    try {
      const fetched = await fetchFromGit(await runner(), appUrl, SUBFOLDER, work);
      const { importer, stagingDir } = await importerIn(join(work, "lobby"));
      const staged = await importer.stageFolder(fetched.dir, fetched.source);
      expect(staged.refusal).toBeUndefined();
      const [copy] = await readdir(stagingDir);
      const stagedCopy = join(stagingDir, copy!);

      for (const dir of [fetched.dir, stagedCopy]) {
        const entries = await walk(dir);
        expect(entries.filter((e) => e.link)).toEqual([]);
        // The link arrives as a plain file holding only its link text.
        expect(await readFile(join(dir, "escape"), "utf8")).toBe(target);
        for (const e of entries.filter((e) => !e.folder)) expect(await readFile(join(dir, e.path), "utf8")).not.toContain(secret);
      }
      const report = await checkFolder(stagedCopy, LIMITS);
      expect(report.findings.filter((f) => f.code === "link-outside" || f.code === "link-loop")).toEqual([]);
      expect(staged.findings.filter((f) => f.code === "link-outside" || f.code === "link-loop")).toEqual([]);
    } finally {
      await rm(target, { force: true });
    }
  });

  it("a clone that takes longer than its timeout is stopped and leaves no temp folder", async () => {
    const tempDir = join(work, "temp");
    await mkdir(tempDir);
    // A stand-in that becomes a long sleep, after starting a helper that keeps its output open.
    const standIn = join(work, "slow-git");
    await writeFile(standIn, ["#!/bin/sh", `echo $$ > '${join(work, "pid")}'`, "sleep 120 &", `echo $! > '${join(work, "helper")}'`, "exec sleep 120", ""].join("\n"));
    await chmod(standIn, 0o755);
    const started = Date.now();
    try {
      await expect(fetchFromGit(systemGit({ program: standIn, timeoutMs: 5_000, env: cleanEnv(home) }), appUrl, undefined, tempDir))
        .rejects.toThrow("Fetching took too long. Try again.");
      expect(Date.now() - started).toBeLessThan(30_000);
      const pid = Number(await readFile(join(work, "pid"), "utf8"));
      expect(() => process.kill(pid, 0)).toThrow();
      expect(await readdir(tempDir)).toEqual([]);
    } finally {
      const helper = Number(await readFile(join(work, "helper"), "utf8").catch(() => "0"));
      if (helper > 0) {
        try {
          process.kill(helper, "SIGKILL");
        } catch {
          // already gone
        }
      }
    }
  }, 60_000);

  it("the person's own git settings are not read", async () => {
    // A temp home whose personal settings file sets a hook path to the fixture's marker hook, and a second setting
    // with an effect on a clone: clone.defaultRemoteName (git help config) names the clone's remote.
    const personal = join(work, "home");
    await mkdir(join(personal, ".config"), { recursive: true });
    await writeFile(join(personal, ".gitconfig"), `[core]\n\thooksPath = ${join(repos, "template", "hooks")}\n[clone]\n\tdefaultRemoteName = personal\n`);

    const dir = join(work, "runner");
    await (await runner({ env: cleanEnv(personal) })).clone(appUrl, dir);
    expect((await markers()).hook).toBe(false);
    const config = await readFile(join(dir, ".git", "config"), "utf8");
    expect(config).toContain('[remote "origin"]');
    expect(config).not.toContain("personal");

    // The control: plain git with the same home reads both.
    await plainGit(["clone", "--", appUrl, join(work, "control")], {}, personal);
    expect((await markers()).hook).toBe(true);
    expect(await readFile(join(work, "control", ".git", "config"), "utf8")).toContain('[remote "personal"]');
  });

  it("systemGit with its production options, handed a file address or an ssh address directly, fails without fetching anything", async () => {
    // The runner clones the same file address, so it is a working repository.
    await (await runner()).clone(appUrl, join(work, "through-runner"));
    expect(await exists(join(work, "through-runner", SUBFOLDER, "lobby.json"))).toBe(true);

    // A stand-in ssh first on the PATH: if git ever started ssh, its marker would be written and nothing would leave.
    const bin = join(work, "bin");
    await mkdir(bin);
    await writeFile(join(bin, "ssh"), ["#!/bin/sh", `touch '${join(work, "ssh-ran")}'`, "exit 1", ""].join("\n"));
    await chmod(join(bin, "ssh"), 0o755);
    const production = systemGit({ program: "git", timeoutMs: 30_000, env: { ...cleanEnv(home), PATH: `${bin}:${process.env.PATH ?? ""}` } });

    const fileTarget = join(work, "file");
    await expect(production.clone(appUrl, fileTarget)).rejects.toThrow("Lobby couldn't find this repository. Check the address, and that it's public.");
    const left = await walk(fileTarget).catch(() => []);
    expect(left.filter((e) => ["lobby.json", "page.html", "README.md", ".gitattributes"].some((n) => e.path.endsWith(n)))).toEqual([]);

    const sshTarget = join(work, "ssh");
    await expect(production.clone("ssh://example.invalid/app.git", sshTarget)).rejects.toThrow("Lobby couldn't find this repository. Check the address, and that it's public.");
    expect(await exists(join(work, "ssh-ran"))).toBe(false);
    expect((await walk(sshTarget).catch(() => [])).filter((e) => !e.folder)).toEqual([]);
  });

  it("a clone holds one commit and no tags", async () => {
    // The fixture has two commits, each tagged, one tag on the commit cloned.
    expect((await plainGit(["--git-dir", join(repos, "app.git"), "rev-list", "--count", "HEAD"])).stdout.trim()).toBe("2");
    expect((await plainGit(["--git-dir", join(repos, "app.git"), "tag", "--points-at", "HEAD"])).stdout.trim()).toBe("second");

    const dir = join(work, "clone");
    await (await runner()).clone(appUrl, dir);
    const gitDir = join(dir, ".git");
    expect((await plainGit(["--git-dir", gitDir, "rev-list", "--count", "HEAD"])).stdout.trim()).toBe("1");
    expect((await plainGit(["--git-dir", gitDir, "for-each-ref", "refs/tags"])).stdout).toBe("");
  });

  it("systemGit puts -- right before the address and hands git none of the GIT_ variables of the env it is given", async () => {
    const { standIn, runs } = await recordingGit();
    const address = "https://example.com/someone/app.git";
    const given = { ...cleanEnv(home), GIT_TEMPLATE_DIR: "/made-up", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.hooksPath",
      GIT_CONFIG_VALUE_0: "/made-up", GIT_SSH_COMMAND: "made-up", GIT_ALLOW_PROTOCOL: "file", GIT_CONFIG_GLOBAL: "/made-up", GIT_ASKPASS: "made-up" };
    // The stand-in prints no commit, so the clone is refused after both runs.
    await expect(systemGit({ program: standIn, timeoutMs: 30_000, env: given, lookup: async () => [PUBLIC_V4] }).clone(address, join(work, "target")))
      .rejects.toThrow("Lobby couldn't read this repository.");

    const clone = (await runs())[0]!.argv;
    expect(clone.slice(clone.indexOf("clone"))).toEqual(["clone", "--depth", "1", "--no-tags", "--", address, join(work, "target")]);
    for (const { env } of await runs()) {
      expect(Object.fromEntries(Object.entries(env).filter(([name]) => name.startsWith("GIT_")))).toEqual({
        GIT_ALLOW_PROTOCOL: "https", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0",
      });
    }
    // An argument holding a NUL is refused before git starts, in fixed words that do not hold it.
    const before = (await runs()).length;
    await expect(systemGit({ program: standIn, timeoutMs: 30_000, env: given }).clone(`file://${work}/a\u0000b`, join(work, "nul")))
      .rejects.toThrow(/^Lobby couldn't find this repository\. Check the address, and that it's public\.$/);
    expect((await runs()).length).toBe(before);
  });

  it("systemGit refuses a host that resolves to a loopback, private, link-local or ULA address, or to a mix with a public one, and never starts git", async () => {
    const { standIn, runs } = await recordingGit();
    const answers = [["127.0.0.1"], ["10.0.0.1"], ["169.254.169.254"], ["::1"], ["fd00::1"], [PUBLIC_V4, "10.0.0.1"], [PUBLIC_V6, "fd00::1"], []];
    for (const answer of answers) {
      const git = systemGit({ program: standIn, timeoutMs: 30_000, env: cleanEnv(home), lookup: async () => answer });
      await expect(git.clone("https://example.com/someone/app.git", join(work, "target")), answer.join(" "))
        .rejects.toThrow("Use a public address, not localhost or an IP address.");
    }
    const failing = systemGit({ program: standIn, timeoutMs: 30_000, env: cleanEnv(home), lookup: async () => { throw new Error("made-up failure"); } });
    await expect(failing.clone("https://example.com/someone/app.git", join(work, "target")))
      .rejects.toThrow("Lobby couldn't reach this address. Check it, and your connection.");
    expect(await runs()).toEqual([]);
  });

  it("systemGit pins the clone to the address it checked and turns redirects off", async () => {
    const { standIn, runs } = await recordingGit();
    const looked: string[] = [];
    for (const [answer, pin] of [[[PUBLIC_V4, "93.184.215.15"], `example.com:443:${PUBLIC_V4}`], [[PUBLIC_V6], `example.com:443:[${PUBLIC_V6}]`]] as const) {
      const git = systemGit({ program: standIn, timeoutMs: 30_000, env: cleanEnv(home), lookup: async (host) => { looked.push(host); return [...answer]; } });
      await expect(git.clone("https://example.com/someone/app.git", join(work, "target"))).rejects.toThrow("Lobby couldn't read this repository.");
      const clone = (await runs()).at(-2)!.argv;
      const settings = clone.slice(0, clone.indexOf("clone"));
      expect(settings).toEqual(expect.arrayContaining(["-c", "http.followRedirects=false"]));
      expect(settings.filter((arg) => arg.startsWith("http.curloptResolve="))).toEqual([`http.curloptResolve=${pin}`]);
      expect(settings[settings.indexOf(`http.curloptResolve=${pin}`) - 1]).toBe("-c");
    }
    expect(looked).toEqual(["example.com", "example.com"]);
  });

  it("systemGit hands git the address rebuilt from its checked host and path, never the text it was given", async () => {
    const { standIn, runs } = await recordingGit();
    const git = systemGit({ program: standIn, timeoutMs: 30_000, env: cleanEnv(home), lookup: async () => [PUBLIC_V4] });
    for (const [given, rebuilt] of [["https://example.com/someone/app.git", "https://example.com/someone/app.git"],
      ["https://example.com:443/someone/app.git", "https://example.com/someone/app.git"],
      ["https://example.com/someone/../app.git", "https://example.com/app.git"],
      ["https://example.com/some one/app.git", "https://example.com/some%20one/app.git"]] as const) {
      await expect(git.clone(given, join(work, "target"))).rejects.toThrow("Lobby couldn't read this repository.");
      const clone = (await runs()).at(-2)!.argv;
      expect(clone.slice(clone.indexOf("--") + 1), given).toEqual([rebuilt, join(work, "target")]);
      expect(clone).toContain(`http.curloptResolve=example.com:443:${PUBLIC_V4}`);
    }
  });

  it("systemGit refuses an address whose host could read otherwise in git, or with user info, a port, a query or a fragment, and never starts git", async () => {
    const { standIn, runs } = await recordingGit();
    const looked: string[] = [];
    const git = systemGit({ program: standIn, timeoutMs: 30_000, env: cleanEnv(home), lookup: async (host) => { looked.push(host); return [PUBLIC_V4]; } });
    // Addresses with user info are joined from parts here, so none sits in this file as one.
    const shapes = ["https://exa%6Dple.com/app.git", "https://example.com%2Fother/app.git", "https://ex\u00e4mple.com/app.git",
      "https://EXAMPLE.com/app.git", "https://Example.com/app.git", "HTTPS://example.com/app.git", "https:example.com/app.git",
      "https:\\\\example.com/app.git", "https:/example.com/app.git", " https://example.com/app.git",
      ["https://", "someone", "@", "example.com/app.git"].join(""), ["https://", "someone", ":", "secret", "@", "example.com/app.git"].join(""),
      ["https://", "@", "example.com/app.git"].join(""),
      "https://example.com:8443/app.git", "https://example.com:0443/app.git", "https://example.com:/app.git",
      "https://example.com/app.git?x=1", "https://example.com/app.git?", "https://example.com/app.git#top", "https://example.com/app.git#",
      "https://exa mple.com/app.git"];
    for (const shape of shapes) {
      await expect(git.clone(shape, join(work, "target")), shape).rejects.toThrow("Use a repository's https:// address, like https://github.com/someone/sketch.");
    }
    expect(looked).toEqual([]);
    expect(await runs()).toEqual([]);
  });

  it("a .netrc in the caller's home folder is not read: no Authorization header reaches a server that asks for one", async () => {
    // A loopback server that answers 401 Basic to everything, and records each Authorization header it is sent.
    const sent: (string | undefined)[] = [];
    const server = createServer((req, res) => {
      sent.push(req.headers.authorization);
      res.writeHead(401, { "WWW-Authenticate": 'Basic realm="fixture"' }).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/someone/app.git`;
      // A temp home whose .netrc gives a login to every host; no proxy, so the requests reach the server itself.
      const personal = join(work, "home");
      await mkdir(personal);
      await writeFile(join(personal, ".netrc"), "default login someone password made-up-secret\n", { mode: 0o600 });
      const env = { ...cleanEnv(personal), NETRC: join(personal, ".netrc"), NO_PROXY: "*", no_proxy: "*" };

      // The test runner, with http added to the transport rule.
      const git = systemGit({ program: await wrapper(["GIT_ALLOW_PROTOCOL=https:file:http"]), timeoutMs: 30_000, env });
      await expect(git.clone(url, join(work, "runner"))).rejects.toThrow("Lobby couldn't find this repository. Check the address, and that it's public.");
      expect(sent.length).toBeGreaterThan(0);
      expect(sent.filter((header) => header !== undefined)).toEqual([]);

      // The control: plain git with the same home sends the .netrc login.
      sent.length = 0;
      await expect(plainGit(["clone", "--", url, join(work, "control")], { GIT_TERMINAL_PROMPT: "0", NO_PROXY: "*", no_proxy: "*" }, personal))
        .rejects.toThrow();
      expect(sent).toContain(`Basic ${Buffer.from("someone:made-up-secret").toString("base64")}`);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("systemGit gives git a new empty home folder of its own, removed afterwards, and no askpass program", async () => {
    const record = join(work, "record");
    const standIn = join(work, "home-git");
    // Records the home git is given, what it holds and its mode, and the environment.
    await writeFile(standIn, ["#!/usr/bin/env node", 'const fs = require("node:fs");',
      "const home = process.env.HOME;",
      `fs.appendFileSync(${JSON.stringify(record)}, JSON.stringify({ env: process.env, entries: fs.readdirSync(home), mode: fs.statSync(home).mode & 0o777 }) + "\\n");`,
      ""].join("\n"));
    await chmod(standIn, 0o755);
    const target = join(work, "clones", "target");
    await mkdir(dirname(target));
    const given = { ...cleanEnv(home), SSH_ASKPASS: "/made-up/askpass", SSH_ASKPASS_REQUIRE: "force", NETRC: "/made-up/netrc" };
    await expect(systemGit({ program: standIn, timeoutMs: 30_000, env: given }).clone(appUrl, target))
      .rejects.toThrow("Lobby couldn't read this repository.");

    const runs = (await readFile(record, "utf8")).trim().split("\n")
      .map((line) => JSON.parse(line) as { env: Record<string, string>; entries: string[]; mode: number });
    expect(runs).toHaveLength(2);
    for (const { env, entries, mode } of runs) {
      expect(env.HOME).not.toBe(home);
      expect(dirname(env.HOME!)).toBe(dirname(target));
      expect(env.XDG_CONFIG_HOME).toBe(env.HOME);
      expect(entries).toEqual([]);
      expect(mode).toBe(0o700);
      for (const name of ["SSH_ASKPASS", "SSH_ASKPASS_REQUIRE", "NETRC"]) expect(env[name], name).toBeUndefined();
    }
    // The home is gone once the clone has settled.
    expect(await exists(runs[0]!.env.HOME!)).toBe(false);
    expect(await readdir(dirname(target))).toEqual([]);
  });

  it("fetchFromGit refuses a subfolder with a .. segment, an absolute path or no lobby.json, and leaves nothing in tempDir", async () => {
    const git = await runner();
    const tempDir = join(work, "temp");
    await mkdir(tempDir);
    for (const subfolder of ["..", "microapp/../..", "/microapp", "microapp\\..", "", "microapp/", "./microapp"]) {
      await expect(fetchFromGit(git, appUrl, subfolder, tempDir), subfolder).rejects.toThrow(
        "Use folder names inside the repository, like apps/sketch.");
    }
    // The root and vendor/lib hold no lobby.json; not-there and the link's plain file are not folders.
    for (const subfolder of [undefined, "vendor/lib", "not-there", "microapp/escape"]) {
      await expect(fetchFromGit(git, appUrl, subfolder, tempDir), String(subfolder)).rejects.toThrow(subfolder === undefined
        ? "This repository has no lobby.json at the top. If the app is in a folder, add it as the subfolder."
        : "There's no lobby.json in that subfolder.");
    }
    expect(await readdir(tempDir)).toEqual([]);
  });
});

// ---- The person's GitHub login (issue #320). Real git reaches a local https stand-in for github.com only through a
// local CONNECT proxy, trusting a certificate made here at run time; gh is a stand-in written here. No test runs the real
// gh, reaches the real github.com or reads the real home folder.

const PRIVATE = "https://github.com/owner/app.git";
const TOKEN = `Basic ${Buffer.from("x-access-token:made-up-token").toString("base64")}`;
const NOT_CLONED = "Lobby couldn't find this repository. Check the address, and that it's public.";
const LOGIN_OFF = "Lobby couldn't find this repository. Check the address. If it's private, turn on Use my GitHub login in Settings → Microapps.";
const NO_GH = "Lobby couldn't find this repository. Check the address. If it's private, install GitHub's gh command and sign in with gh auth login.";
const GH_TRIED = "Lobby couldn't find this repository. Check the address. If it's private, sign in with gh auth login as someone who can read it.";
const lookupPublic = async () => [PUBLIC_V4];
const refusalOf = (clone: Promise<unknown>) => clone.then(() => "cloned", (e: Error) => e.message);

describe("the person's GitHub login", () => {
  // The stand-in's repositories (owner/app.git), its certificate, and how it answers a request that holds the token.
  let served: string;
  let cert: string;
  let mode: "serve" | "redirect";
  // Every request the stand-in got, with its answer, and every target the proxy was asked to CONNECT to.
  const sent: { host: string | undefined; path: string; auth: string | undefined; status: number }[] = [];
  const connects: string[] = [];
  const sockets = new Set<Socket>();
  let standIn: ReturnType<typeof createHttpsServer>;
  let proxy: Server;
  let proxyPort: number;

  // The request handed to git http-backend as CGI: smart HTTP, which --depth needs.
  function backend(req: IncomingMessage, res: ServerResponse, record: (status: number) => void): void {
    const url = new URL(req.url ?? "/", "https://github.com");
    const header = (name: string) => String(req.headers[name] ?? "");
    const cgi = spawn("git", ["http-backend"], { env: { ...cleanEnv(home), GIT_CONFIG_NOSYSTEM: "1", GIT_PROJECT_ROOT: served, GIT_HTTP_EXPORT_ALL: "1",
      PATH_INFO: url.pathname, QUERY_STRING: url.search.slice(1), REQUEST_METHOD: req.method ?? "GET", CONTENT_TYPE: header("content-type"),
      GIT_PROTOCOL: header("git-protocol"), HTTP_CONTENT_ENCODING: header("content-encoding") } });
    req.pipe(cgi.stdin);
    let head = Buffer.alloc(0);
    let body = false;
    cgi.stdout.on("data", (chunk: Buffer) => {
      if (body) {
        res.write(chunk);
        return;
      }
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf("\r\n\r\n");
      if (end < 0) return;
      body = true;
      let status = 200;
      const headers: Record<string, string> = {};
      for (const line of head.subarray(0, end).toString().split("\r\n")) {
        const colon = line.indexOf(":");
        const [name, value] = [line.slice(0, colon), line.slice(colon + 1).trim()];
        if (name.toLowerCase() === "status") status = parseInt(value, 10);
        else headers[name] = value;
      }
      record(status);
      res.writeHead(status, headers);
      res.write(head.subarray(end + 4));
    });
    cgi.stdout.on("end", () => res.end());
  }

  beforeAll(async () => {
    const dir = join(tmp, "github");
    served = join(dir, "served");
    await mkdir(join(served, "owner"), { recursive: true });
    await plainGit(["clone", "--quiet", "--bare", "--", join(repos, "app.git"), join(served, "owner", "app.git")]);
    // A missing openssl fails these tests: they are never skipped. The certificate names every host a test reaches.
    cert = join(dir, "cert.pem");
    const key = join(dir, "key.pem");
    await run("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "1", "-subj", "/CN=github.com",
      "-addext", "subjectAltName=DNS:github.com,DNS:www.github.com,DNS:other.example,DNS:second.example"]);

    // 401 to any request without the made-up token; with it, the repository, or a redirect to another host.
    standIn = createHttpsServer({ key: await readFile(key), cert: await readFile(cert) }, (req, res) => {
      const auth = req.headers.authorization;
      const record = (status: number) => sent.push({ host: req.headers.host, path: req.url ?? "", auth, status });
      if (auth !== TOKEN) {
        record(401);
        res.writeHead(401, { "WWW-Authenticate": 'Basic realm="stand-in"' }).end();
      } else if (mode === "redirect") {
        record(302);
        res.writeHead(302, { Location: "https://second.example/owner/app.git/info/refs?service=git-upload-pack" }).end();
      } else {
        backend(req, res, record);
      }
    });
    standIn.on("connection", (s: Socket) => sockets.add(s));
    await new Promise<void>((resolve) => standIn.listen(0, "127.0.0.1", resolve));

    // Every CONNECT, whatever its target, is recorded and joined to the stand-in.
    proxy = createServer();
    proxy.on("connect", (req, client: Socket, first: Buffer) => {
      connects.push(req.url ?? "");
      sockets.add(client);
      client.on("error", () => undefined);
      const up = connect((standIn.address() as AddressInfo).port, "127.0.0.1", () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        up.write(first);
        up.pipe(client);
        client.pipe(up);
      });
      sockets.add(up);
      up.on("error", () => undefined);
    });
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    proxyPort = (proxy.address() as AddressInfo).port;
  }, 60_000);

  afterAll(async () => {
    // A tunnel or a kept-alive connection would hold either server open.
    for (const s of sockets) s.destroy();
    await new Promise((resolve) => standIn.close(resolve));
    await new Promise((resolve) => proxy.close(resolve));
  });

  beforeEach(() => {
    sent.length = 0;
    connects.length = 0;
    mode = "serve";
  });

  // Real git with the stand-in's certificate, which systemGit dropped with every GIT_ variable, re-exported, and
  // nothing else widened. It records the home git is given.
  async function throughProxy(): Promise<string> {
    const path = join(work, "proxied-git");
    await writeFile(path, ["#!/bin/sh", `GIT_SSL_CAINFO='${cert}'`, "export GIT_SSL_CAINFO", `echo "$HOME" >> '${join(work, "git-homes")}'`,
      'exec git "$@"', ""].join("\n"));
    await chmod(path, 0o755);
    return path;
  }

  // The environment with the proxy as its only way out: no variable lets a host past it.
  function proxied(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
    const env = cleanEnv(home);
    for (const name of ["NO_PROXY", "no_proxy", "ALL_PROXY", "all_proxy", "HTTPS_PROXY", "HTTP_PROXY", "http_proxy"]) delete env[name];
    return { ...env, https_proxy: `http://127.0.0.1:${proxyPort}`, ...extra };
  }

  // A stand-in gh that records its arguments, HOME, XDG_CONFIG_HOME and the names of its GH_ and GITHUB_ variables,
  // and, when it answers, gives git the made-up token for get; store and erase it ignores.
  async function standInGh(answers = true) {
    const record = join(work, answers ? "gh-record" : "silent-gh-record");
    const path = join(work, answers ? "gh" : "silent-gh");
    await writeFile(path, ["#!/usr/bin/env node", 'const fs = require("node:fs");',
      `fs.appendFileSync(${JSON.stringify(record)}, JSON.stringify({ argv: process.argv.slice(2), home: process.env.HOME ?? null, xdg: process.env.XDG_CONFIG_HOME ?? null, names: Object.keys(process.env).filter((n) => n.startsWith("GH_") || n.startsWith("GITHUB_")) }) + "\\n");`,
      "fs.readFileSync(0);",
      ...(answers ? ['if (process.argv[4] === "get") process.stdout.write("protocol=https\\nhost=github.com\\nusername=x-access-token\\npassword=made-up-token\\n");'] : []),
      ""].join("\n"));
    await chmod(path, 0o755);
    const runs = async () => (await readFile(record, "utf8").catch(() => "")).split("\n").filter((line) => line !== "")
      .map((line) => JSON.parse(line) as { argv: string[]; home: string | null; xdg: string | null; names: string[] });
    return { path, runs };
  }

  // The login on, with gh() giving path and counting its calls.
  function on(path: string | null, at = home) {
    const login = { use: true as const, home: at, calls: 0, gh: async () => {
      login.calls++;
      return path;
    } };
    return login;
  }

  const servedHead = async () => (await plainGit(["--git-dir", join(served, "owner", "app.git"), "rev-parse", "HEAD"])).stdout.trim();
  const helpers = (argv: string[]) => argv.filter((arg) => arg.includes("helper"));

  it("with Use my GitHub login on, a private github.com repository is fetched through gh, staged, and updated to its newer commit", async () => {
    const gh = await standInGh();
    const login = on(gh.path);
    // Lobby's environment holds a token and a config folder for gh; neither may reach it.
    const env = proxied({ GH_TOKEN: "made-up-gh-token", GITHUB_TOKEN: "made-up-github-token", GH_CONFIG_DIR: join(work, "made-up-gh-config") });
    const program = await throughProxy();
    const git = (github?: GitHubLogin) => systemGit({ program, timeoutMs: 60_000, env, lookup: lookupPublic, ...(github === undefined ? {} : { github }) });

    const tempDir = join(work, "temp");
    await mkdir(tempDir);
    const first = await servedHead();
    const fetched = await fetchFromGit(git(login), PRIVATE, SUBFOLDER, tempDir);
    expect(fetched.source).toEqual({ kind: "git", url: PRIVATE, commit: first, subfolder: SUBFOLDER });
    expect((await readdir(fetched.dir)).sort()).toEqual(["escape", "lobby.json", "page.html"]);

    const { importer } = await importerIn(join(work, "lobby"), (use) => git(use ? login : undefined));
    const staged = await importer.stageGit(PRIVATE, SUBFOLDER, { login: true });
    expect(staged.refusal).toBeUndefined();
    expect(staged.source).toEqual(fetched.source);
    expect(await importer.approve(staged.token, [])).toEqual({ ok: true, id: "from-git" });

    // A newer commit on the stand-in, pushed through the file system, then the person's Update.
    const pushed = join(work, "push");
    await plainGit(["clone", "--quiet", "--", join(served, "owner", "app.git"), pushed]);
    await writeFile(join(pushed, SUBFOLDER, "page.html"), "<!doctype html><title>Newer</title>\n");
    await plainGit(["-C", pushed, "-c", "user.name=Fixture", "-c", "user.email=fixture", "-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-am", "newer"]);
    await plainGit(["-C", pushed, "push", "--quiet", "origin", "HEAD"]);
    const newer = await servedHead();
    expect(newer).not.toBe(first);
    const update = await importer.stageUpdate("from-git", { login: true });
    expect(update.refusal).toBeUndefined();
    expect(update.source).toEqual({ kind: "git", url: PRIVATE, commit: newer, subfolder: SUBFOLDER });
    expect(login.calls).toBe(3);

    // gh gave git the token, with the person's home and XDG_CONFIG_HOME and none of the GH_ or GITHUB_ variables.
    const ran = await gh.runs();
    expect(ran.filter((r) => r.argv.join(" ") === "auth git-credential get").length).toBeGreaterThanOrEqual(3);
    for (const r of ran) {
      expect(r.argv.slice(0, 2)).toEqual(["auth", "git-credential"]);
      expect(r).toMatchObject({ home, xdg: env.XDG_CONFIG_HOME, names: [] });
    }
    // Every connection went through the proxy to github.com, and the stand-in served the repository with the token.
    expect(connects.length).toBeGreaterThan(0);
    expect(connects.filter((target) => target !== "github.com:443")).toEqual([]);
    expect(sent.filter((r) => r.host !== "github.com")).toEqual([]);
    expect(sent.some((r) => r.auth === TOKEN && r.status === 200)).toBe(true);
    // Git's own home was a temp folder of its own for each run, removed afterwards.
    const homes = (await readFile(join(work, "git-homes"), "utf8")).trim().split("\n");
    expect(homes).toHaveLength(6);
    for (const h of homes) {
      expect(h).not.toBe(home);
      expect(basename(h)).toMatch(/^home-/);
      expect(await exists(h)).toBe(false);
    }
  }, 120_000);

  it("with Use my GitHub login on, a private github.com address from an invitation, joined or updated, never asks gh and is refused as one without the login", async () => {
    const gh = await standInGh();
    const login = on(gh.path);
    const program = await throughProxy();
    const git = (github?: GitHubLogin) => systemGit({ program, timeoutMs: 30_000, env: proxied(), lookup: lookupPublic, ...(github === undefined ? {} : { github }) });
    const { installed, importer } = await importerIn(join(work, "lobby"), (use) => git(use ? login : undefined));

    // A join's fetch, as prepareJoin asks for it, and an Update of a microapp recorded as invited, each asking for the login.
    const app = join(work, "invited");
    await mkdir(app);
    await writeFile(join(app, "lobby.json"), JSON.stringify({ id: "from-git", name: "From git", version: "1.0.0", description: "A made-up microapp.",
      page: "page.html", permissions: [] }));
    await writeFile(join(app, "page.html"), "<!doctype html><title>Invited</title>\n");
    await installed.install(app, { kind: "git", url: PRIVATE, commit: "a".repeat(40), subfolder: SUBFOLDER, invited: true });
    const tries: [string, () => Promise<{ refusal?: string }>][] = [
      ["join", () => importer.stageGit(PRIVATE, SUBFOLDER, { invited: true, login: true })],
      ["update", () => importer.stageUpdate("from-git", { login: true })],
    ];
    for (const [name, attempt] of tries) {
      sent.length = 0;
      connects.length = 0;
      expect((await attempt()).refusal, name).toBe(NOT_CLONED);
      // The stand-in that requires the token was reached through the proxy and answered 401 to every request, none with a login.
      expect(connects.length, name).toBeGreaterThan(0);
      expect(connects.filter((target) => target !== "github.com:443"), name).toEqual([]);
      expect(sent.length, name).toBeGreaterThan(0);
      expect(sent.filter((r) => r.status !== 401 || r.auth !== undefined), name).toEqual([]);
    }
    expect(login.calls).toBe(0);
    expect(await gh.runs()).toEqual([]);
  }, 120_000);

  it("the GitHub login is never configured without the login, with it off, for another host, for www.github.com or for a github.com path of another shape", async () => {
    const gh = await standInGh();
    const program = await throughProxy();
    const logins = [on(gh.path), on(gh.path), on(gh.path)];
    const cases: [string, string, GitHubLogin | undefined, string][] = [
      ["without", PRIVATE, undefined, NOT_CLONED],
      ["off", PRIVATE, { use: false }, LOGIN_OFF],
      ["other", "https://other.example/owner/app.git", logins[0], NOT_CLONED],
      ["www", "https://www.github.com/owner/app.git", logins[1], NOT_CLONED],
      ["extra", "https://github.com/owner/app.git/extra", logins[2], NOT_CLONED],
    ];
    for (const [name, url, github, refusal] of cases) {
      sent.length = 0;
      connects.length = 0;
      const git = systemGit({ program, timeoutMs: 30_000, env: proxied(), lookup: lookupPublic, ...(github === undefined ? {} : { github }) });
      expect(await refusalOf(git.clone(url, join(work, name))), name).toBe(refusal);
      // The request really arrived, through the proxy, and the stand-in answered 401 to a request with no login.
      const host = new URL(url).hostname;
      expect(connects.length, name).toBeGreaterThan(0);
      expect(connects.filter((target) => target !== `${host}:443`), name).toEqual([]);
      expect(sent.length, name).toBeGreaterThan(0);
      expect(sent.filter((r) => r.host !== host || r.status !== 401 || r.auth !== undefined), name).toEqual([]);
    }
    expect(logins.map((l) => l.calls)).toEqual([0, 0, 0]);
    expect(await gh.runs()).toEqual([]);

    // With the recording stand-in: no helper argument in any case.
    const { standIn: recorder, runs } = await recordingGit();
    const recorded = (url: string, github?: GitHubLogin) => systemGit({ program: recorder, timeoutMs: 30_000, env: proxied(), lookup: lookupPublic,
      ...(github === undefined ? {} : { github }) }).clone(url, join(work, "target"));
    for (const [name, url, github] of cases) expect(await refusalOf(recorded(url, github)), name).toBe("Lobby couldn't read this repository.");
    expect((await runs()).flatMap((r) => helpers(r.argv))).toEqual([]);
    expect(logins.map((l) => l.calls)).toEqual([0, 0, 0]);

    // For another host, the arguments and the environment with the login on are those without it, but for git's own home.
    const before = (await runs()).length;
    await refusalOf(recorded("https://other.example/owner/app.git"));
    await refusalOf(recorded("https://other.example/owner/app.git", on(gh.path)));
    const [withoutClone, withoutRev, withClone, withRev] = (await runs()).slice(before);
    const apartFromHome = (r: { argv: string[]; env: Record<string, string> }) => ({ argv: r.argv, env: { ...r.env, HOME: "", XDG_CONFIG_HOME: "" } });
    expect(apartFromHome(withClone!)).toEqual(apartFromHome(withoutClone!));
    expect(apartFromHome(withRev!)).toEqual(apartFromHome(withoutRev!));
  }, 120_000);

  it("with the GitHub login, a redirect to another host is refused and no other host gets the token", async () => {
    mode = "redirect";
    const gh = await standInGh();
    const git = systemGit({ program: await throughProxy(), timeoutMs: 30_000, env: proxied(), lookup: lookupPublic, github: on(gh.path) });
    expect(await refusalOf(git.clone(PRIVATE, join(work, "target")))).toBe(GH_TRIED);
    // The request that held the token was answered with the redirect, and git went no further.
    expect(sent.some((r) => r.auth === TOKEN && r.status === 302)).toBe(true);
    expect(connects.length).toBeGreaterThan(0);
    expect(connects.filter((target) => target !== "github.com:443")).toEqual([]);
    expect(sent.filter((r) => r.host !== "github.com")).toEqual([]);
    expect(sent.filter((r) => r.host !== "github.com" && r.auth === TOKEN)).toEqual([]);
  }, 60_000);

  it("the GitHub login's helper is one exact setting after -c, on the clone run only, which alone drops the GH_ and GITHUB_ variables", async () => {
    const { standIn: recorder, runs } = await recordingGit();
    const given: NodeJS.ProcessEnv = { ...cleanEnv(home), GH_TOKEN: "made-up-gh-token", GITHUB_TOKEN: "made-up-github-token", GH_CONFIG_DIR: "/made-up/gh" };
    const unset = { ...given };
    delete unset.XDG_CONFIG_HOME;
    for (const [env, xdg] of [[given, given.XDG_CONFIG_HOME!], [unset, ""], [{ ...given, XDG_CONFIG_HOME: "" }, ""]] as const) {
      const before = (await runs()).length;
      const login = on("/made-up/bin/gh");
      const git = systemGit({ program: recorder, timeoutMs: 30_000, env, lookup: lookupPublic, github: login });
      expect(await refusalOf(git.clone(PRIVATE, join(work, "target")))).toBe("Lobby couldn't read this repository.");
      expect(login.calls).toBe(1);
      const [clone, revParse] = (await runs()).slice(before);
      expect(helpers(clone!.argv)).toEqual([`credential.https://github.com.helper=!HOME='${home}' XDG_CONFIG_HOME='${xdg}' '/made-up/bin/gh' auth git-credential`]);
      expect(clone!.argv.filter((arg) => arg.startsWith("credential.https://github.com.helper="))).toHaveLength(1);
      const at = clone!.argv.indexOf(helpers(clone!.argv)[0]!);
      expect(clone!.argv[at - 1]).toBe("-c");
      expect(at).toBeLessThan(clone!.argv.indexOf("clone"));
      expect(helpers(revParse!.argv)).toEqual([]);
      // Only the clone run loses them; git's own home is still its temp folder.
      expect(Object.keys(clone!.env).filter((name) => name.startsWith("GH_") || name.startsWith("GITHUB_"))).toEqual([]);
      expect(revParse!.env).toMatchObject({ GH_TOKEN: "made-up-gh-token", GITHUB_TOKEN: "made-up-github-token", GH_CONFIG_DIR: "/made-up/gh" });
      for (const r of [clone!, revParse!]) {
        expect(r.env.HOME).not.toBe(home);
        expect(r.env.XDG_CONFIG_HOME).toBe(r.env.HOME);
      }
    }
  });

  it("a home, gh path or XDG_CONFIG_HOME holding ' or a newline, or a relative gh path, configures no helper and says to install gh", async () => {
    const { standIn: recorder, runs } = await recordingGit(1);
    const cases: [string, string | null, NodeJS.ProcessEnv][] = [
      [join(work, "it's"), "/made-up/bin/gh", cleanEnv(home)],
      [join(work, "a\nb"), "/made-up/bin/gh", cleanEnv(home)],
      [home, "/made-up/it's/gh", cleanEnv(home)],
      [home, "/made-up/a\nb/gh", cleanEnv(home)],
      [home, "gh", cleanEnv(home)],
      [home, "bin/gh", cleanEnv(home)],
      [home, "/made-up/bin/gh", { ...cleanEnv(home), XDG_CONFIG_HOME: "/made-up/it's" }],
      [home, "/made-up/bin/gh", { ...cleanEnv(home), XDG_CONFIG_HOME: "/made-up/a\nb" }],
    ];
    for (const [at, path, env] of cases) {
      const login = on(path, at);
      const git = systemGit({ program: recorder, timeoutMs: 30_000, env, lookup: lookupPublic, github: login });
      expect(await refusalOf(git.clone(PRIVATE, join(work, "target"))), JSON.stringify([at, path, env.XDG_CONFIG_HOME])).toBe(NO_GH);
      expect(login.calls).toBe(1);
    }
    // The clone run fails, so each case ran git once, and never with a helper.
    expect(await runs()).toHaveLength(cases.length);
    expect((await runs()).flatMap((r) => helpers(r.argv))).toEqual([]);
  });

  it("a failed private github.com clone says, in fixed words, to turn the login on, to install gh, or to sign in as someone who can read it", async () => {
    const silent = await standInGh(false);
    const program = await throughProxy();
    const cases: [string, GitHubLogin | undefined, string][] = [
      ["off", { use: false }, LOGIN_OFF],
      ["no gh", on(null), NO_GH],
      ["gh signed out", on(silent.path), GH_TRIED],
      ["without", undefined, NOT_CLONED],
    ];
    for (const [name, github, refusal] of cases) {
      sent.length = 0;
      connects.length = 0;
      const git = systemGit({ program, timeoutMs: 30_000, env: proxied(), lookup: lookupPublic, ...(github === undefined ? {} : { github }) });
      expect(await refusalOf(git.clone(PRIVATE, join(work, "target"))), name).toBe(refusal);
      // Against the stand-in that requires the token: reached through the proxy, and answered 401.
      expect(connects.length, name).toBeGreaterThan(0);
      expect(connects.filter((target) => target !== "github.com:443"), name).toEqual([]);
      expect(sent.length, name).toBeGreaterThan(0);
      expect(sent.filter((r) => r.status !== 401 || r.auth !== undefined), name).toEqual([]);
    }
    // The gh that prints nothing was asked.
    expect((await silent.runs()).some((r) => r.argv.join(" ") === "auth git-credential get")).toBe(true);
  }, 120_000);
});
