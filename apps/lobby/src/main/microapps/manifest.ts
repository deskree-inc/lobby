// A microapp's lobby.json, read from outside input. Only the known fields are read; the rest are ignored.
import { posix } from "node:path";
import { parseSchema, type JsonSchema } from "./schema";

export type WidgetSize = "small" | "medium" | "large";
// The sizes a microapp can take on the board: its widget's, or one cell for the tile Lobby draws for one with no
// widget of its own (ADR 0089).
export const boardSizes = (m: { widget?: { sizes: WidgetSize[] } }): WidgetSize[] => [...(m.widget?.sizes ?? ["small" as const])];
export type PermissionName = "sessions" | "agent-read" | "agent-act" | "agent-projects" | "commands" | "servers"
  | "outside-tools" | "camera" | "microphone" | "screen" | "peer-connections" | "speech" | "desk" | "notifications" | "background" | "shared-sessions";
export type PermissionKey = PermissionName | `domain:${string}` | "local" | `uses:${string}` | `folder:${number}`;
// waits: the tool may take until the person answers, up to Lobby's longer limit for such a tool (ADR 0068).
export interface ToolDef { name: string; description: string; inputSchema: JsonSchema; waits?: true }
export interface FolderAsk { purpose: string; write: boolean }
export interface Microapp {
  id: string; name: string; version: string; description: string;
  icon?: string; page?: string;                    // files inside the folder
  widget?: { file: string; sizes: WidgetSize[] };
  permissions: PermissionName[];                   // only "sessions": the one name a grant can hold today
  declared?: PermissionName[];                     // the known names beyond "sessions", in the manifest's order; shared-sessions last
  tools?: ToolDef[];
  uses?: { microapp: string; tools: string[]; events?: string[] }[];   // events: the other app's events it hears (ADR 0068)
  events?: string[];                               // the names of the events it publishes (ADR 0068)
  wake?: { every: number };                        // minutes between wakes of its page, under "background" (ADR 0068)
  network?: string[];                              // host names that pass isAllowedDomain
  local?: number[];                                // ports on this Mac that main may send requests to, all under one switch, "local"
  folders?: FolderAsk[];                           // the key of the n-th is folder:<n>
  later?: { localProgram?: string };
  ownSessionControls?: true;                       // "sessionControls": "page": its page shows them, so Lobby's bar does not (ADR 0052)
  dir: string;                                     // the folder, set by the registry
}

// Its message names the field at fault and never a path.
export class ManifestError extends Error {}

export const MICROAPP_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const SIZES: readonly string[] = ["small", "medium", "large"];
// The names the permissions list may hold, in permissionsOf's fixed order. shared-sessions comes only from the
// sharedSessions field, never from that list, and is shown after them.
const NAMES: readonly PermissionName[] = ["sessions", "agent-read", "agent-act", "agent-projects", "commands", "servers", "outside-tools", "camera", "microphone", "screen", "peer-connections", "speech", "desk", "notifications", "background"];
const ORDER: readonly PermissionName[] = [...NAMES, "shared-sessions"];
export const TOOL_NAME = /^[a-z][a-z0-9_]{0,31}$/;
// An event's name: lower-case words joined by - or _, as "note-added".
export const EVENT_NAME = /^[a-z][a-z0-9_-]{0,31}$/;
const MAX_EVENTS = 16;
const LABEL = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

