import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createCommands, type Commands } from "../commands";
import { loadAgentGate } from "../microapps/agent-gate";
import { createDrafts, type Drafts } from "../microapps/drafts";
import { loadGrants, type Grants } from "../microapps/grants";
import { createImporter } from "../microapps/importer";
import { loadInstalled, type InstalledMicroapps } from "../microapps/installed";
import { stateStore } from "../microapps/state";
import type { TaskService } from "../tasks/service";
import { callDraftTool, DRAFT_TOOL } from "./draft-tool";
import { startConnectorServer, type ConnectorServer } from "./server";

const here = dirname(fileURLToPath(import.meta.url));
// The repository's own template and guide, read only.
const TEMPLATE = join(here, "../../../../../templates/microapp");
const GUIDE = join(here, "../../../../../docs/microapps/guide.md");
const FIXTURES = join(here, "../../../test/fixtures/microapps");
const LIMITS = { maxFiles: 2000, maxBytes: 50 * 1024 * 1024 };
const FAILED = { content: [{ type: "text", text: "Lobby could not make a draft folder." }], isError: true };

let dir: string;        // Lobby's own folder
let outside: string;    // the shipped folder, beside dir and never inside it
let installed: InstalledMicroapps;
let grants: Grants;
let commands: Commands;
let drafts: Drafts;
const servers: ConnectorServer[] = [];
const clients: Client[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lobby-draft-tool-"));
  outside = await mkdtemp(join(tmpdir(), "lobby-draft-tool-shipped-"));
  // One installed microapp with a grant on, so a call that installed or granted anything would show.
  await cp(join(FIXTURES, "both"), join(outside, "shipped", "both"), { recursive: true });
  installed = await loadInstalled({ shippedDir: join(outside, "shipped"), importedDir: join(dir, "microapps"),
    recordsFile: join(dir, "installed.json") });
  grants = await loadGrants(dir, installed, { firstSightGrant: () => true });
  const gate = await loadAgentGate(dir, {
    allowed: (id, mode) => grants.has(id, mode === "acting" ? "agent-act" : "agent-read"),
    windowMs: 60 * 60 * 1000, capRange: [1, 100], now: Date.now, knownIds: () => installed.list().map((m) => m.id),
  });
  const surfaces = { where: () => "no" as const, open: async () => {}, close: async () => {}, bringForward: () => undefined };
  commands = createCommands({ registry: installed, dir, layout: { widgets: [] }, surfaces, removing: () => false });
  const importer = createImporter({ installed, grants, state: stateStore(join(dir, "microapp-data"), { maxBytes: 64 * 1024 }), gate,
    commands, stagingDir: join(dir, "staging"), importLimits: LIMITS });
  // No session is opened here: the drafts service only listens for task events when it is made.
  const tasks = { onTaskEvent: () => () => {} } as unknown as TaskService;
  drafts = createDrafts({ dir, tasks, importer, templateDir: TEMPLATE, guideFile: GUIDE });
});

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) await server.close();
  await rm(dir, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

// A loopback port the OS says is free now.
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });
}

// A real connector server given the drafts service, and the MCP library's client on its own scope.
async function clientOver(given: Pick<Drafts, "newFolder"> | undefined): Promise<Client> {
  const token = randomBytes(32).toString("hex");
  let server: ConnectorServer | undefined;
  for (let tries = 1; server === undefined; tries++) {
    try {
      server = await startConnectorServer({ commands, port: await freePort(), token, ...(given ? { drafts: given } : {}) });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE" || tries >= 5) throw error;
    }
  }
  servers.push(server);
  const client = new Client({ name: "draft-tool-test", version: "0.0.0" });
  clients.push(client);
  await client.connect(new StreamableHTTPClientTransport(new URL(server.url())));
  return client;
}

type ToolReply = { content: { type: string; text: string }[]; isError?: boolean };

const callTool = async (client: Client): Promise<ToolReply> => await client.callTool({ name: DRAFT_TOOL, arguments: {} }) as ToolReply;

const expectedText = (path: string, guide: string) =>
  `Lobby made a new draft folder for a microapp at ${path}\n`
  + `When the folder is ready, the person adds it in Lobby's settings, where it is reviewed like a dropped folder.\n`
  + `Lobby's guide to making a microapp follows. It is also in the folder as guide.md.\n\n`
  + guide;

// Every path under root, sorted, with each file's text; null when root does not exist.
async function tree(root: string): Promise<[string, string | null][] | null> {
  if (!existsSync(root)) return null;
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const out: [string, string | null][] = [];
  for (const e of entries) {
    const path = join(e.parentPath, e.name);
    out.push([path.slice(root.length), e.isFile() ? await readFile(path, "utf8") : null]);
  }
  return out.sort(([a], [b]) => a.localeCompare(b));
}

