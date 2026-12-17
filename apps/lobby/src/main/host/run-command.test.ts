import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Grants } from "../microapps/grants";
import type { Microapp, PermissionKey } from "../microapps/manifest";
import type { MicroappRegistry } from "../microapps/registry";
import {
  askDetails, commandDialog, createDirectCommands, DIALOG_MAX_BYTES, DIALOG_MAX_ROWS, fitsDialog, programIdentity, testCommandAnswer, whyNoAlways, type CommandAnswer,
  type DirectCommands,
} from "./run-command";
import { expectMode } from "../../../test/mode";

const OFF = { ok: false, reason: "Direct commands are switched off for this microapp." };
const DECLINED = { ok: false, reason: "The person chose not to run this command." };
const ENDED = { ok: false, reason: "The command was ended before it finished." };
const NOT_VALID = { ok: false, reason: "This command is not valid." };
const NOT_STARTED = { ok: false, reason: "The command could not start." };
const REMOVING = { ok: false, reason: "This microapp is being removed." };
// Why Always is not offered, as the dialog says it.
const NOT_FULL_PATH = "the program is not given by its full path";
const CHANGEABLE = "the program is in a folder the microapp can change";
const NAMES_WRITABLE = "an argument names a folder the microapp can change";
const HOME_WRITABLE = "the microapp can change the settings programs read from your home folder";
// Given when Always is switched off: the dialog says nothing about Always, so a row count sees only the command.
const NOT_OFFERED = "this version of Lobby does not offer it";
const ALWAYS_NOTE = "Always runs this exact command without asking again. Stop it in Settings.";

