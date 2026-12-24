// The real lobby-desk on the system it was built on (`pnpm --filter lobby build:desk`). It takes this computer's mouse
// and keyboard for a few seconds, so it runs where nobody sits: under Xvfb and on a build machine. On a Mac, or a
// Windows computer someone uses, only when LOBBY_DESK_INPUT=1 says so; there it needs Accessibility as Lobby does.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readInput, startInputProgram, type InputEvent } from "./input";

const program = join(__dirname, "../../../native/desk/build", process.platform === "win32" ? "lobby-desk.exe" : "lobby-desk");
const runs = existsSync(program) && (process.env.LOBBY_DESK_INPUT === "1"
  || (process.platform === "linux" && process.env.DISPLAY !== undefined && process.env.WAYLAND_DISPLAY === undefined && process.env.XAUTHORITY?.includes("xvfb") === true)
  || (process.platform === "win32" && process.env.CI === "true"));

const children: ChildProcess[] = [];
afterEach(() => { for (const c of children.splice(0)) c.kill(); });

function start(mode: "watch" | "play"): { said: InputEvent[]; write(line: string): void; child: ChildProcess } {
  const child = spawn(program, [mode], { stdio: ["pipe", "pipe", "inherit"] });
  children.push(child);
  const said: InputEvent[] = [];
  let held = "";
  child.stdout.on("data", (b: Buffer) => {
    const lines = (held + b.toString()).split("\n");
    held = lines.pop() ?? "";
    for (const l of lines) { const e = readInput(l); if (e) said.push(e); }
  });
  return { said, child, write: (line) => child.stdin.write(`${line}\n`) };
}

// Input as a mouse and keyboard would make it. On Windows the program does not follow what another of itself makes, so
// PowerShell makes it there; elsewhere a second one of it does.
interface Hands { toRightEdge(): void; push(): void; use(): void }
async function hands(): Promise<Hands> {
  if (process.platform !== "win32") {
    const other = start("play");
    await vi.waitFor(() => expect(other.said).toContainEqual({ t: "ready" }), 5000);
    return {
      toRightEdge: () => other.write("enter right 0.5"), push: () => { for (let i = 0; i < 5; i += 1) other.write("m 9 0"); },
      use: () => { for (const l of ["m 20 10", "k 4 1", "k 4 0", "b 1 1", "b 1 0", "w 0 120"]) other.write(l); },
    };
  }
  const shell = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "-"], { stdio: ["pipe", "pipe", "inherit"] });
  children.push(shell);
  let out = "";
  shell.stdout.on("data", (b: Buffer) => { out += b.toString(); });
  shell.stdin.write(`Add-Type -Namespace W -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern void mouse_event(uint f, int x, int y, int d, IntPtr e); [DllImport("user32.dll")] public static extern void keybd_event(byte v, byte s, uint f, IntPtr e); [DllImport("user32.dll")] public static extern int GetSystemMetrics(int i); [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);'\n"made"\n`);
  await vi.waitFor(() => expect(out).toContain("made"), 30_000);
  const z = "[IntPtr]::Zero";
  return {
    toRightEdge: () => shell.stdin.write("[void][W.U]::SetCursorPos([W.U]::GetSystemMetrics(0) - 3, [W.U]::GetSystemMetrics(1) / 2)\n"),
    push: () => shell.stdin.write(`1..5 | % { [W.U]::mouse_event(1, 9, 0, 0, ${z}); Start-Sleep -Milliseconds 20 }\n`),
    use: () => shell.stdin.write(`[W.U]::mouse_event(1, 20, 10, 0, ${z}); [W.U]::keybd_event(65, 30, 0, ${z}); [W.U]::keybd_event(65, 30, 2, ${z}); [W.U]::mouse_event(2, 0, 0, 0, ${z}); [W.U]::mouse_event(4, 0, 0, 0, ${z}); [W.U]::mouse_event(0x800, 0, 0, 120, ${z})\n`),
  };
}

describe.skipIf(!runs)("lobby-desk", { timeout: 60_000 }, () => {
  it("gives the mouse and keyboard back when Lobby goes quiet", async () => {
    const watch = start("watch");
    await vi.waitFor(() => expect(watch.said).toContainEqual({ t: "ready" }), 5000);
    const person = await hands();
    person.toRightEdge();
    await new Promise((r) => setTimeout(r, 500));
    person.push();
    await new Promise((r) => setTimeout(r, 500));
    expect(watch.said.filter((e) => e.t !== "ready")).toEqual([]);     // no side is open yet: it says nothing at all
    person.use();
    await new Promise((r) => setTimeout(r, 300));
    expect(watch.said.filter((e) => e.t !== "ready")).toEqual([]);     // nor what is typed on this computer
    watch.write("open right");
    person.toRightEdge();
    await new Promise((r) => setTimeout(r, 300));
    person.push();
    await vi.waitFor(() => expect(watch.said).toContainEqual({ t: "hit", side: "right", at: expect.closeTo(0.5, 1) as number }), 5000);

    watch.write("grab");
    await new Promise((r) => setTimeout(r, 500));
    person.use();
    await vi.waitFor(() => {
      expect(watch.said.some((e) => e.t === "m" && e.x > 0 && e.y > 0)).toBe(true);
      for (const e of [{ t: "k", c: 4, s: 1 }, { t: "k", c: 4, s: 0 }, { t: "b", n: 1, d: true }, { t: "b", n: 1, d: false }, { t: "w", x: 0, y: 120 }]) expect(watch.said).toContainEqual(e);
    }, 2000);
    await vi.waitFor(() => expect(watch.said.at(-1)).toEqual({ t: "let-go" }), 6000);
    watch.write("open none");                                        // it is back at the right edge, where a move right is a push
    await new Promise((r) => setTimeout(r, 200));
    const before = watch.said.length;
    person.use();
    await new Promise((r) => setTimeout(r, 300));
    expect(watch.said.length).toBe(before);
  });

  it("brings the pointer in, says when it pushes against a side, and ends with its pipe", async () => {
    const said: InputEvent[] = [];
    let ended = false;
    const play = startInputProgram(program, process.env, () => [])("play", "", (e) => said.push(e), () => { ended = true; });
    await vi.waitFor(() => expect(said).toContainEqual({ t: "ready" }), 5000);
    play.write("enter left 0.25");
    await new Promise((r) => setTimeout(r, 500));                   // just in: the way in is not a push
    play.write("m 40 0");
    await new Promise((r) => setTimeout(r, 200));
    expect(said).toHaveLength(1);
    for (let i = 0; i < 12; i += 1) play.write("m -9 0");
    await vi.waitFor(() => expect(said).toContainEqual({ t: "hit", side: "left", at: expect.closeTo(0.25, 1) as number }), 5000);
    play.stop();
    await vi.waitFor(() => expect(ended).toBe(true), 3000);
  });
});
