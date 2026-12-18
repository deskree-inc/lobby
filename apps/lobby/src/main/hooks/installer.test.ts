import fc from "fast-check";
import { chmod, copyFile, lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeIngestAddresses } from "../config";
import { forwarderFor, hookInstaller } from "./installer";
import { claudeCodeTarget, codexTarget, cursorTarget } from "./targets";
import { expectMode } from "../../../test/mode";

const FIXTURE = fileURLToPath(new URL("../../../test/fixtures/claude-code/settings-with-hooks.json", import.meta.url));
const SCRIPT = fileURLToPath(new URL("../../../resources/hook-forward.sh", import.meta.url));
const SCRIPT_WINDOWS = fileURLToPath(new URL("../../../resources/hook-forward.ps1", import.meta.url));
const EVENTS = [
  "SessionStart", "UserPromptSubmit", "PermissionRequest", "PermissionDenied", "PostToolUse",
  "PostToolUseFailure", "Notification", "Stop", "StopFailure", "SessionEnd",
];
const SUFFIX = 'hook-forward.sh" claude-code';
// Made-up test values, never a real token or port.
const TOKEN = "a".repeat(64);
const PORT = 47_391;

type Json = Record<string, unknown>;

let dir: string;
let settings: string;
let supportDir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lobby-hooks-"));
  settings = join(dir, "settings.json");
  supportDir = join(dir, "support");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function installerFor(file = settings, support = supportDir) {
  return hookInstaller({ target: claudeCodeTarget(file), supportDir: support });
}

async function useFixture(file = settings): Promise<Buffer> {
  await copyFile(FIXTURE, file);
  return readFile(file);
}

async function parsed(file = settings): Promise<Json> {
  return JSON.parse(await readFile(file, "utf8")) as Json;
}

function isLobbys(handler: unknown): boolean {
  return typeof handler === "object" && handler !== null && !Array.isArray(handler)
    && typeof (handler as Json).command === "string" && ((handler as Json).command as string).endsWith(SUFFIX);
}

function lobbyEntries(groups: unknown): Json[] {
  if (!Array.isArray(groups)) return [];
  return groups.flatMap((group) => {
    const hooks = (group as Json | null)?.hooks;
    return Array.isArray(hooks) ? (hooks.filter(isLobbys) as Json[]) : [];
  });
}

async function rejection(promise: Promise<unknown>): Promise<Error> {
  return promise.then(() => { throw new Error("expected a rejection"); }, (e: unknown) => e as Error);
}

describe("claudeCodeTarget", () => {
  it("keeps the path it is given and lists the ten events, with a matcher on Notification only", () => {
    const target = claudeCodeTarget("/tmp/x/settings.json");
    expect(target.harness).toBe("claude-code");
    expect(target.filePath).toBe("/tmp/x/settings.json");
    expect(target.events.map((e) => e.name)).toEqual(EVENTS);
    for (const event of target.events) {
      if (event.name === "Notification") expect(event).toEqual({ name: "Notification", matcher: "permission_prompt|idle_prompt" });
      else expect(Object.hasOwn(event, "matcher"), event.name).toBe(false);
    }
  });
});

