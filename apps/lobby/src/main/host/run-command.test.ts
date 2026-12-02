import { existsSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Grants } from "../microapps/grants";
import type { Microapp, PermissionKey } from "../microapps/manifest";
import type { MicroappRegistry } from "../microapps/registry";
import { commandDialog, createDirectCommands, testCommandAnswer, type CommandAnswer, type DirectCommands } from "./run-command";

const OFF = { ok: false, reason: "Direct commands are switched off for this microapp." };
const DECLINED = { ok: false, reason: "The person chose not to run this command." };
const ENDED = { ok: false, reason: "The command was ended before it finished." };
const NOT_VALID = { ok: false, reason: "This command is not valid." };
const NOT_STARTED = { ok: false, reason: "The command could not start." };

// Small programs written into the test's own folder and run with this node; every one ends itself within 20 s,
// so a failed test leaves nothing running for long.
const SCRIPTS: Record<string, string> = {
  "marker.js": `require("node:fs").writeFileSync(process.argv[2], "ran");`,
  "args.js": `console.log(JSON.stringify(process.argv.slice(2)));`,
  "wait.js": `require("node:fs").writeFileSync(process.argv[2], String(process.pid)); setTimeout(() => {}, 20000);`,
  "idle.js": `setTimeout(() => {}, 20000);`,
  // Starts a child in the background that keeps no pipe of the command's, writes its pid, then stays or exits.
  "background.js": `const { spawn } = require("node:child_process");
const child = spawn(process.execPath, [require("node:path").join(__dirname, "idle.js")], { stdio: "ignore" });
require("node:fs").writeFileSync(process.argv[2], String(child.pid));
child.unref();
if (process.argv[3] === "stay") setTimeout(() => {}, 20000);`,
  "loud.js": `process.stdout.write("o".repeat(Number(process.argv[2]))); process.stderr.write("e".repeat(Number(process.argv[3])));`,
  // The marker is put together at run time, so it is in neither the argv nor anything Lobby is given.
  "say.js": `console.log(["output", "marker", "not", "kept"].join("-"));`,
};
const OUTPUT_MARKER = "output-marker-not-kept";

// A stand-in for the grants: only has and onChange, with a set that tells the listeners as the real one does.
function fakeGrants(held: Record<string, PermissionKey[]>) {
  const on = new Map(Object.entries(held).map(([id, keys]) => [id, new Set(keys)]));
  const listeners = new Set<(id: string, p: PermissionKey, on: boolean) => void>();
  return {
    has: (id: string, p: PermissionKey) => on.get(id)?.has(p) ?? false,
    onChange(cb: (id: string, p: PermissionKey, on: boolean) => void) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    set(id: string, p: PermissionKey, value: boolean) {
      const keys = on.get(id) ?? new Set<PermissionKey>();
      if (value) keys.add(p);
      else keys.delete(p);
      on.set(id, keys);
      for (const cb of [...listeners]) cb(id, p, value);
    },
  };
}

// A stand-in for the dialog: it records each call and gives the answer set, or waits for one when held.
function fakeAsk() {
  const ask = {
    calls: [] as { name: string; argv: string[]; cwd: string; always: boolean }[],
    answer: "run-once" as CommandAnswer,
    held: undefined as Promise<CommandAnswer> | undefined,
    fn: async (name: string, argv: string[], cwd: string, always: boolean): Promise<CommandAnswer> => {
      ask.calls.push({ name, argv, cwd, always });
      return ask.held ?? ask.answer;
    },
  };
  return ask;
}

const apps = [
  { id: "probe", name: "Made-up probe" },
  { id: "other", name: "Made-up other" },
] as Microapp[];
const registry: MicroappRegistry = { list: () => [...apps], get: (id) => apps.find((m) => m.id === id) };

let dir: string;
let config: string;
let scripts: string;
let workRoot: string;
let grants: ReturnType<typeof fakeGrants>;
let ask: ReturnType<typeof fakeAsk>;
let commands: DirectCommands;
let installs: Map<string, string>;
let writable: string[];
const workDir = (id: string) => join(workRoot, id, "work");
const node = (script: string, ...args: string[]) => [process.execPath, join(scripts, script), ...args];

