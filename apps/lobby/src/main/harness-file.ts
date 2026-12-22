// Reading and rewriting a JSON file a harness owns, such as its hook settings or its MCP servers, without ever
// leaving it half-written or losing what the person had: a backup before Lobby's first change, a temp file and a
// rename, a symlink kept a link, and the file's mode kept. Nothing here logs, and no error carries a file's contents.
import { randomBytes } from "node:crypto";
import { open, readFile, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { type JsoncMember, type JsoncObject, parseJsonc } from "./connector/jsonc";

export type Json = Record<string, unknown>;

export function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

// undefined for a missing file.
export async function readBytes(file: string, unreadable: string): Promise<Buffer | undefined> {
  try {
    return await readFile(file);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return undefined;
    throw new Error(unreadable);
  }
}

// undefined for a missing file. The bytes are kept for the backup.
export async function readJsonObject(
  file: string, errors: { unreadable: string; invalid: string },
): Promise<{ bytes: Buffer; root: Json } | undefined> {
  const bytes = await readBytes(file, errors.unreadable);
  if (bytes === undefined) return undefined;
  let root: unknown;
  try {
    root = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new Error(errors.invalid);
  }
  if (!isObject(root)) throw new Error(errors.invalid);
  return { bytes, root };
}

export const blank = (text: string) => text.trim() === "";

// A harness's file that may hold comments and trailing commas (JSONC), kept as text so that one member can be put in or
// taken out with every other byte left as it was. undefined for a missing file; root is undefined for an empty one.
// what: the file as the person knows it, such as "Antigravity's MCP file".
export async function readJsoncObject(
  file: string, what: string,
): Promise<{ bytes: Buffer; text: string; value: Json; root?: JsoncObject } | undefined> {
  const bytes = await readBytes(file, `Could not read ${what}: ${file}`);
  if (bytes === undefined) return undefined;
  const text = bytes.toString("utf8");
  // Decoding replaces each byte that is not UTF-8, so writing the text back would change it.
  if (!Buffer.from(text, "utf8").equals(bytes)) throw new Error(`${what} is not UTF-8 text, so Lobby left it as it is: ${file}`);
  if (text.startsWith("\uFEFF")) throw new Error(`${what} starts with a byte order mark, so Lobby left it as it is: ${file}`);
  // A file of nothing but white space is an empty one: Antigravity makes its files with no bytes in them.
  if (blank(text)) return { bytes, text, value: {} };
  const invalid = `${what} is not valid JSON, so Lobby left it as it is: ${file}`;
  let parsed: ReturnType<typeof parseJsonc>;
  try {
    parsed = parseJsonc(text);
  } catch {
    throw new Error(invalid);
  }
  const { value, root } = parsed;
  if (!isObject(value) || root === undefined) throw new Error(invalid);
  return { bytes, text, value, root };
}

export function onlyMember(object: JsoncObject, key: string, file: string, what: string): JsoncMember | undefined {
  const found = object.members.filter((m) => m.key === key);
  if (found.length > 1) throw new Error(`${what} names ${key} twice, so Lobby left it as it is: ${file}`);
  return found[0];
}

// The text about to be written must read back as `expected`, or nothing is written.
export function checkedJsonc(text: string, expected: Json, file: string, what: string): string {
  let value: unknown;
  try {
    value = parseJsonc(text).value;
  } catch {
    value = undefined;
  }
  if (!isDeepStrictEqual(value, expected)) {
    throw new Error(`Lobby could not change only its own entry in ${what}, so it left it as it is: ${file}`);
  }
  return text;
}

// What the backup says about keys that were there before Lobby's first change; nothing if it is unreadable.
export async function readBackup(backup: string, parse: (text: string) => unknown = JSON.parse): Promise<Json | undefined> {
  try {
    const root: unknown = parse(await readFile(backup, "utf8"));
    return isObject(root) ? root : undefined;
  } catch {
    return undefined;
  }
}

// Through a new temp file in the same folder and a rename, so a crash never leaves a half-written file.
export async function writeAtomic(path: string, content: string, mode: number): Promise<void> {
  const temp = join(dirname(path), `.${basename(path)}.${randomBytes(8).toString("hex")}.tmp`);
  const handle = await open(temp, "wx", mode);
  try {
    await handle.writeFile(content, "utf8");
    await handle.chmod(mode);
    await handle.sync();
  } catch (error) {
    await handle.close();
    await rm(temp, { force: true });
    throw error;
  }
  await handle.close();
  try {
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

export async function writeJsonObject(file: string, root: Json, existed: boolean): Promise<void> {
  return writeText(file, `${JSON.stringify(root, null, 2)}\n`, existed);
}

// A new file is made 0600. A symlinked file is rewritten where it points, so the link stays a link, with its mode.
export async function writeText(file: string, text: string, existed: boolean): Promise<void> {
  if (!existed) return writeAtomic(file, text, 0o600);
  const real = await realpath(file);
  return writeAtomic(real, text, (await stat(real)).mode & 0o777);
}

// First time only: an existing backup is the file as it was before Lobby ever changed it.
export async function writeBackupOnce(backup: string, bytes: Buffer): Promise<void> {
  let handle;
  try {
    handle = await open(backup, "wx", 0o600);
  } catch (error) {
    if (errorCode(error) === "EEXIST") return;
    throw error;
  }
  try {
    await handle.writeFile(bytes);
    await handle.chmod(0o600);
    await handle.sync();
  } catch (error) {
    await handle.close();
    await rm(backup, { force: true });
    throw error;
  }
  await handle.close();
}