// The POSIX forwarder: its folder is pasted into a /bin/sh command, so a Windows folder (backslashes) is refused there.
describe.skipIf(process.platform === "win32")("hookInstaller on the Claude Code target", () => {
  it("install then remove leaves the parsed file deep-equal to the original", async () => {
    const original = await useFixture();
    const installer = installerFor();
    await installer.install();
    await installer.remove();
    expect(await parsed()).toEqual(JSON.parse(original.toString("utf8")));
  });

  it("install keeps every existing hook group and unrelated key", async () => {
    const original = JSON.parse((await useFixture()).toString("utf8")) as Json;
    await installerFor().install();
    const after = await parsed();
    for (const key of Object.keys(original)) {
      if (key !== "hooks") expect(after[key], key).toEqual(original[key]);
    }
    const before = original.hooks as Record<string, unknown[]>;
    const now = after.hooks as Record<string, unknown[]>;
    for (const [event, groups] of Object.entries(before)) {
      groups.forEach((group, index) => expect(now[event][index], `${event}[${index}]`).toEqual(group));
    }
  });

  it("install twice adds each entry once", async () => {
    await useFixture();
    const installer = installerFor();
    await installer.install();
    const first = await readFile(settings);
    await installer.install();
    expect((await readFile(settings)).equals(first)).toBe(true);
    const hooks = (await parsed()).hooks as Json;
    for (const event of EVENTS) expect(lobbyEntries(hooks[event]), event).toHaveLength(1);
  });

  it("missing file: install creates it, remove leaves an empty object", async () => {
    const installer = installerFor();
    await installer.install();
    expect(await installer.isInstalled()).toBe(true);
    expectMode((await stat(settings)), 0o600);
    await installer.remove();
    expect(await parsed()).toEqual({});
    expect(await readdir(dir)).not.toContain("settings.json.lobby-backup");
  });

  it("invalid JSON: install rejects with a message naming the file and writes nothing", async () => {
    const content = '{"hooks": {"Stop": [';
    await writeFile(settings, content);
    const listing = await readdir(dir);
    const error = await rejection(installerFor().install());
    expect(error.message).toContain(settings);
    expect(error.message.includes(content)).toBe(false);
    expect(await readFile(settings, "utf8")).toBe(content);
    expect(await readdir(dir)).toEqual(listing);
    await expect(stat(join(supportDir, "hook-forward.sh"))).rejects.toThrow();
  });

  it("every Lobby entry has timeout 2, async true, and a command with no digits from the port and no token", async () => {
    await mkdir(supportDir);
    await writeIngestAddresses(supportDir, { ingestPort: PORT, ingestToken: TOKEN, taskModel: "sonnet" }, ["claude-code"]);
    await useFixture();
    await installerFor().install();
    const text = await readFile(settings, "utf8");
    const hooks = (JSON.parse(text) as Json).hooks as Json;
    const expected = `/bin/sh "${join(supportDir, "hook-forward.sh")}" claude-code`;
    for (const event of EVENTS) {
      expect(lobbyEntries(hooks[event]), event).toHaveLength(1);
      for (const entry of lobbyEntries(hooks[event])) {
        expect(entry.command, event).toBe(expected);
        expect(entry.timeout, event).toBe(2);
        expect(entry.async, event).toBe(true);
      }
    }
    expect(text.includes(String(PORT))).toBe(false);
    expect(text.includes(TOKEN)).toBe(false);
  });

  it("isInstalled is true only when every event of the target has a Lobby entry", async () => {
    await useFixture();
    const installer = installerFor();
    expect(await installer.isInstalled()).toBe(false);
    await installer.install();
    expect(await installer.isInstalled()).toBe(true);

    // Delete Lobby's group from one event by hand.
    const obj = await parsed();
    const stop = (obj.hooks as Record<string, unknown[]>).Stop;
    (obj.hooks as Record<string, unknown[]>).Stop = stop.filter((group) => lobbyEntries([group]).length === 0);
    await writeFile(settings, JSON.stringify(obj, null, 2));
    expect(await installer.isInstalled()).toBe(false);

    await installer.install();
    expect(await installer.isInstalled()).toBe(true);
    await installer.remove();
    expect(await installer.isInstalled()).toBe(false);
  });

  it("plan lists the event names and the script path", async () => {
    const text = await installerFor().plan();
    for (const event of EVENTS) expect(text).toContain(event);
    expect(text).toContain("permission_prompt|idle_prompt");
    expect(text).toContain(join(supportDir, "hook-forward.sh"));
    expect(text).toContain(`${settings}.lobby-backup`);
    // plan reads and writes nothing.
    expect(await readdir(dir)).toEqual([]);
  });

  it("install copies the script and makes it executable", async () => {
    await useFixture();
    await installerFor().install();
    const copy = join(supportDir, "hook-forward.sh");
    expect((await readFile(copy)).equals(await readFile(SCRIPT))).toBe(true);
    expect((await stat(copy)).mode & 0o100).toBe(0o100);
  });

  it("install writes the backup once, with the original bytes", async () => {
    const original = await useFixture();
    const installer = installerFor();
    const backup = `${settings}.lobby-backup`;
    await installer.install();
    expect((await readFile(backup)).equals(original)).toBe(true);
    expectMode((await stat(backup)), 0o600);
    await installer.remove();
    await writeFile(settings, JSON.stringify({ edited: true }));
    await installer.install();
    expect((await readFile(backup)).equals(original)).toBe(true);
  });

  it("a target event whose value is not an array makes install reject and write nothing", async () => {
    const content = JSON.stringify({ hooks: { Stop: { hooks: [] } } });
    await writeFile(settings, content);
    const error = await rejection(installerFor().install());
    expect(error.message).toContain(settings);
    expect(await readFile(settings, "utf8")).toBe(content);
    expect(await readdir(dir)).toEqual(["settings.json"]);
  });

  it("a hooks value that is not an object makes install reject and write nothing", async () => {
    for (const content of [JSON.stringify({ hooks: [] }), JSON.stringify({ hooks: "x" }), JSON.stringify([{ hooks: {} }])]) {
      await writeFile(settings, content);
      const error = await rejection(installerFor().install());
      expect(error.message, content).toContain(settings);
      expect(await readFile(settings, "utf8")).toBe(content);
      expect(await readdir(dir)).toEqual(["settings.json"]);
    }
  });

  it("already-empty hooks, event arrays and groups survive install then remove", async () => {
    for (const content of ['{"hooks":{}}', '{"hooks":{"Stop":[]}}', '{"hooks":{"Stop":[{"hooks":[]}]}}']) {
      const fresh = await mkdtemp(join(tmpdir(), "lobby-hooks-empty-"));
      try {
        const file = join(fresh, "settings.json");
        await writeFile(file, content);
        const installer = installerFor(file, join(fresh, "support"));
        await installer.install();
        expect(await installer.isInstalled(), content).toBe(true);
        await installer.remove();
        expect(await parsed(file), content).toEqual(JSON.parse(content));
      } finally {
        await rm(fresh, { recursive: true, force: true });
      }
    }
  });

  it("install keeps the file's mode", async () => {
    await useFixture();
    await chmod(settings, 0o640);
    const installer = installerFor();
    await installer.install();
    expectMode((await stat(settings)), 0o640);
    await installer.remove();
    expectMode((await stat(settings)), 0o640);
  });

  it("install through a symlink keeps the link", async () => {
    const real = join(dir, "dotfiles", "settings.json");
    await mkdir(join(dir, "dotfiles"));
    await useFixture(real);
    await symlink(real, settings);
    const installer = installerFor();
    await installer.install();
    expect((await lstat(settings)).isSymbolicLink()).toBe(true);
    const hooks = (await parsed(real)).hooks as Json;
    for (const event of EVENTS) expect(lobbyEntries(hooks[event]), event).toHaveLength(1);
    expect(await installer.isInstalled()).toBe(true);
    // The temp file went beside the real file and was renamed away.
    expect(await readdir(join(dir, "dotfiles"))).toEqual(["settings.json"]);
    await installer.remove();
    expect((await lstat(settings)).isSymbolicLink()).toBe(true);
    expect(await installer.isInstalled()).toBe(false);
  });

  it("a supportDir with a space works and one with a quote or a dollar sign is refused", async () => {
    await useFixture();
    const spaced = join(dir, "Application Support", "Lobby");
    const installer = installerFor(settings, spaced);
    await installer.install();
    expect(await installer.isInstalled()).toBe(true);
    expect((await stat(join(spaced, "hook-forward.sh"))).isFile()).toBe(true);
    await installer.remove();

    const before = await readFile(settings);
    for (const bad of [join(dir, 'quo"te'), join(dir, "dol$lar"), join(dir, "back`tick"), join(dir, "back\\slash"), join(dir, "new\nline"), "relative/support"]) {
      const refused = installerFor(settings, bad);
      expect((await rejection(refused.install())).message, JSON.stringify(bad)).toBeTruthy();
      await expect(refused.plan()).rejects.toThrow();
      expect((await readFile(settings)).equals(before), JSON.stringify(bad)).toBe(true);
    }
    expect((await readdir(dir)).sort()).toEqual(["Application Support", "settings.json", "settings.json.lobby-backup"]);
  });
});

