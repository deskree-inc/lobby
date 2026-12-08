import { execFile } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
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
import { checkGitUrl, fetchFromGit, systemGit } from "./git";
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

// The importer over temp folders, with the real services, as importer.test.ts's world() makes it.
async function importerIn(dir: string) {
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
  return { stagingDir, importer: createImporter({ installed, grants, state, gate, commands, stagingDir, importLimits: LIMITS }) };
}

// Public addresses for a made-up lookup's answer; no test looks a name up for real.
const PUBLIC_V4 = "93.184.215.14";
const PUBLIC_V6 = "2606:2800:21f:cb07:6820:80da:af6b:8b2c";

// A stand-in git that records each run's arguments and environment and prints nothing, so no commit is read.
async function recordingGit() {
  const record = join(work, "record");
  const standIn = join(work, "recording-git");
  await writeFile(standIn, ["#!/usr/bin/env node",
    `require("node:fs").appendFileSync(${JSON.stringify(record)}, JSON.stringify({ argv: process.argv.slice(2), env: process.env }) + "\\n");`, ""].join("\n"));
  await chmod(standIn, 0o755);
  const runs = async () => (await readFile(record, "utf8").catch(() => "")).split("\n").filter((line) => line !== "")
    .map((line) => JSON.parse(line) as { argv: string[]; env: Record<string, string> });
  return { standIn, runs };
}

describe("git", () => {
  it("checkGitUrl accepts a plain https address and refuses an ssh address, a file address, an ext address, an address starting with a hyphen, an address with a user name, an address with a user name and a password, port 8443, and a host of 127.0.0.1", () => {
    const plain = checkGitUrl("https://example.com/someone/app.git");
    expect(plain.ok && plain.url.href).toBe("https://example.com/someone/app.git");
    const at443 = checkGitUrl("https://example.com:443/someone/app.git");
    expect(at443.ok && at443.url.href).toBe("https://example.com/someone/app.git");

    // Addresses with a user name are joined from parts here, so none sits in this file as one.
    const withUser = ["https://", "someone", "@", "example.com/app.git"].join("");
    const withPassword = ["https://", "someone", ":", "secret", "@", "example.com/app.git"].join("");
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
      if (!result.ok) for (const part of ["example", "someone", "secret", "8443", "127.0.0.1", "tmp", "app"]) expect(result.reason).not.toContain(part);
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
        : `There's no lobby.json in ${subfolder}.`);
    }
    expect(await readdir(tempDir)).toEqual([]);
  });
});