export function parseManifest(json: unknown, dir: string): Microapp {
  if (!isPlainObject(json)) throw new ManifestError("lobby.json isn't a JSON object.");
  const { id, name, version, description, icon, page, widget, permissions, tools, uses, events, wake, network, local, folders, sharedSessions, sessionControls, service } = json;

  if (typeof id !== "string" || !MICROAPP_ID.test(id)) throw new ManifestError("The \"id\" in lobby.json isn't valid.");
  if (typeof name !== "string" || name === "") throw new ManifestError("lobby.json has no \"name\".");
  if (typeof version !== "string") throw new ManifestError("The \"version\" in lobby.json must be text.");
  if (typeof description !== "string") throw new ManifestError("The \"description\" in lobby.json must be text.");

  const m: Microapp = { id, name, version, description, permissions: [], dir };
  if (icon !== undefined) m.icon = file(icon, "icon");
  if (page !== undefined) m.page = file(page, "page");
  if (widget !== undefined) {
    if (!isPlainObject(widget)) throw new ManifestError("The \"widget\" in lobby.json needs a file and sizes.");
    const sizes = widget.sizes;
    if (!Array.isArray(sizes) || sizes.length === 0) throw new ManifestError("The widget in lobby.json needs at least one size.");
    for (const [i, size] of sizes.entries()) {
      if (typeof size !== "string" || !SIZES.includes(size)) throw new ManifestError("Widget sizes can only be small, medium or large.");
      if (sizes.indexOf(size) !== i) throw new ManifestError("The widget in lobby.json lists a size twice.");
    }
    m.widget = { file: file(widget.file, "widget file"), sizes: [...sizes] as WidgetSize[] };
  }
  if (m.page === undefined && m.widget === undefined) throw new ManifestError("lobby.json names no page or widget.");

  if (permissions !== undefined) {
    if (!Array.isArray(permissions)) throw new ManifestError("The \"permissions\" in lobby.json must be a list.");
    // A permission name this slice does not know is ignored.
    if (permissions.includes("sessions")) m.permissions = ["sessions"];
    const declared = NAMES.filter((p) => p !== "sessions" && permissions.includes(p))
      .sort((a, b) => permissions.indexOf(a) - permissions.indexOf(b));
    if (declared.length > 0) m.declared = declared;
  }

  // Each message below names its field and never repeats the refused value: it is the author's text.
  if (tools !== undefined) {
    if (!Array.isArray(tools)) throw new ManifestError("The \"tools\" in lobby.json must be a list.");
    const read: ToolDef[] = [];
    for (const t of tools) {
      if (!isPlainObject(t)) throw new ManifestError("Each tool in lobby.json needs a name, a description and an inputSchema.");
      const { name: toolName, description: toolDescription, inputSchema, waits } = t;
      if (typeof toolName !== "string" || !TOOL_NAME.test(toolName)) throw new ManifestError("A tool name in lobby.json isn't allowed. Use lowercase letters, digits and _.");
      if (read.some((r) => r.name === toolName)) throw new ManifestError("lobby.json has two tools with the same name.");
      if (id.length + toolName.length > 50) throw new ManifestError("A tool name and the app's id together are over 50 characters.");
      if (typeof toolDescription !== "string" || toolDescription.length < 1 || toolDescription.length > 500) {
        throw new ManifestError("A tool's description in lobby.json must be 1 to 500 characters.");
      }
      if (inputSchema === undefined) throw new ManifestError("A tool in lobby.json has no inputSchema.");
      let schema: JsonSchema;
      try {
        schema = parseSchema(inputSchema);
      } catch (error) {
        throw error instanceof ManifestError ? new ManifestError(`A tool's inputSchema in lobby.json isn't valid: ${error.message}`) : error;
      }
      if (waits !== undefined && waits !== true) throw new ManifestError("A tool's \"waits\" in lobby.json can only be true.");
      read.push({ name: toolName, description: toolDescription, inputSchema: schema, ...(waits === true ? { waits: true as const } : {}) });
    }
    if (read.length > 0) m.tools = read;
  }

  if (uses !== undefined) {
    if (!Array.isArray(uses)) throw new ManifestError("The \"uses\" in lobby.json must be a list.");
    const read: { microapp: string; tools: string[]; events?: string[] }[] = [];
    for (const u of uses) {
      if (!isPlainObject(u)) throw new ManifestError("Each entry in \"uses\" needs a microapp and its tools.");
      const { microapp, tools: wanted, events: heard } = u;
      if (typeof microapp !== "string" || !MICROAPP_ID.test(microapp) || microapp === id) {
        throw new ManifestError("An entry in \"uses\" doesn't name another app by a valid id.");
      }
      if (read.some((r) => r.microapp === microapp)) throw new ManifestError("\"uses\" in lobby.json names an app twice.");
      // tools may be left out, or empty, only by an entry that hears events.
      const toolList = wanted === undefined ? [] : wanted;
      if (!Array.isArray(toolList) || !toolList.every((w) => typeof w === "string" && TOOL_NAME.test(w))) {
        throw new ManifestError("An entry in \"uses\" has a tool name that isn't valid.");
      }
      if (heard !== undefined && (!Array.isArray(heard) || heard.length > MAX_EVENTS || !heard.every((e) => typeof e === "string" && EVENT_NAME.test(e)))) {
        throw new ManifestError(`An entry in "uses" has events that aren't a list of at most ${MAX_EVENTS} valid event names.`);
      }
      if (toolList.length === 0 && (heard === undefined || heard.length === 0)) {
        throw new ManifestError("An entry in \"uses\" needs at least one valid tool name or event.");
      }
      read.push({ microapp, tools: [...toolList], ...(heard !== undefined && heard.length > 0 ? { events: [...new Set(heard as string[])] } : {}) });
    }
    if (read.length > 0) m.uses = read;
  }

  if (events !== undefined) {
    if (!Array.isArray(events) || events.length > MAX_EVENTS) throw new ManifestError(`The "events" in lobby.json must be a list of at most ${MAX_EVENTS} names.`);
    for (const [i, e] of events.entries()) {
      if (typeof e !== "string" || !EVENT_NAME.test(e)) throw new ManifestError("An event name in lobby.json isn't allowed. Use lowercase letters, digits, - and _.");
      if (events.indexOf(e) !== i) throw new ManifestError("lobby.json lists an event twice.");
    }
    if (events.length > 0) m.events = [...events] as string[];
  }

  if (wake !== undefined) {
    const every = isPlainObject(wake) ? wake.every : undefined;
    if (!Number.isInteger(every) || (every as number) < 5 || (every as number) > 1440) {
      throw new ManifestError("The \"wake\" in lobby.json needs \"every\": a whole number of minutes from 5 to 1440.");
    }
    if (!(m.declared ?? []).includes("background")) throw new ManifestError("The \"wake\" in lobby.json needs \"background\" in its permissions.");
    m.wake = { every: every as number };
  }

  if (network !== undefined) {
    if (!Array.isArray(network)) throw new ManifestError("The \"network\" in lobby.json must be a list of addresses.");
    for (const [i, host] of network.entries()) {
      if (!isAllowedDomain(host)) throw new ManifestError("lobby.json's \"network\" has an address that isn't a public host.");
      if (network.indexOf(host) !== i) throw new ManifestError("lobby.json's \"network\" lists an address twice.");
    }
    if (network.length > 0) m.network = [...network];
  }

  if (local !== undefined) {
    if (!Array.isArray(local) || local.length > 5) throw new ManifestError("The \"local\" in lobby.json must be a list of at most 5 ports.");
    for (const [i, port] of local.entries()) {
      if (!isLocalPort(port)) throw new ManifestError("lobby.json's \"local\" has a port that isn't from 1024 to 65535.");
      if (local.indexOf(port) !== i) throw new ManifestError("lobby.json's \"local\" lists a port twice.");
    }
    if (local.length > 0) m.local = [...local];
  }

  if (folders !== undefined) {
    if (!Array.isArray(folders) || folders.length > 5) throw new ManifestError("lobby.json asks for more than 5 folders.");
    const read: FolderAsk[] = [];
    for (const f of folders) {
      if (!isPlainObject(f)) throw new ManifestError("Each folder in lobby.json needs a purpose and write.");
      const { purpose, write } = f;
      if (typeof purpose !== "string" || purpose.length < 1 || purpose.length > 200) {
        throw new ManifestError("A folder's purpose in lobby.json must be 1 to 200 characters.");
      }
      if (typeof write !== "boolean") throw new ManifestError("A folder in lobby.json needs write set to true or false.");
      read.push({ purpose, write });
    }
    if (read.length > 0) m.folders = read;
  }

  if (sharedSessions !== undefined && sharedSessions !== true) throw new ManifestError("\"sharedSessions\" in lobby.json can only be true.");
  if (sessionControls !== undefined && sessionControls !== "page") throw new ManifestError("\"sessionControls\" in lobby.json can only be \"page\".");
  if (sessionControls !== undefined && sharedSessions !== true) throw new ManifestError("\"sessionControls\" in lobby.json needs \"sharedSessions\": true.");
  if (service !== undefined && !inside(service)) {
    throw new ManifestError("The \"service\" in lobby.json must be a folder inside this app's folder.");
  }
  if (sharedSessions === true) m.declared = [...(m.declared ?? []), "shared-sessions"];
  if (typeof service === "string") m.later = { localProgram: service };
  if (sessionControls === "page") m.ownSessionControls = true;
  return m;
}