describe.skipIf(process.platform === "win32")("properties over generated hook files", () => {
  const OTHER_EVENTS = ["PreToolUse", "SubagentStart", "PostToolBatch"];
  const noProto = (key: string) => key !== "__proto__";

  const command = fc.oneof(
    fc.string(),
    fc.constantFrom(
      "hook-forward",
      '/bin/sh "/x/hook-forward.sh" cursor',
      '/bin/sh "/x/hook-forward.sh" claude-code --extra',
      'hook-forward.sh" codex',
      "hook-forward.sh claude-code",
    ),
    fc.string().map((s) => `${s} hook-forward ${s}`),
  ).filter((c) => !c.endsWith(SUFFIX));

  const handler = fc.oneof(
    { weight: 5, arbitrary: fc.record({
      type: fc.oneof(fc.constantFrom("command", "http", "prompt"), fc.string()),
      command,
      timeout: fc.oneof(fc.constant("<scrubbed>"), fc.jsonValue({ maxDepth: 1 })),
      async: fc.oneof(fc.constant("<scrubbed>"), fc.jsonValue({ maxDepth: 1 })),
    }, { requiredKeys: [] }) },
    { weight: 1, arbitrary: fc.oneof(fc.constant(null), fc.string(), fc.integer(), fc.array(fc.string(), { maxLength: 2 })) },
  );

  const group = fc.record({
    matcher: fc.oneof(fc.constant("*"), fc.string()),
    hooks: fc.array(handler, { maxLength: 3 }),
  }, { requiredKeys: ["hooks"] });

  const eventName = fc.oneof(fc.constantFrom(...EVENTS, ...OTHER_EVENTS), fc.string().filter(noProto));
  const hooks = fc.dictionary(eventName, fc.array(group, { maxLength: 3 }), { maxKeys: 8 });
  const unrelated = fc.dictionary(
    fc.string().filter((key) => key !== "hooks" && noProto(key)),
    fc.jsonValue({ maxDepth: 2 }),
    { maxKeys: 4 },
  );
  const settingsObject = fc.tuple(unrelated, fc.option(hooks, { nil: undefined }))
    .map(([others, h]) => (h === undefined ? others : { ...others, hooks: h }))
    .filter((obj) => !JSON.stringify(obj).includes('"__proto__"'));

  // Each run gets its own folder: the backup is first-time-only.
  async function withFile(obj: Json, run: (file: string, support: string, bytes: Buffer) => Promise<void>): Promise<void> {
    const fresh = await mkdtemp(join(tmpdir(), "lobby-hooks-prop-"));
    try {
      const file = join(fresh, "settings.json");
      await writeFile(file, JSON.stringify(obj));
      await run(file, join(fresh, "support"), await readFile(file));
    } finally {
      await rm(fresh, { recursive: true, force: true });
    }
  }

  it("remove after install is deep-equal to the input", async () => {
    await fc.assert(fc.asyncProperty(settingsObject, (obj) => withFile(obj, async (file, support, bytes) => {
      const baseline = JSON.parse(bytes.toString("utf8")) as unknown;
      const installer = installerFor(file, support);
      await installer.install();
      await installer.remove();
      expect(JSON.parse(await readFile(file, "utf8"))).toEqual(baseline);
    })));
  }, 60_000);

  it("install is idempotent", async () => {
    await fc.assert(fc.asyncProperty(settingsObject, (obj) => withFile(obj, async (file, support) => {
      const installer = installerFor(file, support);
      await installer.install();
      const first = await readFile(file);
      await installer.install();
      expect((await readFile(file)).equals(first)).toBe(true);
    })));
  }, 60_000);

  it("remove on a file Lobby never touched changes nothing", async () => {
    await fc.assert(fc.asyncProperty(settingsObject, (obj) => withFile(obj, async (file, support, bytes) => {
      await installerFor(file, support).remove();
      expect((await readFile(file)).equals(bytes)).toBe(true);
    })));
  }, 60_000);
});

