// The server starts the person approved (issue #294, amending ADR 0036). Before Lobby starts a launch.json entry it has
// no approval for, it asks in its own dialog; "Start" is remembered per microapp, folder and entry, with a SHA-256
// digest of what Lobby starts: the program found, the arguments, the environment and the folder, after the port move,
// and the microapp's version from Lobby's registry (issue #303). Any change to those asks again, and a row with no
// version approves nothing. Kept in approved.json (0600) in the servers' own folder. Turning a microapp's `servers`
// switch off, or removing it, forgets its approvals; the switch is read again just before the spawn (start.ts). No
// Electron here.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { shown } from "../host/run-command";
import type { Grants } from "../microapps/grants";
import { isPlainObject } from "../microapps/manifest";
import { writePrivate } from "../private-file";
import type { Launch } from "./start";

const FILE = "approved.json";

type Approval = { folder: string; name: string; digest: string; version: string; since: number };
type Store = Map<string, Approval[]>;

export interface Approvals {
  has(id: string, folder: string, name: string, digest: string, version: string): boolean;
  add(id: string, folder: string, name: string, digest: string, version: string): Promise<void>;
  forget(id: string): Promise<void>;
}

// The environment's entries sorted by name, so the order of the keys in launch.json does not count.
export function launchDigest(launch: Launch): string {
  const env = Object.entries(launch.env).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return createHash("sha256").update(JSON.stringify([launch.program, launch.args, env, launch.cwd])).digest("hex");
}

// The file's approvals. A file that is missing or cannot be read approves nothing; a row that is not well-formed is
// skipped, and so is one with no version, as written before issue #303.
function read(dir: string): Store {
  const store: Store = new Map();
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(dir, FILE), "utf8"));
  } catch {
    return store;
  }
  if (!isPlainObject(raw)) return store;
  for (const [id, list] of Object.entries(raw)) {
    if (!Array.isArray(list)) continue;
    const rows = list.filter((r): r is Approval => isPlainObject(r) && typeof r.folder === "string" && typeof r.name === "string"
      && typeof r.digest === "string" && typeof r.version === "string" && typeof r.since === "number" && Number.isFinite(r.since))
      .map(({ folder, name, digest, version, since }) => ({ folder, name, digest, version, since }));
    if (rows.length > 0) store.set(id, rows);
  }
  return store;
}

function write(dir: string, store: Store): Promise<void> {
  return writePrivate(dir, FILE, `${JSON.stringify(Object.fromEntries(store), null, 2)}\n`);
}

export function createApprovals(deps: { dir: string; grants: Pick<Grants, "onChange"> }): Approvals {
  let store = read(deps.dir);
  let queue: Promise<unknown> = Promise.resolve();

  // Writes run one at a time, in the order they were called. What is added is kept in memory only once its write
  // succeeded.
  function update(change: (next: Store) => void): Promise<void> {
    const result = queue.then(async () => {
      const next: Store = new Map([...store].map(([id, list]) => [id, [...list]]));
      change(next);
      await write(deps.dir, next);
      store = next;
    });
    queue = result.catch(() => undefined);
    return result;
  }

  // Forgotten in memory at once, then on disk in turn: a write still queued from before cannot bring it back.
  function forget(id: string): Promise<void> {
    const drop = (from: Store) => {
      from.delete(id);
    };
    drop(store);
    return update(drop);
  }

  // Switching servers off forgets every approval of that microapp, and only its.
  deps.grants.onChange((id, p, on) => {
    if (p !== "servers" || on) return;
    forget(id).catch(() => undefined);
  });

  return {
    has: (id, folder, name, digest, version) => (store.get(id) ?? [])
      .some((a) => a.folder === folder && a.name === name && a.digest === digest && a.version === version),
    add: (id, folder, name, digest, version) => update((next) => {
      const others = (next.get(id) ?? []).filter((a) => !(a.folder === folder && a.name === name));
      next.set(id, [...others, { folder, name, digest, version, since: Date.now() }]);
    }),
    forget,
  };
}

// What Lobby's dialog shows before a start: the microapp, the entry and the folder's name in one sentence, Lobby's own
// line under it, and, under "Show command", the program, each argument and the name of each variable the start sets
// (after the loader variables are dropped). Never a variable's value or the folder's path. Every piece is escaped as
// the Run dialog's arguments are.
export type ServerDetails = { kind: "server"; title: string; note: string; command: [string, string][] };

export function startDetails(microapp: string, entry: string, folder: string, launch: Launch): ServerDetails {
  return {
    kind: "server",
    title: `${shown(microapp)} wants to start ${shown(entry)} in ${shown(basename(folder))}.`,
    note: "It runs with your account's access.",
    command: [["Program", shown(JSON.stringify(launch.program))], ...launch.args.map((arg): [string, string] => ["Argument", shown(JSON.stringify(arg))]),
      ...Object.keys(launch.env).sort().map((name): [string, string] => ["Variable", shown(JSON.stringify(name))])],
  };
}

// The end-to-end tests' stand-in for the dialog. A packaged app never has it, whatever its environment holds.
export function testServerAnswer(isPackaged: boolean, env: NodeJS.ProcessEnv): { answer: "start" | "dont-start"; askedFile?: string } | undefined {
  if (isPackaged) return undefined;
  const answer = env.LOBBY_TEST_SERVER_ANSWER;
  if (answer !== "start" && answer !== "dont-start") return undefined;
  const askedFile = env.LOBBY_TEST_SERVER_ASKED;
  return askedFile ? { answer, askedFile } : { answer };
}
