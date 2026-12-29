import { describe, expect, it } from "vitest";
import { windowsCommand } from "./windows-command";

const GIT = "C:\\Program Files\\Git\\cmd\\git.exe";
const GH = "C:\\Program Files\\GitHub CLI\\gh.exe";
const both = { git: async () => GIT, gh: async () => GH };
const none = { git: async () => null, gh: async () => null };

describe("git and gh in a command, on Windows", () => {
  it("each way a microapp names one becomes the installed program's full path, with its arguments as they were", async () => {
    const args = ["-C", "C:\\Users\\someone\\orbit", "log", "--format=%x1e%H", "a b"];
    for (const start of [["/usr/bin/git"], ["git"], ["/usr/bin/env", "git"]]) expect(await windowsCommand([...start, ...args], {}, both)).toEqual({ argv: [GIT, ...args] });
    for (const start of [["/usr/bin/env", "gh"], ["gh"]]) expect(await windowsCommand([...start, "pr", "list"], {}, both)).toEqual({ argv: [GH, "pr", "list"] });
  });

  it("any other command is left as it is: a find or a sort there is another program", async () => {
    for (const argv of [["/usr/bin/find", "x"], ["/usr/bin/sort"], ["/usr/bin/env", "node", "x"], ["/usr/bin/env", "A=1", "gh"], ["/usr/bin/env"], [GIT, "status"],
      ["C:\\other\\git.exe"], ["/usr/bin/env", "-S", "gh"], ["git.exe"]]) expect(await windowsCommand(argv, {}, both)).toEqual({ argv });
  });

  it("one that isn't installed is said by name, in Lobby's words", async () => {
    expect(await windowsCommand(["/usr/bin/git", "status"], {}, none)).toEqual({ missing: "Git is not installed on this computer, or Lobby could not find it." });
    expect(await windowsCommand(["/usr/bin/env", "gh", "api"], {}, none)).toEqual({ missing: "GitHub's gh is not installed on this computer, or Lobby could not find it." });
  });
});
