// The `lobby` command-line tool, on Node alone, or on a packaged Lobby's own executable run as Node (ADR 0099): `create` copies the template microapp, `check` runs the same check as an import,
// `artifact` makes a microapp's folder from a Claude artifact's .html file as Settings does.
// It imports only Node built-ins and src/main/microapps, never Electron, so it is built on its own to out/cli/lobby.mjs.
// `check --tools` starts the built app as a separate program, in check mode, to see which tools the page registers.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { ArtifactError, artifactFetch, artifactFolder } from "../main/microapps/artifact";
import { checkFolder, toolFindings, type CheckModeResult, type PageTools } from "../main/microapps/check";
import { MICROAPP_ID, ManifestError, parseManifest } from "../main/microapps/manifest";

// Decision 27's import limits.
const MAX_FILES = 2000;
const MAX_BYTES = 50 * 1024 * 1024;

// From out/cli/lobby.mjs, two levels up is the app folder, whose package.json names the built main.
const APP = join(dirname(fileURLToPath(import.meta.url)), "../..");
// Run by a packaged Lobby's own executable, whose resources folder holds the app folder and the template side by side.
// In the repository the template is two levels above the app folder.
const PACKAGED = process.versions.electron !== undefined;
const TEMPLATE = join(APP, PACKAGED ? ".." : "../..", "templates", "microapp");
// The page check waits 5 s itself (decision 27); the app as a whole gets this long before it is ended.
const CHECK_MODE_LIMIT_MS = 30_000;
const BUILD = "pnpm --filter lobby exec electron-vite build";

const USAGE = `Usage:
  lobby create <folder> --id <id> --name "<name>"     copies templates/microapp into a new folder, sets id and name
  lobby check <folder> [--json] [--tools]             prints each finding; exits 0 when ok, 1 when not, 2 on a usage error
  lobby artifact <file.html> <folder>                 makes a microapp from a Claude artifact, in a new folder
`;

class UsageError extends Error {}
// A refusal of what was typed: the message is printed and nothing is written.
class Refusal extends Error {}

function parse(args: string[], options: { id?: { type: "string" }; name?: { type: "string" }; json?: { type: "boolean" }; tools?: { type: "boolean" } }) {
  let parsed;
  try {
    parsed = parseArgs({ args, options, strict: true, allowPositionals: true });
  } catch {
    throw new UsageError();
  }
  const [folder, ...extra] = parsed.positionals;
  if (folder === undefined || folder === "" || extra.length > 0) throw new UsageError();
  return { folder, values: parsed.values as { id?: string; name?: string; json?: boolean; tools?: boolean } };
}

async function create(args: string[]): Promise<number> {
  const { folder, values: { id, name } } = parse(args, { id: { type: "string" }, name: { type: "string" } });
  if (id === undefined || id === "" || name === undefined || name === "") throw new UsageError();
  const dir = resolve(folder);

  if (!MICROAPP_ID.test(id)) throw new Refusal("The id must be 1 to 40 lower-case letters, digits or hyphens, starting with a letter or digit.");
  const manifest = { ...(JSON.parse(await readFile(join(TEMPLATE, "lobby.json"), "utf8")) as object), id, name };
  try {
    parseManifest(manifest, dir);
  } catch (e) {
    if (!(e instanceof ManifestError)) throw e;
    throw new Refusal(e.message);
  }
  if (await exists(dir)) throw new Refusal("Something already exists at that folder. Nothing was written.");
  if (!(await isFolder(dirname(dir)))) throw new Refusal("The folder to hold it does not exist. Nothing was written.");

  try {
    await mkdir(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") throw new Refusal("Something already exists at that folder. Nothing was written.");
    process.stderr.write("lobby: the folder could not be made.\n");
    return 1;
  }
  // The name is the author's free text: it goes into lobby.json only, as JSON. Every other file is copied as it is.
  try {
    // Entry by entry into the folder just made: Node 24 refuses to copy a folder onto one that exists, even an empty one.
    for (const entry of await readdir(TEMPLATE)) {
      if (entry === "lobby.json") continue;
      await cp(join(TEMPLATE, entry), join(dir, entry), { recursive: true, force: false, errorOnExist: true });
    }
    await writeFile(join(dir, "lobby.json"), JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });
  } catch {
    await rm(dir, { recursive: true, force: true });
    process.stderr.write("lobby: the template could not be copied, so the new folder was removed.\n");
    return 1;
  }
  process.stdout.write(`Made ${folder}. Check it with: lobby check ${folder}\n`);
  return 0;
}

async function artifact(args: string[]): Promise<number> {
  const [file, folder, ...extra] = args;
  if (!file || !folder || extra.length > 0 || file.startsWith("-") || folder.startsWith("-")) throw new UsageError();
  const dir = resolve(folder);
  if (await exists(dir)) throw new Refusal("Something already exists at that folder. Nothing was written.");
  if (!(await isFolder(dirname(dir)))) throw new Refusal("The folder to hold it does not exist. Nothing was written.");
  let made: Awaited<ReturnType<typeof artifactFolder>>;
  try {
    // Made beside where it goes, so it is renamed into place whole.
    made = await artifactFolder(resolve(file), dirname(dir), artifactFetch((url, init) => fetch(url, init)));
  } catch (e) {
    if (e instanceof ArtifactError) throw new Refusal(e.message);
    throw e;
  }
  await rename(made.dir, dir);
  process.stdout.write([`Made ${folder}. Check it with: lobby check ${folder}`, ...made.notes.map((n) => `note: ${n}`)].join("\n") + "\n");
  return 0;
}

