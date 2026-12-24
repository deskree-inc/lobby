// lobby-desk, the program that reads and moves the mouse and keyboard (ADR 0095, native/desk). One line a word, both
// ways. It runs in one of two ways: "watch" on the computer whose mouse and keyboard they are, "play" on one they move.
// A program of its own, so that if it or Lobby stops, the system gives the mouse and keyboard back at once; it also
// lets go by itself when Lobby has said nothing for three seconds.
import { spawn } from "node:child_process";
import { isKey } from "./keys";
import { isSide, type Side } from "./layout";
import { lineReader } from "./wire";

export type InputEvent =
  | { t: "ready" }
  | { t: "needs-access" }                                      // the system has not allowed it yet; ready follows once it has
  | { t: "hit"; side: Side; at: number }
  | { t: "m"; x: number; y: number }
  | { t: "b"; n: number; d: boolean }
  | { t: "w"; x: number; y: number }
  | { t: "k"; c: number; s: 0 | 1 | 2 }
  | { t: "let-go" }                                            // it gave the mouse and keyboard back by itself
  | { t: "keep"; token: string }                                 // Wayland's own yes, given back at the next start
  | { t: "failed"; reason: string };
export interface InputProgram { write(line: string): void; stop(): void }
export type StartInput = (mode: "watch" | "play", token: string, onEvent: (e: InputEvent) => void, onExit: () => void) => InputProgram;

export const isToken = (v: unknown): v is string => typeof v === "string" && /^[\w.:-]{1,200}$/u.test(v);

export function readInput(line: string): InputEvent | undefined {
  const [word, ...rest] = line.trim().split(" ");
  const nums = rest.map(Number);
  const whole = nums.every((n) => Number.isInteger(n) && Math.abs(n) <= 100_000);
  switch (word) {
    case "ready": case "needs-access": case "let-go": return { t: word };
    case "hit": return isSide(rest[0]) && nums[1] >= 0 && nums[1] <= 1 ? { t: "hit", side: rest[0], at: nums[1] } : undefined;
    case "m": case "w": return whole && nums.length === 2 ? { t: word, x: nums[0], y: nums[1] } : undefined;
    case "b": return whole && nums[0] >= 1 && nums[0] <= 5 && (nums[1] === 0 || nums[1] === 1) ? { t: "b", n: nums[0], d: nums[1] === 1 } : undefined;
    case "k": return isKey(nums[0]) && (nums[1] === 0 || nums[1] === 1 || nums[1] === 2) ? { t: "k", c: nums[0], s: nums[1] } : undefined;
    case "keep": return isToken(rest[0]) ? { t: "keep", token: rest[0] } : undefined;
    case "failed": return { t: "failed", reason: rest.join(" ").slice(0, 200) };
    default: return undefined;
  }
}

const ALIVE_MS = 1000;

export function startInputProgram(program: string, env: NodeJS.ProcessEnv, extra: (mode: "watch" | "play") => string[]): StartInput {
  return (mode, token, onEvent, onExit) => {
    const child = spawn(program, [mode, ...extra(mode)], { stdio: ["pipe", "pipe", "ignore"], env: { ...env, LOBBY_DESK_TOKEN: token }, windowsHide: true });
    let over = false;
    const gone = () => {
      if (over) return;
      over = true;
      clearInterval(alive);
      onExit();
    };
    const write = (line: string) => { if (!over && child.stdin.writable) child.stdin.write(`${line}\n`); };
    const alive = setInterval(() => write("alive"), ALIVE_MS);
    const read = lineReader((line) => { const e = readInput(line); if (e && !over) onEvent(e); });
    child.stdout.on("data", (chunk: Buffer) => { if (!read(chunk)) child.kill(); });
    child.stdin.on("error", () => undefined);
    child.once("exit", gone);
    child.once("error", gone);
    // Closing its input is how it is told to stop: it lets go of every key first. Killed if it does not.
    return { write, stop: () => {
      if (over) return;
      clearInterval(alive);
      child.stdin.end();
      setTimeout(() => { if (!over) child.kill(); }, 1000).unref();
    } };
  };
}