// Every key a microapp asks for: names in a fixed order, then domains, other microapps and folders in manifest order.
export function permissionsOf(m: Microapp): PermissionKey[] {
  const asked = [...m.permissions, ...(m.declared ?? [])];
  return [
    ...ORDER.filter((p) => asked.includes(p)),
    ...(m.network ?? []).map((host): PermissionKey => `domain:${host}`),
    ...(m.local ? ["local" as const] : []),
    ...(m.uses ?? []).map((u): PermissionKey => `uses:${u.microapp}`),
    ...(m.folders ?? []).map((_, n): PermissionKey => `folder:${n}`),
  ];
}

export function exposedToolName(id: string, tool: string): string {
  return `${id}__${tool}`;
}

// A port a program of the person's own may listen on: not one of the system's, below 1024.
export function isLocalPort(port: unknown): port is number {
  return Number.isInteger(port) && (port as number) >= 1024 && (port as number) <= 65_535;
}

// A positive grammar, never a deny-list: lower-case DNS labels, at least two, and no name that stays on this
// machine or its network. The URL standard reads a host as an IPv4 address when its last label is a number,
// all digits or 0x then hex digits (127.0.0.0x1 is 127.0.0.1), so the last label must hold a letter and must
// not start with 0x.
export function isAllowedDomain(host: string): boolean {
  if (typeof host !== "string" || host.length < 1 || host.length > 253) return false;
  const labels = host.split(".");
  if (labels.length < 2 || !labels.every((l) => l.length <= 63 && LABEL.test(l))) return false;
  const last = labels[labels.length - 1]!;
  if (!/[a-z]/.test(last) || last.startsWith("0x")) return false;
  return !["local", "localhost", "internal", "test"].includes(last);
}

// The check is on the text alone: a relative POSIX path that names a file inside the folder.
function file(value: unknown, field: string): string {
  if (!inside(value) || value.endsWith("/")) throw new ManifestError(`The ${field} in lobby.json must be a file inside this app's folder.`);
  return value;
}

// A relative POSIX path to something inside the folder, other than the folder itself.
function inside(value: unknown): value is string {
  return typeof value === "string" && value !== "" && !value.includes("\\") && !value.includes("\0")
    && !value.startsWith("/") && !value.split("/").includes("..") && ![".", "./"].includes(posix.normalize(value));
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
