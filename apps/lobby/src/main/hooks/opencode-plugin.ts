// OpenCode has no hook file: it loads every .js file in ~/.config/opencode/plugins/ as a plugin (ADR 0075). Lobby's
// connection is one file of its own there, lobby.js, which sends Lobby the few session events it needs and nothing
// else. Nothing here logs, and no error carries a file's contents.
import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { HookInstaller } from "./installer";

// The first line of Lobby's plugin. A lobby.js without it is the person's, and Lobby never writes over or removes it.
export const OPENCODE_MARKER = "// Lobby's OpenCode plugin (ADR 0075). Lobby writes and removes this file; edits are lost.";

// One file for both plugin APIs, as OpenCode's V1 migration guide describes: setup() for OpenCode 2, server() for
// OpenCode 1.18.29 and later. Each event is cut down here, inside OpenCode, to its name, its session, its folder and a
// permission's action, so no prompt, reply, tool input or output ever leaves OpenCode. The address is read from Lobby's
// file on each event and must be a loopback one; node:http uses no proxy. Every failure is swallowed, so a closed Lobby
// changes nothing in OpenCode. Event names were captured from OpenCode 1.19.6 and 2.6.3 (ADR 0075).
export function opencodePlugin(confPath: string): string {
  return `${OPENCODE_MARKER}
import { readFileSync } from "node:fs";
import { request } from "node:http";

const CONF = ${JSON.stringify(confPath)};
const ADDRESS = /^url = "http:\\/\\/127\\.0\\.0\\.1:([0-9]{1,5})(\\/[A-Za-z0-9\\/_-]+)"$/m;
// OpenCode 2's events.
const V2 = ["session.created", "session.inbox.enqueued", "session.execution.started", "permission.asked", "permission.replied",
  "session.execution.succeeded", "session.execution.failed", "session.execution.interrupted", "session.deleted", "session.archived"];
// OpenCode 1's.
const V1 = ["session.created", "session.status", "permission.asked", "permission.updated", "permission.replied", "session.idle",
  "session.error", "session.deleted"];
const folders = new Map();
const last = new Map();

function send(body) {
  let match;
  try { match = ADDRESS.exec(readFileSync(CONF, "utf8")); } catch { return; }
  if (!match) return;
  try {
    const data = JSON.stringify(body);
    const req = request({ host: "127.0.0.1", port: Number(match[1]), path: match[2], method: "POST", timeout: 1000,
      headers: { "content-type": "application/json", "content-length": Buffer.byteLength(data) } });
    req.on("error", () => {});
    req.on("timeout", () => req.destroy());
    req.on("response", (res) => res.resume());
    req.end(data);
  } catch {}
}

function forward(name, data, folder, fallback) {
  if (!data || typeof data.sessionID !== "string") return;
  const session = data.sessionID;
  if (name === "session.status") {
    if (!data.status || data.status.type !== "busy") return;
    name = "session.status.busy";
  }
  const info = data.info && typeof data.info.directory === "string" ? data.info.directory : undefined;
  const cwd = folder || info || folders.get(session) || fallback;
  if (typeof cwd !== "string" || cwd === "") return;
  folders.set(session, cwd);
  if (name === "session.deleted" || name === "session.archived") {
    folders.delete(session);
    last.delete(session);
    send({ hook_event_name: name, session_id: session, cwd });
    return;
  }
  // A busy session repeats its status; only a change is sent.
  if (last.get(session) === name && name !== "permission.asked") return;
  last.set(session, name);
  const body = { hook_event_name: name, session_id: session, cwd };
  const action = data.action || data.permission;
  if (name.startsWith("permission.asked") && typeof action === "string") body.tool_name = action;
  send(body);
}

export default {
  id: "lobby",
  async setup(ctx) {
    const fallback = ctx && ctx.location ? ctx.location.directory : undefined;
    (async () => {
      for await (const event of ctx.event.subscribe({ types: V2 })) {
        forward(event.type, event.data, event.location ? event.location.directory : undefined, fallback);
      }
    })().catch(() => {});
  },
  async server(input) {
    const fallback = input ? input.directory : undefined;
    return {
      event: async ({ event }) => {
        if (event && V1.includes(event.type)) forward(event.type, event.properties, undefined, fallback);
      },
    };
  },
};
`;
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

// configDir: OpenCode's own folder, ~/.config/opencode or $XDG_CONFIG_HOME/opencode. supportDir: Lobby's folder, which
// holds ingest-opencode.conf.
export function opencodeInstaller(opts: { configDir: string; supportDir: string }): HookInstaller & { file: string } {
  const folder = join(opts.configDir, "plugins");
  const file = join(folder, "lobby.js");
  const conf = join(opts.supportDir, "ingest-opencode.conf");

  // undefined for no file; false for a file that is not Lobby's.
  async function ours(): Promise<boolean | undefined> {
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch (error) {
      if (errorCode(error) === "ENOENT") return undefined;
      throw new Error(`Could not read OpenCode's plugin file: ${file}`);
    }
    return text.startsWith(`${OPENCODE_MARKER}\n`);
  }

  async function write(content: string): Promise<void> {
    const temp = join(dirname(file), `.${basename(file)}.${randomBytes(8).toString("hex")}.tmp`);
    const handle = await open(temp, "wx", 0o600);
    try {
      await handle.writeFile(content, "utf8");
      await handle.sync();
    } catch (error) {
      await handle.close();
      await rm(temp, { force: true });
      throw error;
    }
    await handle.close();
    try {
      await rename(temp, file);
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
  }

  return {
    file,

    async isInstalled() {
      return (await ours()) === true;
    },

    async plan() {
      return [
        `Lobby will add one file, its plugin, in ${folder}:`,
        "  lobby.js",
        "OpenCode loads it at its next start. It sends Lobby each session's id, folder and state, and the name of a",
        "permission it asks for. No prompt, reply, file or command leaves OpenCode.",
        `It reads Lobby's address from ${conf}.`,
        "No file of yours is changed. Disconnect deletes lobby.js.",
      ].join("\n");
    },

    async install() {
      const state = await ours();
      if (state === false) throw new Error(`OpenCode already has a plugin named lobby.js that is not Lobby's: ${file}`);
      const parent = await stat(opts.configDir).catch(() => undefined);
      if (!parent?.isDirectory()) throw new Error(`OpenCode's settings folder does not exist: ${opts.configDir}`);
      const text = opencodePlugin(conf);
      if (state === true && (await readFile(file, "utf8")) === text) return;
      await mkdir(folder, { recursive: true });
      await write(text);
    },

    async remove() {
      if ((await ours()) !== true) return;
      await rm(file, { force: true });
    },
  };
}
