// A file's POSIX permission bits, checked where they exist. Windows keeps no such bits (every file reads 0o666 or
// 0o444): a file there is private by the ACL of the person's own profile folder, where Lobby keeps its files (ADR 0070).
import { expect } from "vitest";

export function expectMode(stats: { mode: number }, mode: number): void {
  if (process.platform === "win32") return;
  expect(stats.mode & 0o777).toBe(mode);
}
