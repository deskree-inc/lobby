import { expect, it } from "vitest";
import { commandEnvNames, endTree } from "./platform";

it("macOS and Linux end a command's process group; Windows ends its tree with taskkill", () => {
  const killed: [number, string][] = [];
  const ran: [string, string[]][] = [];
  const kill = (pid: number, signal: NodeJS.Signals) => { killed.push([pid, signal]); };
  const run = (file: string, args: string[]) => { ran.push([file, args]); };
  endTree(4242, "darwin", kill, run);
  endTree(4243, "linux", kill, run);
  endTree(4244, "win32", kill, run);
  expect(killed).toEqual([[-4242, "SIGKILL"], [-4243, "SIGKILL"]]);
  expect(ran).toEqual([["taskkill", ["/pid", "4244", "/T", "/F"]]]);
});

it("a group already gone, or a pid of 0 or 1, is no error and signals nothing", () => {
  const ran: string[] = [];
  expect(() => endTree(4242, "linux", () => { throw new Error("ESRCH"); })).not.toThrow();
  endTree(1, "linux", () => { ran.push("kill"); });
  endTree(0, "win32", () => undefined, () => { ran.push("taskkill"); });
  expect(ran).toEqual([]);
});

it("a command keeps HOME, PATH, USER and LANG, and on Windows also what its programs need to start", () => {
  expect(commandEnvNames("darwin")).toEqual(["HOME", "PATH", "USER", "LANG"]);
  expect(commandEnvNames("linux")).toEqual(["HOME", "PATH", "USER", "LANG"]);
  expect(commandEnvNames("win32")).toEqual(expect.arrayContaining(["HOME", "PATH", "SystemRoot", "PATHEXT", "USERPROFILE", "TEMP"]));
});
