import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { checkFolder } from "../src/main/microapps/check";

const LOBBY = fileURLToPath(new URL("..", import.meta.url));
const TOOL = join(LOBBY, "out", "cli", "lobby.mjs");
const SOURCE = join(LOBBY, "src", "cli", "lobby.ts");
const TEMPLATE = join(LOBBY, "..", "..", "templates", "microapp");
const BUILDS = join(LOBBY, "test", "fixtures", "microapps", "builds-at-import");
const LIMITS = { maxFiles: 2000, maxBytes: 50 * 1024 * 1024 };

// The build:cli build, run with Vite's own bin from devDependencies.
const require = createRequire(import.meta.url);
const VITE_PKG = require.resolve("vite/package.json");
const VITE = join(dirname(VITE_PKG), (JSON.parse(readFileSync(VITE_PKG, "utf8")) as { bin: { vite: string } }).bin.vite);

interface Run { code: number | null; stdout: string; stderr: string }

function run(args: string[], cwd = LOBBY): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

const lobby = (...args: string[]) => run([TOOL, ...args]);
const lines = (text: string) => text.trimEnd().split("\n");

beforeAll(async () => {
  const result = await run([VITE, "build", "--config", "vite.cli.config.ts", "--logLevel", "warn"]);
  expect(result.code, result.stdout + result.stderr).toBe(0);
}, 60_000);

let tmp: string;

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "lobby-cli-"));
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

it("create makes a folder that check says is ok", async () => {
  const app = join(tmp, "app");
  const made = await lobby("create", app, "--id", "my-notes", "--name", "My notes");
  expect(made.code, made.stderr).toBe(0);
  expect((await readdir(app)).sort()).toEqual(["lobby.d.ts", "lobby.json", "page.html", "page.js"]);
  expect(JSON.parse(await readFile(join(app, "lobby.json"), "utf8"))).toMatchObject({ id: "my-notes", name: "My notes" });

  const checked = await lobby("check", app);
  expect(checked.code, checked.stdout).toBe(0);
  expect(lines(checked.stdout).at(-1)).toBe("ok");
});

it("create into a folder that exists writes nothing and exits 2", async () => {
  const app = join(tmp, "app");
  await mkdir(app);
  await writeFile(join(app, "mine.txt"), "the person's own file");
  const result = await lobby("create", app, "--id", "other", "--name", "Other");
  expect(result.code).toBe(2);
  expect(result.stdout).toBe("");
  expect(await readdir(app)).toEqual(["mine.txt"]);
  expect(await readFile(join(app, "mine.txt"), "utf8")).toBe("the person's own file");
});

it("create with the id Bad.Id writes nothing", async () => {
  const result = await lobby("create", join(tmp, "bad"), "--id", "Bad.Id", "--name", "X");
  expect(result.code).toBe(2);
  expect(result.stdout).toBe("");
  expect(await readdir(tmp)).toEqual([]);
});

it("check of builds-at-import exits 0 and prints the build-files warning", async () => {
  const result = await lobby("check", BUILDS);
  expect(result.code, result.stdout).toBe(0);
  const out = lines(result.stdout);
  expect(out.some((line) => line.startsWith("warning build-files: "))).toBe(true);
  expect(out.at(-1)).toBe("ok");
  expect(existsSync(join(BUILDS, "install-ran.marker"))).toBe(false);
});

it("check of a folder with a link leading outside exits 1", async () => {
  const app = join(tmp, "app");
  expect((await lobby("create", app, "--id", "linked", "--name", "Linked")).code).toBe(0);
  await mkdir(join(tmp, "outside"));
  await symlink(join(tmp, "outside"), join(app, "out"));
  const result = await lobby("check", app);
  expect(result.code).toBe(1);
  const out = lines(result.stdout);
  expect(out.some((line) => line.startsWith("error link-outside: "))).toBe(true);
  expect(out.at(-1)).toBe("not ok");
});

it("check --json prints the CheckReport", async () => {
  const result = await lobby("check", BUILDS, "--json");
  expect(result.code).toBe(0);
  expect(result.stdout.endsWith("}\n")).toBe(true);
  expect(JSON.parse(result.stdout)).toEqual(await checkFolder(BUILDS, LIMITS));
});

it("the built tool requires nothing named electron", async () => {
  const built = await readFile(TOOL, "utf8");
  const patterns = [
    /\bfrom\s*["']([^"']+)["']/g,
    /\bimport\s*["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /require\s*\(\s*["']([^"']+)["']\s*\)/g,   // also a bundler's __require("...")
  ];
  const specifiers = patterns.flatMap((p) => [...built.matchAll(p)].map((m) => m[1]));
  expect(specifiers.length).toBeGreaterThan(0);
  for (const s of specifiers) {
    expect(s).toMatch(/^node:/);
    expect(s === "electron" || s.startsWith("electron/")).toBe(false);
  }
});

it("create writes the name into lobby.json only, as data", async () => {
  const app = join(tmp, "app");
  const name = `<img src=x onerror=alert(1)> "q" </script>`;
  const made = await lobby("create", app, "--id", "marked-up", "--name", name);
  expect(made.code, made.stderr).toBe(0);
  const manifest = JSON.parse(await readFile(join(app, "lobby.json"), "utf8")) as { id: string; name: string };
  expect(manifest.name).toBe(name);
  expect(manifest.id).toBe("marked-up");

  const template = (await readdir(TEMPLATE)).sort();
  expect((await readdir(app)).sort()).toEqual(template);
  for (const file of template.filter((f) => f !== "lobby.json")) {
    expect((await readFile(join(app, file))).equals(await readFile(join(TEMPLATE, file))), file).toBe(true);
  }
});

it("the tool imports only node built-ins and files in src/cli, src/main/microapps and src/shared", async () => {
  const allowed = ["src/cli", "src/main/microapps", "src/shared"].map((d) => join(LOBBY, d) + sep);
  // Statements only, so a comment that mentions an import is not read as one.
  const specifier = /^(?:import|export)\b[^;]*?\bfrom\s*["']([^"']+)["']|^import\s*["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)/gm;
  const seen = new Set<string>();
  const queue = [SOURCE];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    expect(allowed.some((d) => file.startsWith(d)), relative(LOBBY, file)).toBe(true);
    for (const m of (await readFile(file, "utf8")).matchAll(specifier)) {
      const s = m[1] ?? m[2] ?? m[3];
      if (!s.startsWith(".")) {
        expect(s, relative(LOBBY, file)).toMatch(/^node:/);
        continue;
      }
      const target = resolve(dirname(file), s);
      const candidates = [target, `${target}.ts`, join(target, "index.ts")];
      const found = await firstFile(candidates);
      expect(found, `${relative(LOBBY, file)} imports ${s}`).toBeDefined();
      queue.push(found!);
    }
  }
  expect(seen.size).toBeGreaterThan(1);
});

async function firstFile(paths: string[]): Promise<string | undefined> {
  for (const path of paths) {
    try {
      if ((await lstat(path)).isFile()) return path;
    } catch {
      // not this one
    }
  }
  return undefined;
}
