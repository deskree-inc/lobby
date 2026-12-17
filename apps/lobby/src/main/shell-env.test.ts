import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseShellEnv, readShellEnv, withShellEnv } from "./shell-env";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lobby-shell-env-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

// A stand-in login shell: `before` runs as the person's startup files would, then the script Lobby gives it.
function shell(before: string): string {
  const path = join(dir, "shell");
  writeFileSync(path, `#!/bin/sh\n${before}\nshift\nexec /bin/sh -c "$1"\n`);
  chmodSync(path, 0o755);
  return path;
}
const MARKED = (lines: string) => `whatever the rc printed\n__lobby_shell_env__\n${lines}\n`;

describe("parseShellEnv", () => {
  it("takes the names after the last marker line and nothing else", () => {
    expect(parseShellEnv(MARKED("PATH=/a:/b\nLANG=fr_FR.UTF-8\nSECRET=x\nNO_PROXY=a=b,c\nHTTPS_PROXY="))).toEqual({
      PATH: "/a:/b", LANG: "fr_FR.UTF-8", NO_PROXY: "a=b,c",
    });
  });

  it("gives nothing without the marker line", () => {
    expect(parseShellEnv("PATH=/a\nLANG=C\n")).toEqual({});
  });
});

describe("withShellEnv", () => {
  it("puts the shell's folders first, then Lobby's, then the usual ones, each once and only absolute", () => {
    const got = withShellEnv({ PATH: "/usr/bin:/bin" }, { PATH: "/home/me/.local/bin:/opt/homebrew/bin:relative:/usr/bin" }, "/home/me", "en-US");
    const path = got.PATH!.split(":");
    expect(path.slice(0, 4)).toEqual(["/home/me/.local/bin", "/opt/homebrew/bin", "/usr/bin", "/bin"]);
    expect(path).not.toContain("relative");
    expect(new Set(path).size).toBe(path.length);
    expect(path).toContain("/home/me/.claude/local");
  });

  it("keeps a name Lobby already has, adds the others, and makes LANG from the locale when neither has it", () => {
    expect(withShellEnv({ PATH: "/usr/bin", HTTPS_PROXY: "http://mine" }, { HTTPS_PROXY: "http://shell", NO_PROXY: "localhost" }, "/h", "de-DE"))
      .toMatchObject({ NO_PROXY: "localhost", LANG: "de_DE.UTF-8" });
    expect(withShellEnv({ HTTPS_PROXY: "http://mine" }, { HTTPS_PROXY: "http://shell" }, "/h", "en-US")).not.toHaveProperty("HTTPS_PROXY");
    expect(withShellEnv({}, { LANG: "ja_JP.UTF-8" }, "/h", "en-US").LANG).toBe("ja_JP.UTF-8");
    expect(withShellEnv({ LANG: "C" }, {}, "/h", "en-US")).not.toHaveProperty("LANG");
    expect(withShellEnv({}, { LC_ALL: "en_GB.UTF-8" }, "/h", "en-US")).not.toHaveProperty("LANG");
    expect(withShellEnv({}, {}, "/h", "und").LANG).toBe("en_US.UTF-8");
  });
});

describe("readShellEnv", () => {
  it("gets the names the shell sets, past what its startup files print, and never another variable", async () => {
    const sh = shell(`echo "Welcome back"\nexport PATH="${dir}/bin:$PATH" LANG=fr_FR.UTF-8 ANTHROPIC_API_KEY=not-for-lobby MY_TOKEN=nope`);
    const got = await readShellEnv(sh, { PATH: "/usr/bin:/bin", HOME: dir }, 5_000);
    expect(got.PATH?.startsWith(`${dir}/bin:`)).toBe(true);
    expect(got.LANG).toBe("fr_FR.UTF-8");
    expect(JSON.stringify(got)).not.toContain("not-for-lobby");
    expect(JSON.stringify(got)).not.toContain("nope");
  });

  it("a startup file that reads input gets none and goes on; one that never ends is ended at the limit", async () => {
    expect((await readShellEnv(shell("read answer"), { PATH: "/usr/bin:/bin", HOME: dir }, 5_000)).PATH).toBe("/usr/bin:/bin");
    const at = Date.now();
    expect(await readShellEnv(shell("sleep 30"), { PATH: "/usr/bin:/bin", HOME: dir }, 500)).toEqual({});
    expect(Date.now() - at).toBeLessThan(3_000);
  });

  it("a program the startup file leaves running in a group of its own, holding the output open, does not hold Lobby", async () => {
    const sh = shell(`/usr/bin/perl -e 'use POSIX; POSIX::setsid(); sleep 30' &\nexport LANG=fr_FR.UTF-8`);
    const at = Date.now();
    const got = await readShellEnv(sh, { PATH: "/usr/bin:/bin", HOME: dir }, 1_000);
    expect(Date.now() - at).toBeLessThan(3_000);
    expect(got.LANG).toBe("fr_FR.UTF-8");
  });

  it("no such shell, or one that fails, gives nothing", async () => {
    expect(await readShellEnv(join(dir, "missing"), { PATH: "/usr/bin:/bin" }, 1_000)).toEqual({});
    expect(await readShellEnv(shell("exit 3"), { PATH: "/usr/bin:/bin", HOME: dir }, 1_000)).toEqual({});
  });

  // macOS has zsh at /bin/zsh; a Linux machine may have none.
  it.skipIf(!existsSync("/bin/zsh"))("the real zsh, with a startup file that adds a folder to PATH", async () => {
    writeFileSync(join(dir, ".zshrc"), `export PATH="${dir}/tools:$PATH"\n`);
    const got = await readShellEnv("/bin/zsh", { PATH: "/usr/bin:/bin", HOME: dir, ZDOTDIR: dir }, 5_000);
    expect(got.PATH?.split(":")[0]).toBe(`${dir}/tools`);
  });
});