describe("hookInstaller on Windows", () => {
  const windowsInstaller = () => hookInstaller({ target: claudeCodeTarget(settings), supportDir, platform: "win32" });

  it("each hook starts powershell.exe on hook-forward.ps1, its folder written with forward slashes", () => {
    const made = forwarderFor("C:\\Users\\someone\\AppData\\Roaming\\Lobby", "claude-code", "win32");
    expect(made.name).toBe("hook-forward.ps1");
    expect(made.command).toBe('powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "C:/Users/someone/AppData/Roaming/Lobby/hook-forward.ps1" claude-code');
    expect(forwarderFor("/x", "claude-code", "linux").command).toBe('/bin/sh "/x/hook-forward.sh" claude-code');
  });

  it("installs the PowerShell forwarder byte for byte as resources/hook-forward.ps1, and every entry names it", async () => {
    await useFixture();
    await windowsInstaller().install();
    expect((await readFile(join(supportDir, "hook-forward.ps1"))).equals(await readFile(SCRIPT_WINDOWS))).toBe(true);
    const hooks = (await parsed()).hooks as Json;
    for (const event of EVENTS) {
      const ours = (hooks[event] as Json[]).flatMap((g) => g.hooks as Json[]).filter((h) => String(h.command).endsWith('hook-forward.ps1" claude-code'));
      expect(ours, event).toHaveLength(1);
      expect(ours[0]).toMatchObject({ type: "command", timeout: 2, async: true });
    }
    expect(await windowsInstaller().isInstalled()).toBe(true);
  });

  it("remove takes out a Windows entry and a POSIX one alike, and leaves the person's own hooks", async () => {
    const before = await useFixture();
    await windowsInstaller().install();
    await windowsInstaller().remove();
    expect(await parsed()).toEqual(JSON.parse(before.toString("utf8")));
  });

  it("a folder holding a quote or a dollar sign is refused, as on macOS", async () => {
    const bad = hookInstaller({ target: claudeCodeTarget(settings), supportDir: "C:\\Users\\a$b\\Lobby", platform: "win32" });
    await expect(bad.plan()).rejects.toThrow(/quote, backquote, dollar sign/);
  });
});

