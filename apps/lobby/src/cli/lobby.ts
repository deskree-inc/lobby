// The `lobby` command-line tool, on Node alone: `create` copies the template microapp, `check` runs the same check as an import.
// It imports only Node built-ins and src/main/microapps, never Electron, so it is built on its own to out/cli/lobby.mjs.
import { cp, lstat, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { checkFolder } from "../main/microapps/check";
import { MICROAPP_ID, ManifestError, parseManifest } from "../main/microapps/manifest";

// Decision 27's import limits.
const MAX_FILES = 2000;
const MAX_BYTES = 50 * 1024 * 1024;

// From out/cli/lobby.mjs, four levels up is the repository.
const TEMPLATE = join(dirname(fileURLToPath(import.meta.url)), "../../../..", "templates", "microapp");

const USAGE = `Usage:
  lobby create <folder> --id <id> --name "<name>"     copies templates/microapp into a new folder, sets id and name
  lobby check <folder> [--json]                       prints each finding; exits 0 when ok, 1 when not, 2 on a usage error
`;

class UsageError extends Error {}
// A refusal of what was typed: the message is printed and nothing is written.
class Refusal extends Error {}

function parse(args: string[], options: { id?: { type: "string" }; name?: { type: "string" }; json?: { type: "boolean" } }) {
  let parsed;
  try {
    parsed = parseArgs({ args, options, strict: true, allowPositionals: true });
  } catch {
    throw new UsageError();
  }
  const [folder, ...extra] = parsed.positionals;
  if (folder === undefined || folder === "" || extra.length > 0) throw new UsageError();
  return { folder, values: parsed.values as { id?: string; name?: string; json?: boolean } };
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
    await cp(TEMPLATE, dir, { recursive: true, force: false, errorOnExist: true, filter: (src) => src !== join(TEMPLATE, "lobby.json") });
    await writeFile(join(dir, "lobby.json"), JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });
  } catch {
    await rm(dir, { recursive: true, force: true });
    process.stderr.write("lobby: the template could not be copied, so the new folder was removed.\n");
    return 1;
  }
  process.stdout.write(`Made ${folder}. Check it with: lobby check ${folder}\n`);
  return 0;
}

async function check(args: string[]): Promise<number> {
  const { folder, values: { json } } = parse(args, { json: { type: "boolean" } });
  const report = await checkFolder(resolve(folder), { maxFiles: MAX_FILES, maxBytes: MAX_BYTES });
  if (json) {
    process.stdout.write(JSON.stringify(report) + "\n");
  } else {
    const lines = report.findings.map((f) => `${f.level} ${f.code}: ${f.message}`);
    process.stdout.write([...lines, report.ok ? "ok" : "not ok"].join("\n") + "\n");
  }
  return report.ok ? 0 : 1;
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
