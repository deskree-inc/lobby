import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { normalizeOpencode } from "../glance/normalize-opencode";
import { reduce, type GlanceState } from "../glance/state";
import { OPENCODE_MARKER, opencodeInstaller, opencodePlugin } from "./opencode-plugin";

// Raw events captured from the real OpenCode 2.6.3 and 1.19.6, each run against a stand-in model, with one shell
// command whose permission was asked and rejected (ADR 0073). Folders are rewritten to /work/project.
const FIXTURES = fileURLToPath(new URL("../../../test/fixtures/opencode/", import.meta.url));
const read = (name: string) => readFileSync(join(FIXTURES, name), "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
const V2_EVENTS = read("events-2.6.3.ndjson");
const V1_EVENTS = read("events-1.19.6.ndjson");

let root: string;
let configDir: string;
let supportDir: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lobby-opencode-"));
  configDir = join(root, "opencode");
  supportDir = join(root, "support");
  await mkdir(supportDir);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("opencodeInstaller", () => {
  const installer = () => opencodeInstaller({ configDir, supportDir });
  const pluginFile = () => join(configDir, "plugins", "lobby.js");

  it("install writes plugins/lobby.js, once, naming Lobby's address file, and remove deletes it", async () => {
    await mkdir(configDir);
    expect(await installer().isInstalled()).toBe(false);
    await installer().install();
    await installer().install();
    const text = await readFile(pluginFile(), "utf8");
    expect(text.startsWith(`${OPENCODE_MARKER}\n`)).toBe(true);
    expect(text).toBe(opencodePlugin(join(supportDir, "ingest-opencode.conf")));
    expect(await installer().isInstalled()).toBe(true);
    await installer().remove();
    expect(await stat(pluginFile()).catch(() => undefined)).toBeUndefined();
    expect(await installer().isInstalled()).toBe(false);
  });

  it("a lobby.js that is not Lobby's is never written over or removed", async () => {
    await mkdir(join(configDir, "plugins"), { recursive: true });
    await writeFile(pluginFile(), "export default {}\n");
    await expect(installer().install()).rejects.toThrow("not Lobby's");
    await installer().remove();
    expect(await readFile(pluginFile(), "utf8")).toBe("export default {}\n");
    expect(await installer().isInstalled()).toBe(false);
  });

  it("refuses when OpenCode's folder does not exist, and creates nothing", async () => {
    await expect(installer().install()).rejects.toThrow("does not exist");
    expect(await stat(configDir).catch(() => undefined)).toBeUndefined();
  });

  it("plan names the folder on its first line, and says no file of the person's changes", async () => {
    const plan = await installer().plan();
    expect(plan.split("\n")[0]).toBe(`Lobby will add one file, its plugin, in ${join(configDir, "plugins")}:`);
    expect(plan).toContain("No file of yours is changed");
  });
});

// The plugin itself, loaded as OpenCode loads it, fed the captured events, posting to a listener of the test's own.
describe("Lobby's OpenCode plugin", () => {
  let server: Server;
  let posts: { path: string; body: Record<string, unknown> }[];
  let conf: string;

  beforeEach(async () => {
    posts = [];
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk: Buffer) => (body += chunk.toString()));
      req.on("end", () => {
        posts.push({ path: req.url ?? "", body: JSON.parse(body) as Record<string, unknown> });
        res.end("ok");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    conf = join(supportDir, "ingest-opencode.conf");
    const port = (server.address() as { port: number }).port;
    await writeFile(conf, `url = "http://127.0.0.1:${port}/hooks/opencode/${"a".repeat(64)}"\n`);
  });

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  type Plugin = {
    id: string;
    setup(ctx: unknown): Promise<void>;
    server(input: unknown): Promise<{ event(arg: { event: unknown }): Promise<void> }>;
  };

  async function load(): Promise<Plugin> {
    const file = join(root, `lobby-${Math.random().toString(16).slice(2)}.mjs`);
    await writeFile(file, opencodePlugin(conf));
    return ((await import(pathToFileURL(file).href)) as { default: Plugin }).default;
  }

  async function settled(count: number): Promise<void> {
    for (let i = 0; i < 100 && posts.length < count; i++) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 50));
  }

  it("OpenCode 2: sends five events, each only its name, session, folder and a permission's action", async () => {
    const plugin = await load();
    let asked: string[] = [];
    const ctx = {
      location: { directory: "/fallback" },
      event: {
        subscribe({ types }: { types: string[] }) {
          asked = types;
          return (async function* () {
            for (const e of V2_EVENTS) if (types.includes(e.type as string)) yield e;
          })();
        },
      },
    };
    await plugin.setup(ctx);
    await settled(5);
    expect(asked).toContain("permission.asked");
    const session = (V2_EVENTS[0].data as { sessionID: string }).sessionID;
    expect(posts.map((p) => p.body)).toEqual([
      { hook_event_name: "session.inbox.enqueued", session_id: session, cwd: "/work/project" },
      { hook_event_name: "session.execution.started", session_id: session, cwd: "/work/project" },
      { hook_event_name: "permission.asked", session_id: session, cwd: "/work/project", tool_name: "shell" },
      { hook_event_name: "permission.replied", session_id: session, cwd: "/work/project" },
      { hook_event_name: "session.execution.succeeded", session_id: session, cwd: "/work/project" },
    ]);
    expect(posts.every((p) => p.path === `/hooks/opencode/${"a".repeat(64)}`)).toBe(true);
    // The prompt was "list etc", and the command ls /etc.
    expect(JSON.stringify(posts)).not.toMatch(/list etc|ls \/etc|hello/);
  });

  it("OpenCode 1: sends created, busy once, the permission, and idle", async () => {
    const plugin = await load();
    const hooks = await plugin.server({ directory: "/fallback" });
    for (const event of V1_EVENTS) await hooks.event({ event });
    await settled(5);
    const session = (V1_EVENTS[0].properties as { sessionID: string }).sessionID;
    expect(posts.map((p) => p.body)).toEqual([
      { hook_event_name: "session.created", session_id: session, cwd: "/work/project" },
      { hook_event_name: "session.status.busy", session_id: session, cwd: "/work/project" },
      { hook_event_name: "permission.asked", session_id: session, cwd: "/work/project", tool_name: "bash" },
      { hook_event_name: "permission.replied", session_id: session, cwd: "/work/project" },
      { hook_event_name: "session.idle", session_id: session, cwd: "/work/project" },
    ]);
    expect(JSON.stringify(posts)).not.toContain("ls /etc");
  });

  it("each version's events leave a session waiting on its permission, then finished", async () => {
    for (const run of ["v2", "v1"] as const) {
      posts = [];
      const plugin = await load();
      if (run === "v2") {
        await plugin.setup({ event: { subscribe: ({ types }: { types: string[] }) => (async function* () {
          for (const e of V2_EVENTS) if (types.includes(e.type as string)) yield e;
        })() } });
      } else {
        const hooks = await plugin.server({ directory: "/fallback" });
        for (const event of V1_EVENTS) await hooks.event({ event });
      }
      await settled(5);
      let state: GlanceState = new Map();
      for (const [i, { body }] of posts.entries()) {
        state = reduce(state, normalizeOpencode(body, i)!);
        if (body.hook_event_name === "permission.asked") {
          expect([...state.values()][0]).toMatchObject({ status: "waiting", waitingTool: run === "v2" ? "shell" : "bash" });
        }
      }
      expect([...state.values()]).toEqual([expect.objectContaining({ harness: "opencode", cwd: "/work/project", status: "finished" })]);
    }
  });

  it("with no address file, or one that names another host, sends nothing and throws nothing", async () => {
    const plugin = await load();
    const hooks = await plugin.server({ directory: "/fallback" });
    await rm(conf);
    for (const event of V1_EVENTS) await hooks.event({ event });
    await writeFile(conf, 'url = "http://192.0.2.1:80/hooks/opencode/x"\n');
    for (const event of V1_EVENTS) await hooks.event({ event });
    await settled(1);
    expect(posts).toEqual([]);
  });
});

describe("normalizeOpencode", () => {
  it("drops an unknown event, a missing session or folder, and anything not an object", () => {
    expect(normalizeOpencode({ hook_event_name: "session.text.delta", session_id: "s", cwd: "/w" }, 1)).toBeNull();
    expect(normalizeOpencode({ hook_event_name: "constructor", session_id: "s", cwd: "/w" }, 1)).toBeNull();
    expect(normalizeOpencode({ hook_event_name: "session.idle", cwd: "/w" }, 1)).toBeNull();
    expect(normalizeOpencode({ hook_event_name: "session.idle", session_id: "s", cwd: "" }, 1)).toBeNull();
    for (const bad of [null, [], "x"]) expect(normalizeOpencode(bad, 1)).toBeNull();
  });

  it("keeps nothing beyond its own fields", () => {
    const e = normalizeOpencode({ hook_event_name: "permission.asked", session_id: "s", cwd: "/w", tool_name: "bash", prompt: "p" }, 1)!;
    expect(Object.keys(e).sort()).toEqual(["at", "cwd", "harness", "kind", "sessionId", "surface", "toolName"]);
  });
});