describe("codexTarget and cursorTarget", () => {
  it("Codex: Claude Code's nesting, six events, no matcher", () => {
    const t = codexTarget("/x/hooks.json");
    expect(t).toMatchObject({ harness: "codex", filePath: "/x/hooks.json" });
    expect(t.format).toBeUndefined();
    expect(t.events.map((e) => e.name)).toEqual(["SessionStart", "UserPromptSubmit", "PermissionRequest", "PostToolUse", "Stop", "SessionEnd"]);
    expect(t.events.every((e) => e.matcher === undefined)).toBe(true);
  });

  it("Cursor: the flat shape, and no event whose answer decides anything", () => {
    const t = cursorTarget("/x/hooks.json");
    expect(t).toMatchObject({ harness: "cursor", format: "flat" });
    expect(t.events.map((e) => e.name)).toEqual(["sessionStart", "postToolUse", "postToolUseFailure", "stop", "sessionEnd"]);
    for (const deciding of ["beforeSubmitPrompt", "preToolUse", "beforeShellExecution", "beforeMCPExecution", "beforeReadFile"]) {
      expect(t.events.map((e) => e.name)).not.toContain(deciding);
    }
  });
});

describe.skipIf(process.platform === "win32")("hookInstaller on the Codex target", () => {
  function codex() {
    return hookInstaller({ target: codexTarget(settings), supportDir });
  }

  it("adds one nested, async entry per event naming the codex forwarder, and remove leaves an empty object", async () => {
    await codex().install();
    const root = await parsed();
    const hooks = root.hooks as Json;
    expect(Object.keys(hooks)).toEqual(codexTarget(settings).events.map((e) => e.name));
    for (const groups of Object.values(hooks)) {
      expect(groups).toEqual([{ hooks: [{ type: "command", command: `/bin/sh "${join(supportDir, "hook-forward.sh")}" codex`, timeout: 2, async: true }] }]);
    }
    expect(await codex().isInstalled()).toBe(true);
    await codex().remove();
    expect(await parsed()).toEqual({});
    expect(await codex().isInstalled()).toBe(false);
  });

  it("leaves Claude Code's entries alone in a file that holds both", async () => {
    await useFixture();
    await installerFor().install();
    await codex().install();
    await codex().remove();
    expect(await installerFor().isInstalled()).toBe(true);
  });
});

