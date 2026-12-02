// Each microapp's own state: one JSON object of key to value in <dataDir>/<id>/state.json. Nothing calls it yet.
import { randomUUID } from "node:crypto";
import { link, mkdir, readFile, rename, rm, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { MICROAPP_ID } from "./manifest";

export type JsonValue = null | boolean | number | string | JsonValue[] | { [k: string]: JsonValue };
export type StateResult<T> = { ok: true; value: T } | { ok: false; reason: string };
export interface MicroappState {
  get(id: string, key: string): Promise<StateResult<JsonValue | undefined>>;
  set(id: string, key: string, value: JsonValue): Promise<StateResult<null>>;
  remove(id: string, key: string): Promise<StateResult<null>>;
  keys(id: string): Promise<StateResult<string[]>>;
  drop(id: string): Promise<void>;                          // the whole folder, on removal
}

// Its reasons name the problem and never a path.
const KEY = /^[A-Za-z0-9_.:-]{1,128}$/;
const BAD_ID = "The microapp id is not valid.";
const BAD_KEY = "The key is not valid.";
const TOO_BIG = "The state would pass its size limit.";
const PUT_ASIDE = "This microapp's saved state could not be read and was put aside";
const NOT_READ = "The state could not be read.";
const NOT_SAVED = "The state could not be saved.";

// A Map, so keys such as __proto__ are ordinary keys.
type State = Map<string, JsonValue>;
type Loaded = { ok: true; state: State } | { ok: false; reason: string };

export function stateStore(dataDir: string, opts: { maxBytes: number }): MicroappState {
  const queues = new Map<string, Promise<unknown>>();

  // Calls for one microapp run one after another, in the order they were started; a failure stops none after it.
  function queued<T>(id: string, work: () => Promise<T>): Promise<T> {
    const run = (queues.get(id) ?? Promise.resolve()).then(work, work);
    const tail = run.catch(() => undefined);
    queues.set(id, tail);
    void tail.then(() => { if (queues.get(id) === tail) queues.delete(id); });
    return run;
  }

  const folder = (id: string) => join(dataDir, id);
  const file = (id: string) => join(folder(id), "state.json");

  async function load(id: string): Promise<Loaded> {
    let text: string;
    try {
      text = await readFile(file(id), "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return { ok: true, state: new Map() };
      return { ok: false, reason: NOT_READ };
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    if (typeof json !== "object" || json === null || Array.isArray(json)) return putAside(id);
    return { ok: true, state: new Map(Object.entries(json as Record<string, JsonValue>)) };
  }

  // A damaged file is renamed to a name not yet taken, so an earlier set-aside file is never overwritten.
  async function putAside(id: string): Promise<Loaded> {
    const ms = Date.now();
    try {
      for (let n = 1; ; n++) {
        const aside = join(folder(id), `state.unreadable-${ms}${n === 1 ? "" : `-${n}`}.json`);
        try {
          await link(file(id), aside);                      // fails if the name is taken, where a rename would overwrite
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === "EEXIST") continue;
          throw e;
        }
        await unlink(file(id));
        return { ok: false, reason: PUT_ASIDE };
      }
    } catch {
      return { ok: false, reason: NOT_READ };
    }
  }

  // Written to a temp file made with mode 0600, then renamed over state.json, so it is never half written.
  async function save(id: string, state: State): Promise<StateResult<null>> {
    const text = JSON.stringify(Object.fromEntries(state));
    if (Buffer.byteLength(text, "utf8") > opts.maxBytes) return { ok: false, reason: TOO_BIG };
    const temp = join(folder(id), `state.${randomUUID()}.tmp`);
    try {
      await mkdir(folder(id), { recursive: true });
      await writeFile(temp, text, { mode: 0o600, flag: "wx" });
      await rename(temp, file(id));
      return { ok: true, value: null };
    } catch {
      await rm(temp, { force: true }).catch(() => undefined);
      return { ok: false, reason: NOT_SAVED };
    }
  }

  function checked<T>(id: string, key: string | undefined, work: () => Promise<StateResult<T>>): Promise<StateResult<T>> {
    if (!MICROAPP_ID.test(id)) return Promise.resolve({ ok: false, reason: BAD_ID });
    if (key !== undefined && !KEY.test(key)) return Promise.resolve({ ok: false, reason: BAD_KEY });
    return queued(id, work);
  }

  return {
    get: (id, key) => checked(id, key, async () => {
      const loaded = await load(id);
      return loaded.ok ? { ok: true, value: loaded.state.get(key) } : loaded;
    }),
    set: (id, key, value) => checked(id, key, async () => {
      const loaded = await load(id);
      if (!loaded.ok) return loaded;
      loaded.state.set(key, value);
      return save(id, loaded.state);
    }),
    remove: (id, key) => checked(id, key, async () => {
      const loaded = await load(id);
      if (!loaded.ok) return loaded;
      if (!loaded.state.delete(key)) return { ok: true, value: null };
      return save(id, loaded.state);
    }),
    keys: (id) => checked(id, undefined, async () => {
      const loaded = await load(id);
      return loaded.ok ? { ok: true, value: [...loaded.state.keys()] } : loaded;
    }),
    drop: async (id) => {
      if (!MICROAPP_ID.test(id)) return;
      await queued(id, () => rm(folder(id), { recursive: true, force: true }));
    },
  };
}