function make(opts: { maxOutputBytes?: number; maxTimeoutMs?: number } = {}): DirectCommands {
  commands = createDirectCommands({
    dir: config, grants: grants as unknown as Grants, registry, workDir, env: ["HOME", "PATH", "USER", "LANG"], ask: ask.fn,
    maxOutputBytes: opts.maxOutputBytes ?? 1024 * 1024, maxTimeoutMs: opts.maxTimeoutMs ?? 20_000,
    installOf: (id) => installs.get(id), writableFolders: () => writable,
  });
  return commands;
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lobby-commands-"));
  config = join(dir, "config");
  scripts = join(dir, "scripts");
  workRoot = join(config, "microapp-data");
  await mkdir(config);
  await mkdir(scripts);
  for (const [name, body] of Object.entries(SCRIPTS)) writeFileSync(join(scripts, name), body);
  grants = fakeGrants({ probe: ["commands"], other: ["commands"] });
  ask = fakeAsk();
  installs = new Map([["probe", "install-1"], ["other", "install-1"]]);
  writable = [];
  make();
});

afterEach(async () => {
  for (const m of apps) commands.stopAll(m.id);
  // A forget still writing when the test ends is let finish first.
  await Promise.all(apps.map((m) => commands.forgetAll(m.id).catch(() => undefined)));
  await rm(dir, { recursive: true, force: true });
});

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function until(check: () => boolean, ms = 5_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

const pidIn = async (file: string): Promise<number> => {
  await until(() => existsSync(file) && readFileSync(file, "utf8") !== "");
  return Number(readFileSync(file, "utf8"));
};

const saved = (): unknown => JSON.parse(readFileSync(join(config, "always-run.json"), "utf8"));

describe("direct commands", () => {
  it("a command runs only after the dialog said Run once or Always, and Don't run leaves no process", async () => {
    const markers = { dont: join(dir, "dont"), once: join(dir, "once"), always: join(dir, "always") };
    ask.answer = "dont-run";
    expect(await commands.run("probe", node("marker.js", markers.dont))).toEqual(DECLINED);
    expect(existsSync(markers.dont)).toBe(false);
    expect(commands.remembered("probe")).toEqual([]);

    ask.answer = "run-once";
    expect(await commands.run("probe", node("marker.js", markers.once))).toMatchObject({ ok: true, code: 0 });
    expect(existsSync(markers.once)).toBe(true);
    expect(commands.remembered("probe")).toEqual([]);

    ask.answer = "always";
    expect(await commands.run("probe", node("marker.js", markers.always))).toMatchObject({ ok: true, code: 0 });
    expect(existsSync(markers.always)).toBe(true);

    // The dialog was given the microapp's name, the argv as it is and the work folder.
    expect(ask.calls).toEqual([
      { name: "Made-up probe", argv: node("marker.js", markers.dont), cwd: workDir("probe"), always: true },
      { name: "Made-up probe", argv: node("marker.js", markers.once), cwd: workDir("probe"), always: true },
      { name: "Made-up probe", argv: node("marker.js", markers.always), cwd: workDir("probe"), always: true },
    ]);
  });

  it("Always runs it and the same command later runs without the dialog", async () => {
    const marker = join(dir, "marker");
    ask.answer = "always";
    expect(await commands.run("probe", node("marker.js", marker))).toMatchObject({ ok: true, code: 0 });
    expect(ask.calls).toHaveLength(1);
    expect(commands.remembered("probe")).toEqual([{ argv: node("marker.js", marker), cwd: workDir("probe"), since: expect.any(Number) }]);

    await rm(marker);
    ask.answer = "dont-run";
    expect(await commands.run("probe", node("marker.js", marker))).toMatchObject({ ok: true, code: 0 });
    expect(ask.calls).toHaveLength(1);
    expect(existsSync(marker)).toBe(true);
    expect(commands.remembered("probe")).toHaveLength(1);
    // Remembered for that microapp only.
    expect(commands.remembered("other")).toEqual([]);
  });

  it("a remembered command with one argument changed asks again", async () => {
    ask.answer = "always";
    await commands.run("probe", node("args.js", "one", "two"));
    ask.answer = "dont-run";
    expect(await commands.run("probe", node("args.js", "one", "three"))).toEqual(DECLINED);
    expect(await commands.run("probe", node("args.js", "one"))).toEqual(DECLINED);
    expect(await commands.run("probe", node("args.js", "one", "two", "three"))).toEqual(DECLINED);
    expect(ask.calls).toHaveLength(4);
    // The same argv from another microapp asks too.
    expect(await commands.run("other", node("args.js", "one", "two"))).toEqual(DECLINED);
    expect(ask.calls).toHaveLength(5);
  });

  it("the same command from another folder asks again", async () => {
    ask.answer = "always";
    await commands.run("probe", node("args.js", "here"));
    workRoot = join(config, "moved");
    ask.answer = "dont-run";
    expect(await commands.run("probe", node("args.js", "here"))).toEqual(DECLINED);
    expect(ask.calls).toHaveLength(2);
    expect(ask.calls[1].cwd).toBe(workDir("probe"));
  });

  it("with commands off the dialog is never shown", async () => {
    const marker = join(dir, "marker");
    ask.answer = "always";
    await commands.run("probe", node("args.js", "kept"));
    grants.set("other", "commands", false);
    expect(await commands.run("other", node("marker.js", marker))).toEqual(OFF);

    // A remembered command does not run either.
    grants.set("probe", "commands", false);
    expect(await commands.run("probe", node("args.js", "kept"))).toEqual(OFF);
    expect(ask.calls).toHaveLength(1);
    expect(existsSync(marker)).toBe(false);
  });

  it("switching commands off forgets every remembered command and kills a running one", async () => {
    ask.answer = "always";
    await commands.run("probe", node("args.js", "kept"));
    await commands.run("other", node("args.js", "kept"));
    const pidFile = join(dir, "pid");
    ask.answer = "run-once";
    const running = commands.run("probe", node("wait.js", pidFile));
    const pid = await pidIn(pidFile);
    expect(isAlive(pid)).toBe(true);

    grants.set("probe", "commands", false);
    expect(await running).toEqual(ENDED);
    await until(() => !isAlive(pid));
    expect(commands.remembered("probe")).toEqual([]);
    await until(() => (saved() as Record<string, unknown>).probe === undefined);
    // The other microapp keeps its own.
    expect(commands.remembered("other")).toHaveLength(1);
    expect(Object.keys(saved() as object)).toEqual(["other"]);

    // Switched off while the dialog is open: an answer of Always afterwards neither runs nor remembers.
    grants.set("probe", "commands", true);
    let answer!: (a: CommandAnswer) => void;
    ask.held = new Promise((resolve) => {
      answer = resolve;
    });
    const marker = join(dir, "marker");
    const asked = commands.run("probe", node("marker.js", marker));
    await until(() => ask.calls.length === 4);
    grants.set("probe", "commands", false);
    answer("always");
    expect(await asked).toEqual(OFF);
    expect(existsSync(marker)).toBe(false);
    expect(commands.remembered("probe")).toEqual([]);
  });

  it("switching commands off and on again asks again", async () => {
    ask.answer = "always";
    await commands.run("probe", node("args.js", "kept"));
    grants.set("probe", "commands", false);
    grants.set("probe", "commands", true);
    ask.answer = "dont-run";
    expect(await commands.run("probe", node("args.js", "kept"))).toEqual(DECLINED);
    expect(ask.calls).toHaveLength(2);
  });

  it("argv holding a semicolon and a dollar sign runs as plain arguments", async () => {
    const marker = join(dir, "after-semicolon");
    const args = ["a;b", "$HOME", `x; ${process.execPath} ${join(scripts, "marker.js")} ${marker}`, "$(id)", "`id`"];
    const result = await commands.run("probe", node("args.js", ...args));
    expect(result).toMatchObject({ ok: true, code: 0 });
    expect(JSON.parse((result as { stdout: string }).stdout)).toEqual(args);
    expect(existsSync(marker)).toBe(false);
  });

  it("with env HOME, PATH, USER and LANG the child sees only those four", async () => {
    const names = ["HOME", "PATH", "USER", "LANG", "LOBBY_TEST_FIFTH"] as const;
    const before = Object.fromEntries(names.map((n) => [n, process.env[n]]));
    Object.assign(process.env, { HOME: join(dir, "home"), PATH: "/usr/bin:/bin", USER: "made-up-user", LANG: "en_US.UTF-8", LOBBY_TEST_FIFTH: "not-passed" });
    try {
      const result = await commands.run("probe", ["/usr/bin/env"]);
      expect(result).toMatchObject({ ok: true, code: 0 });
      const lines = (result as { stdout: string }).stdout.split("\n").filter(Boolean).sort();
      expect(lines).toEqual([`HOME=${join(dir, "home")}`, "LANG=en_US.UTF-8", "PATH=/usr/bin:/bin", "USER=made-up-user"]);
    } finally {
      for (const n of names) {
        if (before[n] === undefined) delete process.env[n];
        else process.env[n] = before[n];
      }
    }
  });

  it("output past the limit is cut and truncated is true", async () => {
    make({ maxOutputBytes: 1024 });
    const loud = await commands.run("probe", node("loud.js", "800", "800"));
    expect(loud).toMatchObject({ ok: true, truncated: true });
    const { stdout, stderr } = loud as { stdout: string; stderr: string };
    expect(Buffer.byteLength(stdout) + Buffer.byteLength(stderr)).toBeLessThanOrEqual(1024);
    expect(Buffer.byteLength(stdout) + Buffer.byteLength(stderr)).toBeGreaterThan(0);

    const louder = await commands.run("probe", node("loud.js", "5000000", "0"));
    expect(louder).toMatchObject({ ok: true, truncated: true });
    expect(Buffer.byteLength((louder as { stdout: string }).stdout)).toBeLessThanOrEqual(1024);

    expect(await commands.run("probe", node("loud.js", "500", "500"))).toEqual({ ok: true, code: 0, stdout: "o".repeat(500), stderr: "e".repeat(500), truncated: false });
  });

  it("always-run.json has mode 0600 and holds no output", async () => {
    ask.answer = "always";
    const result = await commands.run("probe", node("say.js"));
    expect(result).toMatchObject({ ok: true, stdout: `${OUTPUT_MARKER}\n` });
    const file = join(config, "always-run.json");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(saved()).toEqual({ probe: [{ argv: node("say.js"), cwd: workDir("probe"), since: expect.any(Number), install: "install-1" }] });
    const files = (readdirSync(config, { recursive: true }) as string[]).map((f) => join(config, f)).filter((f) => statSync(f).isFile());
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) expect(readFileSync(f, "utf8")).not.toContain(OUTPUT_MARKER);
    expect(statSync(workDir("probe")).mode & 0o777).toBe(0o700);
  });

  it("a file of remembered commands is read at start, and one that is not that shape remembers nothing", async () => {
    const entry = { argv: node("args.js", "kept"), cwd: workDir("probe"), since: 1, install: "install-1" };
    const gone = { argv: ["/made/up"], cwd: "/made/up", since: 2, install: "install-9" };
    writeFileSync(join(config, "always-run.json"), JSON.stringify({ probe: [entry], gone: [gone] }));
    make();
    expect(commands.remembered("probe")).toEqual([{ argv: entry.argv, cwd: entry.cwd, since: 1 }]);
    ask.answer = "dont-run";
    expect(await commands.run("probe", entry.argv)).toMatchObject({ ok: true, code: 0 });
    expect(ask.calls).toHaveLength(0);
    // An id not installed is kept as read when the file is rewritten.
    await commands.forget("probe", entry.argv);
    expect(saved()).toEqual({ gone: [gone] });

    for (const bad of [{ ...entry, argv: "not a list" }, { argv: entry.argv, cwd: entry.cwd, since: 1 }]) {
      writeFileSync(join(config, "always-run.json"), JSON.stringify({ probe: [bad] }));
      make();
      expect(commands.remembered("probe")).toEqual([]);
    }
  });

  it("forget removes that argv in every folder, and forgetAll removes them all", async () => {
    ask.answer = "always";
    await commands.run("probe", node("args.js", "a"));
    await commands.run("probe", node("args.js", "b"));
    workRoot = join(config, "moved");
    await commands.run("probe", node("args.js", "a"));
    expect(commands.remembered("probe")).toHaveLength(3);
    await commands.forget("probe", node("args.js", "a"));
    expect(commands.remembered("probe").map((r) => r.argv)).toEqual([node("args.js", "b")]);
    await commands.forgetAll("probe");
    expect(commands.remembered("probe")).toEqual([]);
    expect(saved()).toEqual({});
  });

  it("an argv that is not valid or an id not installed is refused without the dialog, and a program not found does not start", async () => {
    for (const argv of [[], "/usr/bin/env", [1], ["/usr/bin/env", "a\0b"], undefined]) {
      expect(await commands.run("probe", argv as string[])).toEqual(NOT_VALID);
    }
    for (const opts of [null, "1", { timeoutMs: 0 }, { timeoutMs: -1 }, { timeoutMs: Number.POSITIVE_INFINITY }, { timeoutMs: "10" }]) {
      expect(await commands.run("probe", ["/usr/bin/env"], opts as { timeoutMs?: number })).toEqual(NOT_VALID);
    }
    expect(await commands.run("not-installed", ["/usr/bin/env"])).toEqual(NOT_VALID);
    expect(ask.calls).toHaveLength(0);
    expect(await commands.run("probe", [join(dir, "no-such-program")])).toEqual(NOT_STARTED);
  });

  it("a command with too many or too long arguments is refused", async () => {
    const many = Array.from({ length: 65 }, (_, i) => `a${i}`);
    expect(await commands.run("probe", ["/usr/bin/env", ...many])).toEqual(NOT_VALID);
    expect(await commands.run("probe", ["/usr/bin/env", "x".repeat(1001)])).toEqual(NOT_VALID);
    expect(await commands.run("probe", [`/${"x".repeat(1000)}`])).toEqual(NOT_VALID);
    expect(ask.calls).toHaveLength(0);
    // At the limits it is asked, whole.
    ask.answer = "dont-run";
    expect(await commands.run("probe", ["/usr/bin/env", ...many.slice(0, 64)])).toEqual(DECLINED);
    expect(await commands.run("probe", ["/usr/bin/env", "x".repeat(1000)])).toEqual(DECLINED);
    expect(ask.calls.map((c) => c.argv)).toEqual([["/usr/bin/env", ...many.slice(0, 64)], ["/usr/bin/env", "x".repeat(1000)]]);
  });

  it("a remembered command does not match after the microapp is replaced", async () => {
    ask.answer = "always";
    await commands.run("probe", node("args.js", "kept"));
    expect(commands.remembered("probe")).toHaveLength(1);
    // Installed again under the same id: another install, so nothing is remembered for it and it asks again.
    installs.set("probe", "install-2");
    expect(commands.remembered("probe")).toEqual([]);
    ask.answer = "dont-run";
    expect(await commands.run("probe", node("args.js", "kept"))).toEqual(DECLINED);
    expect(ask.calls).toHaveLength(2);
    // Removal can forget it and end its commands.
    await commands.forgetAll("probe");
    installs.set("probe", "install-1");
    expect(commands.remembered("probe")).toEqual([]);
    installs.delete("probe");
    expect(await commands.run("probe", node("args.js", "kept"))).toEqual(NOT_VALID);
  });

  it("Always is not offered for a program inside the work folder", async () => {
    await mkdir(workDir("probe"), { recursive: true });
    const program = join(workDir("probe"), "tool");
    writeFileSync(program, "#!/bin/sh\n", { mode: 0o755 });
    ask.answer = "always";
    // Answered Always all the same, nothing runs and nothing is remembered.
    expect(await commands.run("probe", [program])).toEqual(DECLINED);
    expect(await commands.run("probe", ["tool"])).toEqual(DECLINED);
    expect(await commands.run("probe", ["./tool"])).toEqual(DECLINED);
    expect(ask.calls.map((c) => c.always)).toEqual([false, false, false]);
    expect(commands.remembered("probe")).toEqual([]);
    expect(commandDialog("Made-up probe", [program], workDir("probe"), false).buttons).toEqual(["Don't run", "Run once"]);
    expect(commandDialog("Made-up probe", [program], workDir("probe"), false).detail).toContain("\"Always run this command\" is not offered");
    expect(commandDialog("Made-up probe", ["/usr/bin/env"], workDir("probe"), true).buttons).toEqual(["Don't run", "Run once", "Always run this command"]);
  });

  it("Always is not offered when an argument names a file the microapp can write", async () => {
    const granted = join(dir, "granted");
    await mkdir(granted);
    writeFileSync(join(granted, "notes.js"), "");
    writable = [granted];
    ask.answer = "always";
    await commands.run("probe", node("args.js", join(granted, "notes.js")));
    await commands.run("probe", node("args.js", `--file=${join(granted, "notes.js")}`));
    // A link outside that points inside counts as inside.
    symlinkSync(join(granted, "notes.js"), join(dir, "link.js"));
    await commands.run("probe", node("args.js", join(dir, "link.js")));
    expect(ask.calls.map((c) => c.always)).toEqual([false, false, false]);
    expect(commands.remembered("probe")).toEqual([]);

    // Remembered while the file did not exist; once the microapp makes it in its work folder, it asks again.
    const later = join(workDir("probe"), "later.js");
    expect(await commands.run("probe", node("args.js", later))).toMatchObject({ ok: true });
    expect(ask.calls[3].always).toBe(true);
    expect(commands.remembered("probe")).toHaveLength(1);
    writeFileSync(later, "");
    ask.answer = "run-once";
    await commands.run("probe", node("args.js", later));
    expect(ask.calls).toHaveLength(5);
    expect(ask.calls[4].always).toBe(false);
  });

  it("a bidi override in an argument is shown escaped in the dialog", () => {
    const { message, detail } = commandDialog("Made-up\u202eprobe", ["/usr/bin/env", "a\u202eb", "c\u200bd\u2028e\u00a0f", "line\nbreak", "\u{F0000}"], "/made/up\u2066folder", true);
    expect(message).toBe("Made-up\\u202eprobe wants to run a command on this Mac.");
    expect(detail.split("\n")).toEqual([
      'Program: "/usr/bin/env"',
      'Argument: "a\\u202eb"',
      'Argument: "c\\u200bd\\u2028e\\u00a0f"',
      'Argument: "line\\nbreak"',
      'Argument: "\\udb80\\udc00"',
      "Folder: /made/up\\u2066folder",
    ]);
    expect(detail).not.toMatch(/[\u200b\u2028\u202e\u2066\u00a0]/u);
  });

  it("the time limit ends the command and a child it started in the background", async () => {
    const pidFile = join(dir, "pid");
    const result = await commands.run("probe", node("background.js", pidFile, "stay"), { timeoutMs: 500 });
    expect(result).toEqual(ENDED);
    const child = await pidIn(pidFile);
    await until(() => !isAlive(child));
  });

  it("a time limit asked above the maximum is held to the maximum", async () => {
    make({ maxTimeoutMs: 500 });
    const started = Date.now();
    expect(await commands.run("probe", node("idle.js"), { timeoutMs: 60_000 })).toEqual(ENDED);
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it("stopAll ends a running command and a child it started in the background", async () => {
    const pidFile = join(dir, "pid");
    const running = commands.run("probe", node("background.js", pidFile, "stay"));
    const child = await pidIn(pidFile);
    expect(isAlive(child)).toBe(true);
    commands.stopAll("probe");
    expect(await running).toEqual(ENDED);
    await until(() => !isAlive(child));
  });

  it("a child the command leaves running in the background is ended when the command exits", async () => {
    const pidFile = join(dir, "pid");
    expect(await commands.run("probe", node("background.js", pidFile))).toMatchObject({ ok: true, code: 0 });
    const child = await pidIn(pidFile);
    await until(() => !isAlive(child));
  });
});

describe("testCommandAnswer", () => {
  it("a packaged app never takes the test answer", () => {
    expect(testCommandAnswer(true, { LOBBY_TEST_COMMAND_ANSWER: "always" })).toBeUndefined();
    expect(testCommandAnswer(true, { LOBBY_TEST_COMMAND_ANSWER: "run-once", LOBBY_TEST_COMMAND_ASKED: "/made/up" })).toBeUndefined();
    expect(testCommandAnswer(false, { LOBBY_TEST_COMMAND_ANSWER: "always" })).toEqual({ answer: "always" });
    expect(testCommandAnswer(false, { LOBBY_TEST_COMMAND_ANSWER: "run-once", LOBBY_TEST_COMMAND_ASKED: "/made/up" }))
      .toEqual({ answer: "run-once", askedFile: "/made/up" });
    expect(testCommandAnswer(false, { LOBBY_TEST_COMMAND_ANSWER: "yes" })).toBeUndefined();
    expect(testCommandAnswer(false, {})).toBeUndefined();
  });
});