describe.skipIf(process.platform === "win32")("hookInstaller on the Cursor target", () => {
  const CURSOR_FIXTURE = fileURLToPath(new URL("../../../test/fixtures/cursor/hooks-with-hooks.json", import.meta.url));
  const CURSOR_SUFFIX = 'hook-forward.sh" cursor';
  function cursor() {
    return hookInstaller({ target: cursorTarget(settings), supportDir });
  }

  it("missing file: install creates version 1 with one flat entry per event, remove leaves version 1 alone", async () => {
    await cursor().install();
    const root = await parsed();
    expect(root.version).toBe(1);
    const hooks = root.hooks as Json;
    expect(Object.keys(hooks)).toEqual(cursorTarget(settings).events.map((e) => e.name));
    for (const entries of Object.values(hooks)) {
      expect(entries).toEqual([{ command: `/bin/sh "${join(supportDir, "hook-forward.sh")}" cursor`, timeout: 2 }]);
    }
    expect(await cursor().isInstalled()).toBe(true);
    await cursor().remove();
    expect(await parsed()).toEqual({ version: 1 });
  });

  it("on a person's file: keeps every entry, adds beside them, and install then remove is deep-equal to it", async () => {
    await copyFile(CURSOR_FIXTURE, settings);
    const before = await parsed();
    await cursor().install();
    await cursor().install();
    const hooks = (await parsed()).hooks as Record<string, Json[]>;
    expect(hooks.stop).toHaveLength(2);
    expect(hooks.stop[0]).toEqual((before.hooks as Record<string, Json[]>).stop[0]);
    expect(hooks.stop.filter((h) => (h.command as string).endsWith(CURSOR_SUFFIX))).toHaveLength(1);
    expect(hooks.beforeSubmitPrompt).toEqual((before.hooks as Record<string, Json[]>).beforeSubmitPrompt);
    expect(await readFile(`${settings}.lobby-backup`)).toEqual(await readFile(CURSOR_FIXTURE));
    await cursor().remove();
    expect(await parsed()).toEqual(before);
  });

  it("a file with no version key gets none: install then remove gives back each shape as it was", async () => {
    for (const before of [{ hooks: { stop: [{ command: "x" }] } }, {}, { hooks: {} }]) {
      await writeFile(settings, JSON.stringify(before));
      await rm(`${settings}.lobby-backup`, { force: true });
      await cursor().install();
      expect(await cursor().isInstalled()).toBe(true);
      await cursor().remove();
      expect(await parsed()).toEqual(before);
    }
  });

  it("refuses a version it does not know and writes nothing", async () => {
    await writeFile(settings, '{"version":2,"hooks":{}}\n');
    expect((await rejection(cursor().install())).message).toContain("version");
    expect(await readFile(settings, "utf8")).toBe('{"version":2,"hooks":{}}\n');
  });

  it("plan names the file and the events, and says nothing of async", async () => {
    const plan = await cursor().plan();
    expect(plan.split("\n")[0]).toBe(`Lobby will add one hook to each of these events in ${settings}:`);
    expect(plan).toContain("  sessionStart");
    expect(plan).not.toContain("async");
  });
});
