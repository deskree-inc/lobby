// The parts of speech to text that touch this Mac (ADR 0090): fetching a model file and checking it, and starting
// native/speech's program. Kept apart from speech.ts so that file's rules are tested with stand-ins.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import type { SpeechProcess } from "./speech";

// One file over https, written beside its place and moved there only when its size and SHA-256 are the ones expected.
// A file that is longer than expected is given up as soon as it is, so a wrong answer never fills the disk.
export async function downloadChecked(url: string, dest: string, expect: { bytes: number; sha256: string }, onBytes: (n: number) => void,
  get: typeof fetch = fetch): Promise<void> {
  if (!url.startsWith("https://")) throw new Error("not https");
  await mkdir(dirname(dest), { recursive: true });
  const part = `${dest}.part`;
  const res = await get(url, { redirect: "follow" });
  if (!res.ok || res.body === null || !res.url.startsWith("https://")) throw new Error("not fetched");
  const hash = createHash("sha256");
  const out = createWriteStream(part);
  // A full disk or a folder it cannot write to fails the download, rather than crashing main or waiting for ever.
  let failed: ((e: unknown) => void) | undefined;
  const broke = new Promise<never>((_, reject) => { failed = reject; });
  broke.catch(() => undefined);
  out.once("error", (e) => failed?.(e));
  let bytes = 0;
  try {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > expect.bytes) { await reader.cancel().catch(() => undefined); throw new Error("too long"); }
      hash.update(value);
      if (!out.write(value)) await Promise.race([new Promise<void>((resolve) => out.once("drain", () => resolve())), broke]);
      onBytes(bytes);
    }
    await Promise.race([new Promise<void>((resolve, reject) => {
      // The last bytes may not fit: end calls back with that error, before the stream says so itself.
      out.end((e?: Error | null) => { if (e) reject(e); else resolve(); });
    }), broke]);
    if (bytes !== expect.bytes || hash.digest("hex") !== expect.sha256) throw new Error("not the file expected");
    await rename(part, dest);
  } catch (e) {
    out.destroy();
    await rm(part, { force: true });
    throw e;
  }
}

// lobby-speech, with nothing of Lobby's environment but the folder it runs in: it needs none of it.
export function startSpeechProcess(program: string, args: string[]): SpeechProcess {
  const child = spawn(program, args, { stdio: ["pipe", "pipe", "ignore"], env: {} });
  child.stdin.on("error", () => undefined);
  const lines = createInterface({ input: child.stdout });
  let exited = false;
  const onExit: (() => void)[] = [];
  const gone = (): void => {
    if (exited) return;
    exited = true;
    for (const cb of onExit) cb();
  };
  child.once("exit", gone);
  child.once("error", gone);
  return {
    write: (data) => { if (!exited && child.stdin.writable) child.stdin.write(data); },
    onLine: (cb) => { lines.on("line", cb); },
    onExit: (cb) => { if (exited) cb(); else onExit.push(cb); },
    kill: () => { child.kill(); },
  };
}