async function fileOrNull(path: string): Promise<string | null> {
  return existsSync(path) ? await readFile(path, "utf8") : null;
}

// What installing or granting would change.
async function installState() {
  return {
    installedFile: await fileOrNull(join(dir, "installed.json")),
    grantsFile: await fileOrNull(join(dir, "grants.json")),
    microapps: await tree(join(dir, "microapps")),
    staging: await tree(join(dir, "staging")),
    listed: installed.list().map((m) => m.id),
    held: installed.list().map((m) => [m.id, grants.keys(m.id).map(({ key }) => [key, grants.has(m.id, key)])]),
  };
}

// A newFolder that fails as Node fails: its message holds a path and its code is EACCES.
function failingDrafts(): Pick<Drafts, "newFolder"> & { calls: number; path: string } {
  const path = join(tmpdir(), "lobby-draft-tool-denied", "drafts", "1");
  const stand = {
    calls: 0,
    path,
    newFolder: async () => {
      stand.calls += 1;
      throw Object.assign(new Error(`EACCES: permission denied, mkdir '${path}'`), { code: "EACCES" });
    },
  };
  return stand;
}

describe("the draft tool", () => {
  it("start_microapp_draft makes a draft folder and returns its path and the guide", async () => {
    const client = await clientOver(drafts);
    const reply = await callTool(client);
    const guide = await readFile(GUIDE, "utf8");
    const path = join(dir, "drafts", "1");
    expect(reply).toEqual({ content: [{ type: "text", text: expectedText(path, guide) }] });
    expect("isError" in reply).toBe(false);
    // The folder holds the template and the guide.
    expect(await readFile(join(path, "guide.md"), "utf8")).toBe(guide);
    expect(await readFile(join(path, "lobby.json"), "utf8")).toBe(await readFile(join(TEMPLATE, "lobby.json"), "utf8"));
    // A second call makes another folder.
    const again = await callTool(client);
    expect(again.content[0]!.text).toBe(expectedText(join(dir, "drafts", "2"), guide));
    expect((await readdir(join(dir, "drafts"))).sort()).toEqual(["1", "2"]);
  });

  it("a draft made this way shows in settings as a draft ready to review", async () => {
    const client = await clientOver(drafts);
    const reply = await callTool(client);
    const path = join(dir, "drafts", "1");
    expect(reply.content[0]!.text.startsWith(`Lobby made a new draft folder for a microapp at ${path}\n`)).toBe(true);
    const staged = await drafts.stage(basename(path));
    expect(staged.refusal).toBeUndefined();
    expect(staged.source).toEqual({ kind: "draft", draft: basename(path) });
    expect(staged.id).toBe("my-microapp");
  });

  it("calling it installs nothing and changes no grant", async () => {
    expect(installed.list().map((m) => m.id)).toEqual(["both"]);
    expect(grants.has("both", "sessions")).toBe(true);
    const before = await installState();
    const everything = (await readdir(dir, { recursive: true })).sort();
    const client = await clientOver(drafts);
    const reply = await callTool(client);
    expect(reply.isError).toBeUndefined();
    expect(await installState()).toEqual(before);
    expect(grants.has("both", "sessions")).toBe(true);
    // The only new entry under dir is drafts/1 and what it holds.
    const added = (await readdir(dir, { recursive: true })).filter((p) => !everything.includes(p));
    expect(added.length).toBeGreaterThan(2);
    for (const p of added) expect(p, p).toMatch(/^drafts(\/1(\/.*)?)?$/);
    expect(await readdir(join(dir, "drafts"))).toEqual(["1"]);
  });

  it("the guide in its result is Lobby's own text, not marked untrusted", async () => {
    const client = await clientOver(drafts);
    const reply = await callTool(client);
    const text = reply.content[0]!.text;
    expect(text).toBe(expectedText(join(dir, "drafts", "1"), await readFile(GUIDE, "utf8")));
    expect(text.startsWith("<untrusted-content")).toBe(false);
  });

  it("a newFolder that fails reaches the agent as Lobby's own words, with no path or Node message", async () => {
    const failing = failingDrafts();
    expect(await callDraftTool(failing)).toEqual(FAILED);
    const reply = await callTool(await clientOver(failing));
    expect(reply).toEqual(FAILED);
    for (const text of [JSON.stringify(reply), JSON.stringify(await callDraftTool(failing))]) {
      expect(text).not.toContain(failing.path);
      expect(text).not.toContain("EACCES");
      expect(text).not.toContain("permission denied");
    }
    expect(failing.calls).toBe(3);
  });

  it("with no drafts service the tool answers Lobby's own words", async () => {
    expect(await callDraftTool(undefined)).toEqual(FAILED);
    expect(await callTool(await clientOver(undefined))).toEqual(FAILED);
    expect(existsSync(join(dir, "drafts"))).toBe(false);
  });
});
