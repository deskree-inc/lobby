import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const LOBBY = fileURLToPath(new URL("..", import.meta.url));
const SCRIPT = fileURLToPath(new URL("../scripts/library-types.mjs", import.meta.url));
const COMMITTED = fileURLToPath(new URL("../../../templates/microapp/lobby.d.ts", import.meta.url));
const LIBRARY = fileURLToPath(new URL("../src/shared/library.ts", import.meta.url));
const PRELOAD = fileURLToPath(new URL("../src/preload/lobby.ts", import.meta.url));

// The same compiler the script runs: typescript's own bin.tsc, never its JS API.
const require = createRequire(import.meta.url);
const TS_PKG = require.resolve("typescript/package.json");
const TSC = join(dirname(TS_PKG), (JSON.parse(readFileSync(TS_PKG, "utf8")) as { bin: { tsc: string } }).bin.tsc);

interface Run { code: number | null; output: string }

function run(args: string[], cwd: string): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk: Buffer) => { output += chunk.toString("utf8"); });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, output }));
  });
}

it("lobby.d.ts is what library-types.mjs writes today", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lobby-types-"));
  try {
    const out = join(dir, "lobby.d.ts");
    const result = await run([SCRIPT, out], dir);
    expect(result.code, result.output).toBe(0);
    expect((await readFile(out)).equals(await readFile(COMMITTED))).toBe(true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);

it("shared/library.ts holds no value, only types", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lobby-types-"));
  try {
    const result = await run([TSC, "--ignoreConfig", "--target", "ES2023", "--module", "ESNext",
      "--moduleResolution", "bundler", "--outDir", dir, LIBRARY], LOBBY);
    expect(result.code, result.output).toBe(0);
    expect((await readFile(join(dir, "library.js"), "utf8")).trim()).toBe("export {};");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);

it("the preload's window.lobby object satisfies LobbyLibrary", async () => {
  const preload = await readFile(PRELOAD, "utf8");
  expect(preload).toMatch(/^import type \{[^}]*\bLobbyLibrary\b[^}]*\} from "\.\.\/shared\/library";$/m);
  expect(preload).toContain("satisfies LobbyLibrary");
  const result = await run([TSC, "--noEmit", "-p", "tsconfig.json"], LOBBY);
  expect(result.code, result.output).toBe(0);
}, 120_000);
