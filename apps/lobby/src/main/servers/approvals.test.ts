import { statSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PermissionKey } from "../microapps/manifest";
import { createApprovals, launchDigest, startDetails, testServerAnswer } from "./approvals";
import { dropLoaderEnv, type Launch } from "./start";
import { expectMode } from "../../../test/mode";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lobby-approvals-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

// A grants stand-in whose onChange the test fires.
function fakeGrants() {
  const listeners: ((id: string, p: PermissionKey, on: boolean) => void)[] = [];
  return {
    onChange(cb: (id: string, p: PermissionKey, on: boolean) => void) {
      listeners.push(cb);
      return () => undefined;
    },
    fire(id: string, p: PermissionKey, on: boolean) {
      for (const cb of listeners) cb(id, p, on);
    },
  };
}

const file = () => join(dir, "approved.json");
const onDisk = async () => JSON.parse(await readFile(file(), "utf8")) as Record<string, unknown[]>;

describe("approvals", () => {
  it("approvals are kept in a 0600 file in Lobby's own folder and read back", async () => {
    const approvals = createApprovals({ dir, grants: fakeGrants() });
    expect(approvals.has("a", "/p/orbit", "web", "d1", "1.0.0")).toBe(false);
    await approvals.add("a", "/p/orbit", "web", "d1", "1.0.0");
    expect(approvals.has("a", "/p/orbit", "web", "d1", "1.0.0")).toBe(true);
    expectMode(statSync(file()), 0o600);
    const again = createApprovals({ dir, grants: fakeGrants() });
    expect(again.has("a", "/p/orbit", "web", "d1", "1.0.0")).toBe(true);
    expect(again.has("a", "/p/orbit", "web", "d2", "1.0.0")).toBe(false);
    expect(again.has("a", "/p/orbit", "api", "d1", "1.0.0")).toBe(false);
    expect(again.has("b", "/p/orbit", "web", "d1", "1.0.0")).toBe(false);
  });

  it("a new approval for the same entry replaces the earlier one", async () => {
    const approvals = createApprovals({ dir, grants: fakeGrants() });
    await approvals.add("a", "/p/orbit", "web", "d1", "1.0.0");
    await approvals.add("a", "/p/orbit", "web", "d2", "1.0.0");
    expect(approvals.has("a", "/p/orbit", "web", "d1", "1.0.0")).toBe(false);
    expect(approvals.has("a", "/p/orbit", "web", "d2", "1.0.0")).toBe(true);
    expect((await onDisk()).a).toEqual([expect.objectContaining({ folder: "/p/orbit", name: "web", digest: "d2" })]);
  });

  it("a missing or unreadable file approves nothing, and a row that is not well-formed is skipped", async () => {
    expect(createApprovals({ dir: join(dir, "missing"), grants: fakeGrants() }).has("a", "/p", "web", "d", "1.0.0")).toBe(false);
    await writeFile(file(), "not json");
    expect(createApprovals({ dir, grants: fakeGrants() }).has("a", "/p", "web", "d", "1.0.0")).toBe(false);
    await writeFile(file(), JSON.stringify({
      a: [{ folder: "/p", name: "web", digest: "d", version: "1.0.0", since: 1 }, { folder: "/p", name: "api", digest: 5, version: "1.0.0", since: 1 }, "x"],
      b: "not a list",
    }));
    const approvals = createApprovals({ dir, grants: fakeGrants() });
    expect(approvals.has("a", "/p", "web", "d", "1.0.0")).toBe(true);
    expect(approvals.has("a", "/p", "api", "5", "1.0.0")).toBe(false);
  });

  it("switching servers off forgets that microapp's approvals, and only its", async () => {
    const grants = fakeGrants();
    const approvals = createApprovals({ dir, grants });
    await approvals.add("a", "/p/orbit", "web", "d1", "1.0.0");
    await approvals.add("b", "/p/orbit", "web", "d1", "1.0.0");
    grants.fire("a", "commands", false);
    grants.fire("a", "servers", true);
    expect(approvals.has("a", "/p/orbit", "web", "d1", "1.0.0")).toBe(true);
    grants.fire("a", "servers", false);
    expect(approvals.has("a", "/p/orbit", "web", "d1", "1.0.0")).toBe(false);
    expect(approvals.has("b", "/p/orbit", "web", "d1", "1.0.0")).toBe(true);
    await expect.poll(async () => Object.keys(await onDisk())).toEqual(["b"]);
    const again = createApprovals({ dir, grants: fakeGrants() });
    expect(again.has("a", "/p/orbit", "web", "d1", "1.0.0")).toBe(false);
    expect(again.has("b", "/p/orbit", "web", "d1", "1.0.0")).toBe(true);
  });

  it("forget removes a microapp's approvals", async () => {
    const approvals = createApprovals({ dir, grants: fakeGrants() });
    await approvals.add("a", "/p/orbit", "web", "d1", "1.0.0");
    await approvals.add("b", "/p/orbit", "web", "d1", "1.0.0");
    await approvals.forget("a");
    expect(approvals.has("a", "/p/orbit", "web", "d1", "1.0.0")).toBe(false);
    expect(Object.keys(await onDisk())).toEqual(["b"]);
    expect(createApprovals({ dir, grants: fakeGrants() }).has("a", "/p/orbit", "web", "d1", "1.0.0")).toBe(false);
  });

  it("an approval matches only the microapp's version it was given", async () => {
    const approvals = createApprovals({ dir, grants: fakeGrants() });
    await approvals.add("a", "/p/orbit", "web", "d1", "1.0.0");
    const again = createApprovals({ dir, grants: fakeGrants() });
    expect(again.has("a", "/p/orbit", "web", "d1", "1.0.0")).toBe(true);
    expect(again.has("a", "/p/orbit", "web", "d1", "1.0.1")).toBe(false);
    await again.add("a", "/p/orbit", "web", "d1", "1.0.1");
    expect(again.has("a", "/p/orbit", "web", "d1", "1.0.0")).toBe(false);
    expect(again.has("a", "/p/orbit", "web", "d1", "1.0.1")).toBe(true);
    expect((await onDisk()).a).toEqual([expect.objectContaining({ folder: "/p/orbit", name: "web", digest: "d1", version: "1.0.1" })]);
  });

  it("a row with no version, as written before issue #303, approves nothing", async () => {
    await writeFile(file(), JSON.stringify({ a: [{ folder: "/p/orbit", name: "web", digest: "d1", since: 1 }] }));
    const approvals = createApprovals({ dir, grants: fakeGrants() });
    for (const version of ["1.0.0", "", "undefined"]) expect(approvals.has("a", "/p/orbit", "web", "d1", version)).toBe(false);
  });

  it("the digest changes with the program, each argument, the environment and the folder, and not with the order of the environment's keys", () => {
    const base: Launch = { program: "/usr/bin/env", args: ["node", "server.js"], env: { A: "1", B: "2" }, cwd: "/p/orbit" };
    const digest = launchDigest(base);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(launchDigest({ ...base, env: { B: "2", A: "1" } })).toBe(digest);
    const changed: Launch[] = [
      { ...base, program: "/usr/local/bin/env" },
      { ...base, args: ["deno", "server.js"] },
      { ...base, args: ["node", "server.mjs"] },
      { ...base, args: ["node", "server.js", "--port=3001"] },
      { ...base, env: { A: "1", B: "3" } },
      { ...base, env: { A: "1", C: "2" } },
      { ...base, env: { A: "1", B: "2", PORT: "3001" } },
      { ...base, cwd: "/p/orbit/web" },
    ];
    for (const launch of changed) expect(launchDigest(launch)).not.toBe(digest);
  });

  it("the loader and runtime variables are dropped from an entry's env, and nothing else is", () => {
    const dropped = ["DYLD_INSERT_LIBRARIES", "DYLD_LIBRARY_PATH", "DYLD_", "LD_PRELOAD", "LD_LIBRARY_PATH", "LD_", "NODE_OPTIONS", "BASH_ENV",
      "ENV", "PYTHONSTARTUP", "PYTHONPATH", "PERL5OPT", "PERL5LIB", "RUBYOPT", "RUBYLIB", "GIT_SSH_COMMAND"];
    const kept = { dyld_x: "1", ld_preload: "1", PATH: "/bin", PORT: "3000", NODE_ENV: "development", ENV_OUT: "/x", MY_ENV: "1", XLD_PRELOAD: "1",
      GITHUB_TOKEN: "1", PYTHONUNBUFFERED: "1", JAVA_HOME: "/j", perl5lib: "1", git_dir: "1" };
    const env = { ...Object.fromEntries(dropped.map((k) => [k, "x"])), ...kept };
    expect(dropLoaderEnv(env)).toEqual(kept);
    expect(env).toHaveProperty("NODE_OPTIONS");
  });

  it("Java's option variables, NODE_PATH, PYTHONHOME, PYTHONINSPECT and every PERL5, RUBY and GIT_ name are dropped too", () => {
    const dropped = ["JAVA_TOOL_OPTIONS", "_JAVA_OPTIONS", "JDK_JAVA_OPTIONS", "NODE_PATH", "PYTHONHOME", "PYTHONINSPECT",
      "PERL5DB", "PERL5", "PERL5_DEBUG_ROLE", "RUBY", "RUBYGEMS_GEMDEPS", "RUBY_GC_HEAP_INIT_SLOTS", "GIT_", "GIT_EXEC_PATH", "GIT_CONFIG_GLOBAL"];
    const kept = { JAVA_HOME: "/j", NODE_ENV: "production", PYTHONUNBUFFERED: "1", PERL_MM_OPT: "1", GITHUB_TOKEN: "1", java_tool_options: "1" };
    expect(dropLoaderEnv({ ...Object.fromEntries(dropped.map((k) => [k, "x"])), ...kept })).toEqual(kept);
  });

  it("the dialog's details name the microapp, the entry and the folder's name, escaped, and hold the program and each argument", () => {
    const details = startDetails("Local servers", "Web app", "/p/orbit", { program: "/usr/bin/env", args: ["a\u202eb"], env: { X: "1" }, cwd: "/p/orbit" });
    expect(details).toEqual({
      kind: "server",
      title: "Local servers wants to start Web app in orbit.",
      note: "It runs with your account's access.",
      command: [["Program", '"/usr/bin/env"'], ["Argument", '"a\\u202eb"'], ["Variable", '"X"']],
    });
    const text = JSON.stringify(details);
    expect(text).not.toContain('"1"');
    expect(text).not.toContain("/p/orbit");
    expect(startDetails("Local servers", "Web\u202eapp", "/p/orbit", { program: "/bin/sh", args: [], env: {}, cwd: "/p/orbit" }).title)
      .toBe("Local servers wants to start Web\\u202eapp in orbit.");
  });

  it("the dialog's command lists the name of each variable the start sets, sorted and escaped, after the arguments, and never a value", () => {
    const details = startDetails("Local servers", "Web app", "/p/orbit",
      { program: "/usr/bin/env", args: ["serve"], env: { ZED: "hidden-zed", API_URL: "hidden-url" }, cwd: "/p/orbit/web" });
    expect(details.command).toEqual([["Program", '"/usr/bin/env"'], ["Argument", '"serve"'], ["Variable", '"API_URL"'], ["Variable", '"ZED"']]);
    const text = JSON.stringify(details);
    expect(text).not.toContain("hidden-");
    expect(text).not.toContain("/p/orbit");
    expect(startDetails("m", "e", "/p", { program: "/bin/sh", args: [], env: { "A\u202eB": "1" }, cwd: "/p" }).command.at(-1))
      .toEqual(["Variable", '"A\\u202eB"']);
  });
});

describe("testServerAnswer", () => {
  it("a packaged app never takes the servers test answer", () => {
    expect(testServerAnswer(true, { LOBBY_TEST_SERVER_ANSWER: "start" })).toBeUndefined();
    expect(testServerAnswer(true, { LOBBY_TEST_SERVER_ANSWER: "dont-start", LOBBY_TEST_SERVER_ASKED: "/made/up" })).toBeUndefined();
    expect(testServerAnswer(false, { LOBBY_TEST_SERVER_ANSWER: "start" })).toEqual({ answer: "start" });
    expect(testServerAnswer(false, { LOBBY_TEST_SERVER_ANSWER: "dont-start", LOBBY_TEST_SERVER_ASKED: "/made/up" }))
      .toEqual({ answer: "dont-start", askedFile: "/made/up" });
    expect(testServerAnswer(false, { LOBBY_TEST_SERVER_ANSWER: "yes" })).toBeUndefined();
    expect(testServerAnswer(false, {})).toBeUndefined();
  });
});
