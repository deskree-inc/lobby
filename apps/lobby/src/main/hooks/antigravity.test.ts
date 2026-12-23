import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseJsonc } from "../connector/jsonc";
import { antigravityInstaller } from "./antigravity";

let root: string;
let file: string; // in a folder that does not exist yet
let supportDir: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lobby-antigravity-"));
  file = join(root, "config", "hooks.json");
  supportDir = join(root, "support");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const make = (support = supportDir) => antigravityInstaller({ file, supportDir: support });
const parsed = async () => parseJsonc(await readFile(file, "utf8")).value as Record<string, unknown>;
async function given(text: string): Promise<void> {
  await mkdir(join(root, "config"), { recursive: true });
  await writeFile(file, text);
}

// The POSIX forwarder's command: a Windows folder (backslashes) is refused in it.
describe.skipIf(process.platform === "win32")("the Antigravity hook installer", () => {
  it("with no file, install writes one hook named lobby on the three events, 0600, and the script; remove leaves {}", async () => {
    const lobby = make();
    expect(await lobby.isInstalled()).toBe(false);
    await lobby.install();
    const handler = { type: "command", command: `/bin/sh "${join(supportDir, "hook-forward.sh")}" antigravity`, timeout: 2 };
    expect(await parsed()).toEqual({ lobby: { SessionStart: [handler], PreInvocation: [handler], Stop: [handler] } });
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await stat(join(supportDir, "hook-forward.sh"))).mode & 0o100).toBe(0o100);
    expect(await lobby.isInstalled()).toBe(true);
    expect(existsSync(`${file}.lobby-backup`)).toBe(false);
    await lobby.remove();
    expect(await parsed()).toEqual({});
    expect(await lobby.isInstalled()).toBe(false);
  });

  for (const [title, before] of [
    ["the person's own hooks and comments", '{\n  // mine\n  "notify": { "Stop": [{ "command": "say done" }], },\n}\n'],
    ["no bytes", ""],
    ["an empty object", "{}"],
  ]) {
    it(`a file with ${title} comes back byte for byte, after a backup, and install twice changes nothing more`, async () => {
      await given(before);
      const lobby = make();
      await lobby.install();
      const once = await readFile(file, "utf8");
      await lobby.install();
      expect(await readFile(file, "utf8")).toBe(once);
      expect(await readFile(`${file}.lobby-backup`, "utf8")).toBe(before);
      expect(await lobby.isInstalled()).toBe(true);
      await lobby.remove();
      expect(await readFile(file, "utf8")).toBe(before);
      await lobby.remove();
      expect(await readFile(file, "utf8")).toBe(before);
    });
  }

  it("a hook named lobby that is not Lobby's is refused by install and left by remove", async () => {
    const theirs = '{"lobby": {"Stop": [{"command": "echo mine"}]}}';
    await given(theirs);
    await expect(make().install()).rejects.toThrow("not Lobby's");
    await make().remove();
    expect(await readFile(file, "utf8")).toBe(theirs);
    expect(existsSync(supportDir)).toBe(false);
  });

  it("Lobby's hook switched off or cut down in Antigravity is not installed, connecting writes it again, and it can be removed", async () => {
    const lobby = make();
    await lobby.install();
    const whole = await parsed();
    const { Stop: _stop, ...cut } = whole.lobby as Record<string, unknown>;
    for (const changed of [{ enabled: false, ...whole.lobby as object }, cut]) {
      await writeFile(file, JSON.stringify({ lobby: changed }));
      expect(await lobby.isInstalled()).toBe(false);
      await lobby.install();
      expect(await parsed()).toEqual(whole);
    }
    await writeFile(file, JSON.stringify({ lobby: cut }));
    await lobby.remove();
    expect(await parsed()).toEqual({});
  });

  it("the person's own handlers inside the lobby hook stay when Lobby's are taken out, and are never written over", async () => {
    const lobby = make();
    await lobby.install();
    const whole = (await parsed()).lobby as Record<string, unknown[]>;
    const gate = [{ matcher: "run_command", hooks: [{ command: "./check.sh" }] }];
    const mine = { command: "say done" };
    const mixed = { ...whole, PreToolUse: gate, Stop: [...whole.Stop, mine] };
    await writeFile(file, JSON.stringify({ lobby: mixed, other: {} }));
    expect(await lobby.isInstalled()).toBe(true);
    await lobby.install();
    expect(await parsed()).toEqual({ lobby: mixed, other: {} });
    await lobby.remove();
    expect(await parsed()).toEqual({ lobby: { PreToolUse: gate, Stop: [mine] }, other: {} });

    const off = JSON.stringify({ lobby: { enabled: false, ...mixed } });
    await writeFile(file, off);
    await expect(lobby.install()).rejects.toThrow("hooks of your own");
    expect(await readFile(file, "utf8")).toBe(off);
    await lobby.remove();
    expect(await parsed()).toEqual({ lobby: { enabled: false, PreToolUse: gate, Stop: [mine] } });
  });

  it("a file that is not JSON, or names lobby twice, is never written, and the error holds nothing of it", async () => {
    for (const bad of ['{"secret": [', "[]", '{"lobby": {}, "lobby": {}}', "\uFEFF{}"]) {
      await given(bad);
      const error = await make().install().then(() => undefined, (e: Error) => e);
      expect(error?.message, bad).toContain(file);
      expect(error?.message).not.toContain("secret");
      expect(await readFile(file, "utf8")).toBe(bad);
    }
    expect(existsSync(supportDir)).toBe(false);
  });

  it("a support folder that would break out of the command's quotes is refused", async () => {
    await expect(make(join(root, 'a"b')).install()).rejects.toThrow("support folder");
    expect(existsSync(file)).toBe(false);
  });

  it("the plan names the file on its first line, the events, the command and the backup, and writes nothing", async () => {
    const plan = await make().plan();
    expect(plan.split("\n")[0]).toMatch(new RegExp(` in ${file}:$`));
    for (const part of ["SessionStart", "PreInvocation", "Stop", 'hook-forward.sh" antigravity', `${file}.lobby-backup`]) expect(plan).toContain(part);
    expect(existsSync(join(root, "config"))).toBe(false);
  });
});