// Small programs written into the test's own folder, each started by its first line with this node; every one ends
// itself within 20 s, so a failed test leaves nothing running for long. A file they are given is a plain name in
// the test's folder, so an argument holds no path and Always can be offered.
const SCRIPTS: Record<string, string> = {
  "marker.js": `require("node:fs").writeFileSync(at(process.argv[2]), "ran");`,
  "args.js": `console.log(JSON.stringify(process.argv.slice(2)));`,
  "wait.js": `require("node:fs").writeFileSync(at(process.argv[2]), String(process.pid)); setTimeout(() => {}, 20000);`,
  "idle.js": `setTimeout(() => {}, 20000);`,
  // Starts a child in the background that keeps no pipe of the command's, writes its pid, then stays or exits.
  "background.js": `const { spawn } = require("node:child_process");
const child = spawn(process.execPath, [require("node:path").join(__dirname, "idle.js")], { stdio: "ignore" });
require("node:fs").writeFileSync(at(process.argv[2]), String(child.pid));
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

// A stand-in for the dialog: it records each call and gives the answer set, or waits for one when held. The purpose
// each call was given is kept apart, so the calls compare as before.
function fakeAsk() {
  const ask = {
    calls: [] as { name: string; argv: string[]; cwd: string; why: string | undefined }[],
    purposes: [] as (string | undefined)[],
    answer: "run-once" as CommandAnswer,
    held: undefined as Promise<CommandAnswer> | undefined,
    fn: async (name: string, argv: string[], cwd: string, why: string | undefined, purpose?: string): Promise<CommandAnswer> => {
      ask.calls.push({ name, argv, cwd, why });
      ask.purposes.push(purpose);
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
let home: string;
const workDir = (id: string) => join(workRoot, id, "work");
const exe = (script: string, ...args: string[]) => [join(scripts, script), ...args];

// Always is on in the build (ADR 0034), as index.ts leaves it; alwaysOff turns it off to pin that shape too. The home
// folder is one of the test's own, so the home check never depends on the machine.
function make(opts: { maxOutputBytes?: number; maxTimeoutMs?: number; alwaysOff?: boolean; removing?(id: string): boolean } = {}): DirectCommands {
  commands = createDirectCommands({
    dir: config, grants: grants as unknown as Grants, registry, workDir, env: ["HOME", "PATH", "USER", "LANG"], ask: ask.fn,
    maxOutputBytes: opts.maxOutputBytes ?? 1024 * 1024, maxTimeoutMs: opts.maxTimeoutMs ?? 20_000,
    installOf: (id) => installs.get(id), writableFolders: () => writable, home,
    ...(opts.alwaysOff ? { offerAlways: false } : {}),
    ...(opts.removing ? { removing: opts.removing } : {}),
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
  const head = `#!${process.execPath}\nconst at = (name) => require("node:path").join(__dirname, "..", name);\n`;
  for (const [name, body] of Object.entries(SCRIPTS)) writeFileSync(join(scripts, name), head + body, { mode: 0o755 });
  grants = fakeGrants({ probe: ["commands"], other: ["commands"] });
  ask = fakeAsk();
  installs = new Map([["probe", "install-1"], ["other", "install-1"]]);
  writable = [];
  home = join(dir, "home");
  await mkdir(home);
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

const pidIn = async (name: string, ms?: number): Promise<number> => {
  const file = join(dir, name);
  await until(() => existsSync(file) && readFileSync(file, "utf8") !== "", ms);
  return Number(readFileSync(file, "utf8"));
};
const made = (name: string) => existsSync(join(dir, name));

const saved = (): unknown => JSON.parse(readFileSync(join(config, "always-run.json"), "utf8"));

describe("direct commands", () => {
  it("a command runs only after the dialog said Run once or Always, and Don't run leaves no process", async () => {
    const markers = { dont: "dont", once: "once", always: "always" };
    ask.answer = "dont-run";
    expect(await commands.run("probe", exe("marker.js", markers.dont))).toEqual(DECLINED);
    expect(made(markers.dont)).toBe(false);
    expect(commands.remembered("probe")).toEqual([]);

    ask.answer = "run-once";
    expect(await commands.run("probe", exe("marker.js", markers.once))).toMatchObject({ ok: true, code: 0 });
    expect(made(markers.once)).toBe(true);
    expect(commands.remembered("probe")).toEqual([]);

    ask.answer = "always";
    expect(await commands.run("probe", exe("marker.js", markers.always))).toMatchObject({ ok: true, code: 0 });
    expect(made(markers.always)).toBe(true);

    // The dialog was given the microapp's name, the argv as it is and the work folder.
    expect(ask.calls).toEqual([
      { name: "Made-up probe", argv: exe("marker.js", markers.dont), cwd: workDir("probe"), why: undefined },
      { name: "Made-up probe", argv: exe("marker.js", markers.once), cwd: workDir("probe"), why: undefined },
      { name: "Made-up probe", argv: exe("marker.js", markers.always), cwd: workDir("probe"), why: undefined },
    ]);
  });

  it("Always runs it and the same command later runs without the dialog", async () => {
    const marker = "marker";
    ask.answer = "always";
    expect(await commands.run("probe", exe("marker.js", marker))).toMatchObject({ ok: true, code: 0 });
    expect(ask.calls).toHaveLength(1);
    expect(commands.remembered("probe")).toEqual([{ argv: exe("marker.js", marker), cwd: workDir("probe"), since: expect.any(Number) }]);

    await rm(join(dir, marker));
    ask.answer = "dont-run";
    expect(await commands.run("probe", exe("marker.js", marker))).toMatchObject({ ok: true, code: 0 });
    expect(ask.calls).toHaveLength(1);
    expect(made(marker)).toBe(true);
    expect(commands.remembered("probe")).toHaveLength(1);
    // Remembered for that microapp only.
    expect(commands.remembered("other")).toEqual([]);
  });

  it("a remembered command with one argument changed asks again", async () => {
    ask.answer = "always";
    await commands.run("probe", exe("args.js", "one", "two"));
    ask.answer = "dont-run";
    expect(await commands.run("probe", exe("args.js", "one", "three"))).toEqual(DECLINED);
    expect(await commands.run("probe", exe("args.js", "one"))).toEqual(DECLINED);
    expect(await commands.run("probe", exe("args.js", "one", "two", "three"))).toEqual(DECLINED);
    expect(ask.calls).toHaveLength(4);
    // The same argv from another microapp asks too.
    expect(await commands.run("other", exe("args.js", "one", "two"))).toEqual(DECLINED);
    expect(ask.calls).toHaveLength(5);
  });

  it("the same command from another folder asks again", async () => {
    ask.answer = "always";
    await commands.run("probe", exe("args.js", "here"));
    workRoot = join(config, "moved");
    ask.answer = "dont-run";
    expect(await commands.run("probe", exe("args.js", "here"))).toEqual(DECLINED);
    expect(ask.calls).toHaveLength(2);
    expect(ask.calls[1].cwd).toBe(workDir("probe"));
  });

  it("with commands off the dialog is never shown", async () => {
    const marker = "marker";
    ask.answer = "always";
    await commands.run("probe", exe("args.js", "kept"));
    grants.set("other", "commands", false);
    expect(await commands.run("other", exe("marker.js", marker))).toEqual(OFF);

    // A remembered command does not run either.
    grants.set("probe", "commands", false);
    expect(await commands.run("probe", exe("args.js", "kept"))).toEqual(OFF);
    expect(ask.calls).toHaveLength(1);
    expect(made(marker)).toBe(false);
  });

  it("switching commands off forgets every remembered command and kills a running one", async () => {
    ask.answer = "always";
    await commands.run("probe", exe("args.js", "kept"));
    await commands.run("other", exe("args.js", "kept"));
    const pidFile = "pid";
    ask.answer = "run-once";
    const running = commands.run("probe", exe("wait.js", pidFile));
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
    const marker = "marker";
    const asked = commands.run("probe", exe("marker.js", marker));
    await until(() => ask.calls.length === 4);
    grants.set("probe", "commands", false);
    answer("always");
    expect(await asked).toEqual(OFF);
    expect(made(marker)).toBe(false);
    expect(commands.remembered("probe")).toEqual([]);
  });

  it("switching commands off and on again asks again", async () => {
    ask.answer = "always";
    await commands.run("probe", exe("args.js", "kept"));
    grants.set("probe", "commands", false);
    grants.set("probe", "commands", true);
    ask.answer = "dont-run";
    expect(await commands.run("probe", exe("args.js", "kept"))).toEqual(DECLINED);
    expect(ask.calls).toHaveLength(2);
  });

  it("argv holding a semicolon and a dollar sign runs as plain arguments", async () => {
    const marker = "after-semicolon";
    const args = ["a;b", "$HOME", `x; ${join(scripts, "marker.js")} ${marker}`, "$(id)", "`id`"];
    const result = await commands.run("probe", exe("args.js", ...args));
    expect(result).toMatchObject({ ok: true, code: 0 });
    expect(JSON.parse((result as { stdout: string }).stdout)).toEqual(args);
    expect(made(marker)).toBe(false);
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
    const loud = await commands.run("probe", exe("loud.js", "800", "800"));
    expect(loud).toMatchObject({ ok: true, truncated: true });
    const { stdout, stderr } = loud as { stdout: string; stderr: string };
    expect(Buffer.byteLength(stdout) + Buffer.byteLength(stderr)).toBeLessThanOrEqual(1024);
    expect(Buffer.byteLength(stdout) + Buffer.byteLength(stderr)).toBeGreaterThan(0);

    const louder = await commands.run("probe", exe("loud.js", "5000000", "0"));
    expect(louder).toMatchObject({ ok: true, truncated: true });
    expect(Buffer.byteLength((louder as { stdout: string }).stdout)).toBeLessThanOrEqual(1024);

    expect(await commands.run("probe", exe("loud.js", "500", "500"))).toEqual({ ok: true, code: 0, stdout: "o".repeat(500), stderr: "e".repeat(500), truncated: false });
  });

  it("always-run.json has mode 0600 and holds no output", async () => {
    ask.answer = "always";
    const result = await commands.run("probe", exe("say.js"));
    expect(result).toMatchObject({ ok: true, stdout: `${OUTPUT_MARKER}\n` });
    const file = join(config, "always-run.json");
    expectMode(statSync(file), 0o600);
    expect(saved()).toEqual({ probe: [{ argv: exe("say.js"), cwd: workDir("probe"), since: expect.any(Number), install: "install-1", program: programIdentity(join(scripts, "say.js")) }] });
    const files = (readdirSync(config, { recursive: true }) as string[]).map((f) => join(config, f)).filter((f) => statSync(f).isFile());
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) expect(readFileSync(f, "utf8")).not.toContain(OUTPUT_MARKER);
    // Always ran it in a new, empty folder; Run once makes the work folder, for the person's account only.
    expect(existsSync(workDir("probe"))).toBe(false);
    ask.answer = "run-once";
    await commands.run("probe", exe("args.js", "once"));
    expectMode(statSync(workDir("probe")), 0o700);
  });

  it("a file of remembered commands is read at start, and one that is not that shape remembers nothing", async () => {
    const entry = { argv: exe("args.js", "kept"), cwd: workDir("probe"), since: 1, install: "install-1", program: programIdentity(join(scripts, "args.js")) };
    const gone = { argv: ["/made/up"], cwd: "/made/up", since: 2, install: "install-9", program: "1:2" };
    writeFileSync(join(config, "always-run.json"), JSON.stringify({ probe: [entry], gone: [gone] }));
    make();
    expect(commands.remembered("probe")).toEqual([{ argv: entry.argv, cwd: entry.cwd, since: 1 }]);
    ask.answer = "dont-run";
    expect(await commands.run("probe", entry.argv)).toMatchObject({ ok: true, code: 0 });
    expect(ask.calls).toHaveLength(0);
    // An id not installed is kept as read when the file is rewritten.
    await commands.forget("probe", entry.argv);
    expect(saved()).toEqual({ gone: [gone] });

    for (const bad of [{ ...entry, argv: "not a list" }, { argv: entry.argv, cwd: entry.cwd, since: 1 }, { ...entry, program: 1 }]) {
      writeFileSync(join(config, "always-run.json"), JSON.stringify({ probe: [bad] }));
      make();
      expect(commands.remembered("probe")).toEqual([]);
    }
  });

  it("forget removes that argv in every folder, and forgetAll removes them all", async () => {
    ask.answer = "always";
    await commands.run("probe", exe("args.js", "a"));
    await commands.run("probe", exe("args.js", "b"));
    workRoot = join(config, "moved");
    await commands.run("probe", exe("args.js", "a"));
    expect(commands.remembered("probe")).toHaveLength(3);
    await commands.forget("probe", exe("args.js", "a"));
    expect(commands.remembered("probe").map((r) => r.argv)).toEqual([exe("args.js", "b")]);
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
    // At the length limit it is asked, whole.
    ask.answer = "dont-run";
    expect(await commands.run("probe", ["/usr/bin/env", "x".repeat(1000)])).toEqual(DECLINED);
    expect(ask.calls.map((c) => c.argv)).toEqual([["/usr/bin/env", "x".repeat(1000)]]);
  });

  it("a remembered command does not match after the microapp is replaced", async () => {
    ask.answer = "always";
    await commands.run("probe", exe("args.js", "kept"));
    expect(commands.remembered("probe")).toHaveLength(1);
    // Installed again under the same id: another install, so nothing is remembered for it and it asks again.
    installs.set("probe", "install-2");
    expect(commands.remembered("probe")).toEqual([]);
    ask.answer = "dont-run";
    expect(await commands.run("probe", exe("args.js", "kept"))).toEqual(DECLINED);
    expect(ask.calls).toHaveLength(2);
    // Removal can forget it and end its commands.
    await commands.forgetAll("probe");
    installs.set("probe", "install-1");
    expect(commands.remembered("probe")).toEqual([]);
    installs.delete("probe");
    expect(await commands.run("probe", exe("args.js", "kept"))).toEqual(NOT_VALID);
  });

  it("Always is not offered for a program inside the work folder", async () => {
    await mkdir(workDir("probe"), { recursive: true });
    const program = join(workDir("probe"), "tool");
    writeFileSync(program, "", { mode: 0o755 });
    const granted = join(dir, "granted");
    await mkdir(granted);
    writeFileSync(join(granted, "granted-tool"), "", { mode: 0o755 });
    writable = [granted];
    // A link outside that points inside counts as inside.
    symlinkSync(program, join(dir, "linked-tool"));
    ask.answer = "always";
    // Answered Always all the same, nothing runs and nothing is remembered.
    for (const argv of [[program], [join(granted, "granted-tool")], [join(dir, "linked-tool")]]) expect(await commands.run("probe", argv)).toEqual(DECLINED);
    for (const argv of [["tool"], ["./tool"]]) expect(await commands.run("probe", argv)).toEqual(DECLINED);
    expect(ask.calls.map((c) => c.why)).toEqual([CHANGEABLE, CHANGEABLE, CHANGEABLE, NOT_FULL_PATH, NOT_FULL_PATH]);
    expect(commands.remembered("probe")).toEqual([]);
    const dialog = commandDialog("Made-up probe", [program], workDir("probe"), CHANGEABLE);
    expect(dialog.buttons).toEqual(["Don't run", "Run once"]);
    expect(dialog.detail.split("\n").at(-1)).toBe(`"Always run this command" is not offered because ${CHANGEABLE}.`);
  });

  // Needs a file system that ignores case, as macOS's and Windows' do; Linux's does not.
  it.skipIf(process.platform === "linux")("a path differing only in case from the work folder is treated as inside it", async () => {
    await mkdir(workDir("probe"), { recursive: true });
    writeFileSync(join(workDir("probe"), "tool"), "", { mode: 0o755 });
    ask.answer = "always";
    expect(await commands.run("probe", [join(workRoot, "probe", "WORK", "TOOL")])).toEqual(DECLINED);
    expect(await commands.run("probe", [join(workRoot.toUpperCase(), "probe", "Work", "tool")])).toEqual(DECLINED);
    expect(ask.calls.map((c) => c.why)).toEqual([CHANGEABLE, CHANGEABLE]);
    expect(commands.remembered("probe")).toEqual([]);
  });

  it("a shell given its script may be remembered, and a remembered command runs in a new, empty folder it never sees again", async () => {
    await mkdir(workDir("probe"), { recursive: true });
    writeFileSync(join(workDir("probe"), "left-behind"), "");
    const argv = ["/bin/sh", "-c", "pwd; ls -A"];
    ask.answer = "always";
    const first = await commands.run("probe", argv);
    expect(first).toMatchObject({ ok: true, code: 0 });
    expect(ask.calls.map((c) => c.why)).toEqual([undefined]);
    const lines = (r: unknown) => (r as { stdout: string }).stdout.split("\n").filter(Boolean);
    // Only the folder it ran in, and nothing in it: not the work folder and its file. The folder is gone after.
    expect(lines(first)).toHaveLength(1);
    const ranIn = lines(first)[0];
    expect(ranIn).not.toContain(workRoot);
    expect(existsSync(ranIn)).toBe(false);
    // Remembered: no dialog, and another new folder.
    const second = await commands.run("probe", argv);
    expect(ask.calls).toHaveLength(1);
    expect(lines(second)).toHaveLength(1);
    expect(lines(second)[0]).not.toBe(ranIn);
    // Run once still runs in the work folder and sees its file.
    ask.answer = "run-once";
    const once = await commands.run("probe", ["/bin/sh", "-c", "pwd; ls -A; true"]);
    expect(lines(once)).toEqual([realpathSync(workDir("probe")), "left-behind"]);
  });

  it("Always is offered when an argument holds a path outside the microapp's folders, a space or a shell character", async () => {
    ask.answer = "always";
    const args = ["a/b", "/etc/hosts", "--file=./notes", "..", "a b", "$HOME", "`id`", "a;b", "~", "'x'"];
    for (const arg of args) expect(await commands.run("probe", exe("args.js", arg))).toMatchObject({ ok: true, code: 0 });
    expect(ask.calls.map((c) => c.why)).toEqual(args.map(() => undefined));
    expect(commands.remembered("probe")).toHaveLength(args.length);
  });

  it("a program reached through a link inside the work folder is not offered Always", async () => {
    await mkdir(workDir("probe"), { recursive: true });
    // The link is the microapp's to change, though the file it leads to is outside every folder it can write.
    symlinkSync(join(scripts, "args.js"), join(workDir("probe"), "tool"));
    symlinkSync(scripts, join(workDir("probe"), "bin"));
    ask.answer = "always";
    expect(await commands.run("probe", [join(workDir("probe"), "tool")])).toEqual(DECLINED);
    expect(await commands.run("probe", [join(workDir("probe"), "bin", "args.js")])).toEqual(DECLINED);
    expect(ask.calls.map((c) => c.why)).toEqual([CHANGEABLE, CHANGEABLE]);
    expect(commands.remembered("probe")).toEqual([]);
  });

  it("a remembered program replaced on disk is asked about again", async () => {
    ask.answer = "always";
    expect(await commands.run("probe", exe("args.js", "kept"))).toMatchObject({ ok: true });
    expect(await commands.run("probe", exe("args.js", "kept"))).toMatchObject({ ok: true });
    expect(ask.calls).toHaveLength(1);
    // Another file put in its place: same path, another inode.
    writeFileSync(join(scripts, "args.next"), readFileSync(join(scripts, "args.js")), { mode: 0o755 });
    renameSync(join(scripts, "args.next"), join(scripts, "args.js"));
    ask.answer = "dont-run";
    expect(await commands.run("probe", exe("args.js", "kept"))).toEqual(DECLINED);
    expect(ask.calls).toHaveLength(2);
    // Chosen Always again, the new file is the one remembered.
    ask.answer = "always";
    expect(await commands.run("probe", exe("args.js", "kept"))).toMatchObject({ ok: true });
    expect(await commands.run("probe", exe("args.js", "kept"))).toMatchObject({ ok: true });
    expect(ask.calls).toHaveLength(3);
    expect(commands.remembered("probe")).toHaveLength(1);
  });

  it("Always is not offered when an argument names a folder the microapp can write", async () => {
    const granted = join(home, "Projects", "granted");
    await mkdir(granted, { recursive: true });
    writable = [join(workRoot, "probe"), granted];
    ask.answer = "always";
    const argvs = [
      exe("args.js", join(workDir("probe"), "notes.js")),
      exe("args.js", `cat ${join(workRoot, "probe")}/x`),
      exe("args.js", `--file=${join(workRoot.toUpperCase(), "PROBE")}`),
      exe("args.js", "~/Projects/granted/plan"),
      exe("args.js", "$HOME/Projects/granted"),
    ];
    for (const argv of argvs) expect(await commands.run("probe", argv)).toEqual(DECLINED);
    expect(ask.calls.map((c) => c.why)).toEqual(argvs.map(() => NAMES_WRITABLE));
    expect(commands.remembered("probe")).toEqual([]);
    // A relative name is the new, empty folder's: offered.
    expect(await commands.run("probe", exe("args.js", "notes.js"))).toMatchObject({ ok: true });
    expect(ask.calls.at(-1)?.why).toBeUndefined();
  });

  it("Always is not offered while a folder the microapp can write, or a relative one, is on PATH (ADR 0067)", () => {
    const cwd = join(home, "Library", "Lobby", "microapp-data", "probe", "work");
    const granted = join(home, "Projects");
    mkdirSync(join(granted, "bin"), { recursive: true });
    const env = ["/usr/bin/env", "made-up-tool"];
    expect(whyNoAlways(env, cwd, [granted], true, home, "/usr/bin:/bin")).toBeUndefined();
    expect(whyNoAlways(env, cwd, [granted], true, home, `/usr/bin:${join(granted, "bin")}:/bin`)).toBe(CHANGEABLE);
    expect(whyNoAlways(["/bin/sh", "-c", "made-up-tool"], cwd, [granted], true, home, `${granted}:/usr/bin`)).toBe(CHANGEABLE);
    expect(whyNoAlways(env, cwd, [granted], true, home, "/usr/bin::/bin")).toBe(CHANGEABLE);
    expect(whyNoAlways(env, cwd, [granted], true, home, "bin:/usr/bin")).toBe(CHANGEABLE);
    expect(whyNoAlways(env, cwd, [granted], true, home, "")).toBeUndefined();
  });

  it("Always is not offered while a folder granted for writing holds the home folder's settings", async () => {
    ask.answer = "run-once";
    // (The folder above home holds this test's programs too, so it is caught as changeable first; not listed here.)
    for (const folder of [home, join(home, ".config", "git"), join(home, ".ssh"), join(home, "Library", "Preferences")]) {
      writable = [folder];
      await commands.run("probe", exe("args.js", "plain"));
      expect(ask.calls.at(-1)?.why).toBe(HOME_WRITABLE);
    }
    // A granted folder that holds Lobby's own data folder (here, home holds it) is checked all the same.
    expect(whyNoAlways(["/usr/bin/true"], join(home, "Library", "Lobby", "microapp-data", "probe", "work"), [home], true, home, "/usr/bin:/bin")).toBe(HOME_WRITABLE);
    expect(whyNoAlways(["/usr/bin/true"], join(home, "Library", "Lobby", "microapp-data", "probe", "work"), [join(home, "Library", "Lobby", "microapp-data", "probe")], true, home, "/usr/bin:/bin")).toBeUndefined();
    // A folder of the person's own work under home is not settings.
    writable = [join(home, "Projects")];
    await commands.run("probe", exe("args.js", "plain"));
    expect(ask.calls.at(-1)?.why).toBeUndefined();
  });

  it("Always is offered for an absolute program outside the microapp's folders with plain arguments", async () => {
    ask.answer = "always";
    const argv = exe("args.js", "status", "--verbose", "x=1", "-n", "3");
    expect(await commands.run("probe", argv)).toMatchObject({ ok: true, code: 0 });
    expect(ask.calls).toEqual([{ name: "Made-up probe", argv, cwd: workDir("probe"), why: undefined }]);
    expect(commands.remembered("probe").map((r) => r.argv)).toEqual([argv]);
    expect(commandDialog("Made-up probe", argv, workDir("probe"), undefined).buttons).toEqual(["Don't run", "Run once", "Always run this command"]);
    const offered = commandDialog("Made-up probe", argv, workDir("probe"), undefined);
    expect(offered.detail).not.toContain("not offered");
    expect(offered.detail.split("\n").slice(-2)).toEqual(["", ALWAYS_NOTE]);
  });

  it(`the microapp's purpose follows "It says:" under Lobby's sentence, and a purpose that is not one short line is refused`, async () => {
    const purpose = "measure disk space used by your projects";
    const dialog = commandDialog("Made-up probe", ["/usr/bin/true"], "/w", NOT_OFFERED, purpose);
    expect(dialog.message).toBe("Made-up probe wants to run a command.\nIt says: measure disk space used by your projects.");
    expect(commandDialog("Made-up probe", ["/usr/bin/true"], "/w", NOT_OFFERED, "tidy up.").message).toBe("Made-up probe wants to run a command.\nIt says: tidy up.");
    expect(dialog.detail.split("\n")[0]).toBe('Program: "/usr/bin/true"');
    ask.answer = "run-once";
    expect(await commands.run("probe", ["/usr/bin/true"], { purpose })).toMatchObject({ ok: true });
    expect(ask.purposes).toEqual([purpose]);
    for (const bad of ["", "   ", "two\nlines", "x".repeat(121), 42]) {
      expect(await commands.run("probe", ["/usr/bin/true"], { purpose: bad as string })).toEqual(NOT_VALID);
    }
    expect(ask.calls).toHaveLength(1);
  });

  it("the dialog's sentence is the same in its details and in the size check, with a purpose and without one", () => {
    for (const purpose of ["measure disk space used by your projects", undefined]) {
      const details = askDetails("Made-up probe", ["/usr/bin/true"], undefined, purpose);
      const { message } = commandDialog("Made-up probe", ["/usr/bin/true"], "/w", undefined, purpose);
      expect(details.says === undefined ? details.title : `${details.title}\n${details.says}`).toBe(message);
    }
    const bare = askDetails("Made-up probe", ["/usr/bin/true"], undefined, undefined);
    expect(bare.title).toBe("Made-up probe wants to run a command on this Mac.");
    expect(bare.says).toBeUndefined();
    expect(bare.note).toBe("It runs with your account's access.");
  });

  it("the dialog's details hold the program and each argument, escaped, only when Always is offered, and never the folder", () => {
    const argv = ["/usr/bin/env", "a\u202eb", "line\nbreak"];
    const command = [["Program", '"/usr/bin/env"'], ["Argument", '"a\\u202eb"'], ["Argument", '"line\\nbreak"']];
    const offered = askDetails("Made-up probe", argv, undefined, "tidy up");
    expect(offered.command).toEqual(command);
    expect(offered.always).toBe(true);
    const bare = askDetails("Made-up probe", argv, undefined, undefined);
    expect(bare.says).toBeUndefined();
    expect(bare.command).toEqual(command);
    for (const why of [NOT_OFFERED, NAMES_WRITABLE]) {
      const details = askDetails("Made-up probe", argv, why, "tidy up");
      expect("command" in details).toBe(false);
      expect(details.always).toBe(false);
      expect(JSON.stringify(details)).not.toContain("/usr/bin/env");
    }
    for (const details of [offered, bare]) expect(JSON.stringify(details)).not.toContain("Folder");
    expect(askDetails("Made-up\u202eprobe", argv, undefined, undefined).title).toBe("Made-up\\u202eprobe wants to run a command on this Mac.");
  });

  it("with Always switched off, the dialog has two buttons and nothing is remembered", async () => {
    make({ alwaysOff: true });
    ask.answer = "always";
    const argv = exe("args.js", "plain");
    // Answered Always all the same: taken as Don't run.
    expect(await commands.run("probe", argv)).toEqual(DECLINED);
    ask.answer = "run-once";
    expect(await commands.run("probe", argv)).toMatchObject({ ok: true, code: 0 });
    expect(await commands.run("probe", argv)).toMatchObject({ ok: true, code: 0 });
    expect(ask.calls).toHaveLength(3);
    const why = ask.calls[0].why;
    expect(why).toBeDefined();
    expect(ask.calls.every((c) => c.why === why)).toBe(true);
    expect(commands.remembered("probe")).toEqual([]);
    expect(existsSync(join(config, "always-run.json"))).toBe(false);
    const dialog = commandDialog("Made-up probe", argv, workDir("probe"), why);
    expect(dialog.buttons).toEqual(["Don't run", "Run once"]);
    expect(dialog.detail).not.toContain("Always");
  });

  it("the dialog's whole text is capped at 4 KB and 40 rows, and a larger command is refused before asking", async () => {
    const text = (d: { message: string; detail: string }) => `${d.message}\n${d.detail}`;
    // A short name and folder, so the message, the program and the folder take a row each.
    const dialog = (argv: string[]) => commandDialog("P", argv, "/w", NOT_OFFERED);
    // Bytes are counted after escaping. Every character past U+007F counts two columns, so 40 rows hold at most
    // 800 of them, under 4 KB: the row count binds first, and the byte cap stays as a second bound.
    expect(fitsDialog(dialog(["/usr/bin/true", "\u4e2d".repeat(1000)]))).toBe(false);
    expect(Buffer.byteLength("\u{1f600}".repeat(800))).toBeLessThan(DIALOG_MAX_BYTES);
    // One hidden character shows as six, so 300 of them make 1,800 characters: 45 rows.
    expect(fitsDialog(dialog(["/usr/bin/true", "\u202e".repeat(300)]))).toBe(false);
    expect(fitsDialog(dialog(["/usr/bin/true", "x".repeat(1600)]))).toBe(false);

    ask.answer = "dont-run";
    expect(await commands.run("probe", ["/usr/bin/true", ...Array.from({ length: 38 }, (_, i) => `a${i}`)])).toEqual(NOT_VALID);
    expect(await commands.run("probe", ["/usr/bin/true", "\u202e".repeat(300)])).toEqual(NOT_VALID);
    expect(await commands.run("probe", ["/usr/bin/true", "\u4e2d".repeat(1000), "\u4e2d".repeat(400)])).toEqual(NOT_VALID);
    expect(ask.calls).toHaveLength(0);
    expect(await commands.run("probe", ["/usr/bin/true", ...Array.from({ length: 20 }, (_, i) => `a${i}`)])).toEqual(DECLINED);
    expect(ask.calls).toHaveLength(1);
  });

  it("a command of 40 short lines still fits", () => {
    const text = (d: { message: string; detail: string }) => `${d.message}\n${d.detail}`;
    const dialog = (n: number) => commandDialog("P", ["/usr/bin/true", ...Array.from({ length: n }, (_, i) => `a${i}`)], "/w", NOT_OFFERED);
    // The message, the program and the folder take three lines, so 37 arguments make 40, each one row.
    const lines = text(dialog(37)).split("\n");
    expect(lines).toHaveLength(DIALOG_MAX_ROWS);
    expect(lines.every((line) => line.length <= 40)).toBe(true);
    expect(fitsDialog(dialog(37))).toBe(true);
    expect(fitsDialog(dialog(38))).toBe(false);
    // A line of 40 characters is one row, and one of 41 is two.
    const at = (chars: number) => commandDialog("P", ["/usr/bin/true", ...Array.from({ length: 36 }, (_, i) => `a${i}`),
      "x".repeat(chars - 12)], "/w", NOT_OFFERED);
    expect(text(at(40)).split("\n").at(-2)).toHaveLength(40);
    expect(fitsDialog(at(40))).toBe(true);
    expect(fitsDialog(at(41))).toBe(false);
  });

  it("wide characters count two columns, so a command of 40 rows by code units but 80 by columns is refused", async () => {
    const text = (d: { message: string; detail: string }) => `${d.message}\n${d.detail}`;
    // 37 arguments of 28 CJK characters: each line is 40 code units, one row by units, but 68 columns, two rows.
    const argv = ["/usr/bin/true", ...Array.from({ length: 37 }, () => "\u4e2d".repeat(28))];
    const wide = commandDialog("P", argv, "/w", NOT_OFFERED);
    const lines = text(wide).split("\n");
    expect(lines.reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / 40)), 0)).toBe(DIALOG_MAX_ROWS);
    expect(Buffer.byteLength(text(wide))).toBeLessThanOrEqual(DIALOG_MAX_BYTES);
    expect(fitsDialog(wide)).toBe(false);
    // Emoji are one code point of two UTF-16 units: counted as two columns, not four.
    expect(fitsDialog(commandDialog("P", ["/usr/bin/true", "\u{1f600}".repeat(14)], "/w", NOT_OFFERED))).toBe(true);
    ask.answer = "run-once";
    expect(await commands.run("probe", argv)).toEqual(NOT_VALID);
    expect(ask.calls).toHaveLength(0);
  });

  it("39 short ASCII lines still pass", () => {
    const dialog = commandDialog("P", ["/usr/bin/true", ...Array.from({ length: 36 }, (_, i) => `a${i}`)], "/w", NOT_OFFERED);
    expect(`${dialog.message}\n${dialog.detail}`.split("\n")).toHaveLength(39);
    expect(fitsDialog(dialog)).toBe(true);
  });

  it("a few arguments near 1,000 characters are refused before the dialog is shown", async () => {
    const argv = ["/usr/bin/true", "x".repeat(990), "y".repeat(990), "z".repeat(990)];
    // Within 4 KB and far fewer than 40 lines, but well over 40 rows once wrapped.
    const { message, detail } = commandDialog("Made-up probe", argv, workDir("probe"), undefined);
    expect(Buffer.byteLength(`${message}\n${detail}`)).toBeLessThan(DIALOG_MAX_BYTES);
    expect(`${message}\n${detail}`.split("\n").length).toBeLessThan(DIALOG_MAX_ROWS);
    expect(fitsDialog({ message, detail })).toBe(false);
    ask.answer = "run-once";
    expect(await commands.run("probe", argv)).toEqual(NOT_VALID);
    expect(await commands.run("probe", ["/usr/bin/true", "x".repeat(990), "y".repeat(990)])).toEqual(NOT_VALID);
    expect(ask.calls).toHaveLength(0);
  });

  it("a bidi override in an argument is shown escaped in the dialog", () => {
    const { message, detail } = commandDialog("Made-up\u202eprobe", ["/usr/bin/env", "a\u202eb", "c\u200bd\u2028e\u00a0f", "line\nbreak", "\u{F0000}"], "/made/up\u2066folder", undefined);
    expect(message).toBe("Made-up\\u202eprobe wants to run a command on this Mac.");
    expect(detail.split("\n")).toEqual([
      'Program: "/usr/bin/env"',
      'Argument: "a\\u202eb"',
      'Argument: "c\\u200bd\\u2028e\\u00a0f"',
      'Argument: "line\\nbreak"',
      'Argument: "\\udb80\\udc00"',
      "Folder: /made/up\\u2066folder",
      "",
      ALWAYS_NOTE,
    ]);
    expect(detail).not.toMatch(/[\u200b\u2028\u202e\u2066\u00a0]/u);
  });

  it("the time limit ends the command and a child it started in the background", async () => {
    const pidFile = "pid";
    const result = await commands.run("probe", exe("background.js", pidFile, "stay"), { timeoutMs: 5_000 });
    expect(result).toEqual(ENDED);
    const child = await pidIn(pidFile, 10_000);
    await until(() => !isAlive(child), 10_000);
  }, 30_000);

  it("a time limit asked above the maximum is held to the maximum", async () => {
    make({ maxTimeoutMs: 500 });
    const started = Date.now();
    expect(await commands.run("probe", exe("idle.js"), { timeoutMs: 60_000 })).toEqual(ENDED);
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it("stopAll ends a running command and a child it started in the background", async () => {
    const pidFile = "pid";
    const running = commands.run("probe", exe("background.js", pidFile, "stay"));
    const child = await pidIn(pidFile);
    expect(isAlive(child)).toBe(true);
    commands.stopAll("probe");
    expect(await running).toEqual(ENDED);
    await until(() => !isAlive(child));
  });

  it("a microapp being removed runs no command and shows no dialog", async () => {
    const removing = new Set(["probe"]);
    make({ removing: (id) => removing.has(id) });
    const marker = "marker";
    expect(await commands.run("probe", exe("marker.js", marker))).toEqual(REMOVING);
    expect(ask.calls).toEqual([]);
    expect(made(marker)).toBe(false);
    // Another microapp still runs.
    expect(await commands.run("other", exe("marker.js", "other-marker"))).toMatchObject({ ok: true, code: 0 });

    // Marked while the dialog is open: nothing starts once Run once is answered.
    removing.clear();
    let answer!: (a: CommandAnswer) => void;
    ask.held = new Promise((resolve) => {
      answer = resolve;
    });
    const asked = commands.run("probe", exe("marker.js", marker));
    await until(() => ask.calls.length === 2);
    removing.add("probe");
    answer("run-once");
    expect(await asked).toEqual(REMOVING);
    expect(made(marker)).toBe(false);

    // Marked between the dialog and the start: the last check, just before the start, refuses it.
    let checks = 0;
    make({ removing: (id) => id === "probe" && ++checks > 2 });
    ask.held = undefined;
    ask.answer = "run-once";
    expect(await commands.run("probe", exe("marker.js", marker))).toEqual(REMOVING);
    expect(checks).toBe(3);
    expect(ask.calls).toHaveLength(3);
    expect(made(marker)).toBe(false);
  });

  it("a child the command leaves running in the background is ended when the command exits", async () => {
    const pidFile = "pid";
    expect(await commands.run("probe", exe("background.js", pidFile))).toMatchObject({ ok: true, code: 0 });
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