async function check(args: string[]): Promise<number> {
  const { folder, values: { json, tools } } = parse(args, { json: { type: "boolean" }, tools: { type: "boolean" } });
  const report = await checkFolder(resolve(folder), { maxFiles: MAX_FILES, maxBytes: MAX_BYTES });
  // A folder that is not ok is never loaded: its findings already decide the exit code.
  if (tools && report.ok && report.microapp !== undefined) {
    const seen = await runCheckMode(resolve(folder));
    if (seen === undefined) return 1;
    report.findings.push(...toolFindings(report.microapp, seen));
    report.ok = !report.findings.some((f) => f.level === "error");
  }
  if (json) {
    process.stdout.write(JSON.stringify(report) + "\n");
  } else {
    const lines = report.findings.map((f) => `${f.level} ${f.code}: ${f.message}`);
    process.stdout.write([...lines, report.ok ? "ok" : "not ok"].join("\n") + "\n");
  }
  return report.ok ? 0 : 1;
}

// The executable that starts the app: the packaged Lobby this runs on, or the repository's Electron, found from the
// installed package's own path.txt, never by requiring the package.
function electronPath(): string | undefined {
  if (PACKAGED) return process.execPath;
  try {
    const pkg = join(APP, "node_modules", "electron");
    const path = join(pkg, "dist", readFileSync(join(pkg, "path.txt"), "utf8"));
    return existsSync(path) ? path : undefined;
  } catch {
    return undefined;
  }
}

// Starts the built app with --lobby-check and reads the last line it prints, once it has exited. Its stderr is
// never read. Undefined, with one line written to stderr, when it could not run, ran too long or gave no result.
// Chromium's profile is a new temp folder made here and removed once the app has closed, however it ended: Chromium
// writes it during its own shutdown, so only the caller can remove it for good.
async function runCheckMode(dir: string): Promise<CheckModeResult | undefined> {
  const electron = electronPath();
  if (electron === undefined || !existsSync(join(APP, "out", "main", "index.js"))) {
    process.stderr.write(PACKAGED ? "lobby: part of Lobby is missing. Install Lobby again.\n" : `lobby: the app or Electron is missing. Build it with: ${BUILD}\n`);
    return undefined;
  }
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  let profile: string;
  try {
    profile = await mkdtemp(join(tmpdir(), "lobby-check-profile-"));
  } catch {
    process.stderr.write("lobby: a temp folder for the page check could not be made.\n");
    return undefined;
  }
  let stdout = "";
  let outcome: "done" | "failed" | "timeout";
  try {
    // A packaged Lobby is its own app; Electron from the repository is told which one to start.
    const child = spawn(electron, [...(PACKAGED ? [] : [APP]), `--user-data-dir=${profile}`, "--lobby-check", dir], { env, stdio: ["ignore", "pipe", "ignore"] });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => { stdout += chunk; });
    // Settled only once the app has closed, the kill at the limit included, so nothing writes the profile after.
    outcome = await new Promise<"done" | "failed" | "timeout">((resolve) => {
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
        child.stdout.destroy();
      }, CHECK_MODE_LIMIT_MS);
      child.on("error", () => {
        clearTimeout(timer);
        resolve("failed");
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve(timedOut ? "timeout" : code === 0 ? "done" : "failed");
      });
    });
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
  if (outcome === "timeout") {
    process.stderr.write("lobby: the page check did not finish.\n");
    return undefined;
  }
  const last = stdout.split("\n").filter((line) => line.trim() !== "").at(-1);
  let result: unknown;
  try {
    result = outcome === "done" && last !== undefined ? JSON.parse(last) : undefined;
  } catch {
    result = undefined;
  }
  if (!isCheckModeResult(result)) {
    process.stderr.write("lobby: the page check gave no result.\n");
    return undefined;
  }
  return result;
}

function isCheckModeResult(value: unknown): value is CheckModeResult {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const { page, widget, ...rest } = value as { page?: unknown; widget?: unknown };
  return Object.keys(rest).length === 0 && (page === undefined || isPageTools(page)) && (widget === undefined || isPageTools(widget));
}

function isPageTools(value: unknown): value is PageTools {
  if (typeof value !== "object" || value === null) return false;
  const { loaded, tools } = value as { loaded?: unknown; tools?: unknown };
  return typeof loaded === "boolean" && Array.isArray(tools) && tools.every((t) => typeof t === "string");
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw new Refusal("That folder cannot be looked at. Nothing was written.");
  }
}

async function isFolder(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  try {
    if (command === "create") return await create(rest);
    if (command === "check") return await check(rest);
    if (command === "artifact") return await artifact(rest);
    throw new UsageError();
  } catch (e) {
    if (e instanceof UsageError) {
      process.stderr.write(USAGE);
      return 2;
    }
    if (e instanceof Refusal) {
      process.stderr.write(`lobby: ${e.message}\n`);
      return 2;
    }
    throw e;
  }
}

process.exitCode = await main(process.argv.slice(2));
