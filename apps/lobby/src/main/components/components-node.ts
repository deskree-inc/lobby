// The parts of components (ADR 0070) that touch this Mac: taking files out of a package, checking them, copying
// Lobby's program beside the library, and removing a component's folder. Kept apart from components.ts so its rules
// can be tested with stand-ins.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, statSync } from "node:fs";
import { chmod, copyFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

// The named entries of a zip archive, into dir without their folders, by macOS's own unzip. No other entry is taken.
export function unpack(archive: string, entries: string[], dir: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile("/usr/bin/unzip", ["-q", "-o", "-j", archive, ...entries, "-d", dir], { env: {} }, (err) => (err ? reject(err) : resolve()));
  });
}

export function sha256(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(path).on("data", (d) => hash.update(d)).on("error", reject).on("end", () => resolve(hash.digest("hex")));
  });
}

export function sizeOf(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return -1;
  }
}

// Lobby's own program, copied beside the library only when the copy there differs, and made executable.
export async function copyProgram(from: string, to: string): Promise<void> {
  const mine = await readFile(from);
  const there = await readFile(to).catch(() => undefined);
  if (there !== undefined && there.equals(mine)) return;
  await mkdir(dirname(to), { recursive: true });
  await copyFile(from, `${to}.part`);
  await chmod(`${to}.part`, 0o755);
  await rename(`${to}.part`, to);
}

export const mark = (path: string): Promise<void> => writeFile(path, "");
export const removeAll = (path: string): Promise<void> => rm(path, { recursive: true, force: true });
export async function move(from: string, to: string): Promise<void> {
  await mkdir(dirname(to), { recursive: true });
  await rename(from, to);
}
