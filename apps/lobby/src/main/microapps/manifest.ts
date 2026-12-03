// A microapp's lobby.json, read from outside input. Only the known fields are read; the rest are ignored.
import { posix } from "node:path";
import { parseSchema, type JsonSchema } from "./schema";

export type WidgetSize = "small" | "medium" | "large";
export type PermissionName = "sessions" | "agent-read" | "agent-act" | "commands"
  | "outside-tools" | "camera" | "microphone" | "shared-sessions";
export type PermissionKey = PermissionName | `domain:${string}` | `uses:${string}` | `folder:${number}`;
export interface ToolDef { name: string; description: string; inputSchema: JsonSchema }
export interface FolderAsk { purpose: string; write: boolean }
export interface Microapp {
  id: string; name: string; version: string; description: string;
  icon?: string; page?: string;                    // files inside the folder
  widget?: { file: string; sizes: WidgetSize[] };
  permissions: PermissionName[];                   // only "sessions": the one name a grant can hold today
  declared?: PermissionName[];                     // the known names beyond "sessions", in the manifest's order; shared-sessions last
  tools?: ToolDef[];
  uses?: { microapp: string; tools: string[] }[];
  network?: string[];                              // host names that pass isAllowedDomain
  folders?: FolderAsk[];                           // the key of the n-th is folder:<n>
  later?: { localProgram?: string };
  dir: string;                                     // the folder, set by the registry
}

// Its message names the field at fault and never a path.
export class ManifestError extends Error {}

export const MICROAPP_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const SIZES: readonly string[] = ["small", "medium", "large"];
// The names the permissions list may hold, in permissionsOf's fixed order. shared-sessions comes only from the
// sharedSessions field, never from that list, and is shown after them.
const NAMES: readonly PermissionName[] = ["sessions", "agent-read", "agent-act", "commands", "outside-tools", "camera", "microphone"];
const ORDER: readonly PermissionName[] = [...NAMES, "shared-sessions"];
export const TOOL_NAME = /^[a-z][a-z0-9_]{0,31}$/;
const LABEL = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

export function parseManifest(json: unknown, dir: string): Microapp {
  if (!isPlainObject(json)) throw new ManifestError("The manifest is not a JSON object.");
  const { id, name, version, description, icon, page, widget, permissions, tools, uses, network, folders, sharedSessions, service } = json;

  if (typeof id !== "string" || !MICROAPP_ID.test(id)) throw new ManifestError("The id is not valid.");
  if (typeof name !== "string" || name === "") throw new ManifestError("The name must be a non-empty string.");
  if (typeof version !== "string") throw new ManifestError("The version must be a string.");
  if (typeof description !== "string") throw new ManifestError("The description must be a string.");

  const m: Microapp = { id, name, version, description, permissions: [], dir };
  if (icon !== undefined) m.icon = file(icon, "icon");
  if (page !== undefined) m.page = file(page, "page");
  if (widget !== undefined) {
    if (!isPlainObject(widget)) throw new ManifestError("The widget must be an object with a file and sizes.");
    const sizes = widget.sizes;
    if (!Array.isArray(sizes) || sizes.length === 0) throw new ManifestError("The widget sizes must be a non-empty list.");
    for (const [i, size] of sizes.entries()) {
      if (typeof size !== "string" || !SIZES.includes(size)) throw new ManifestError("The widget sizes may hold only small, medium and large.");
      if (sizes.indexOf(size) !== i) throw new ManifestError("The widget sizes repeat a size.");
    }
    m.widget = { file: file(widget.file, "widget file"), sizes: [...sizes] as WidgetSize[] };
  }
  if (m.page === undefined && m.widget === undefined) throw new ManifestError("The manifest has neither a page nor a widget.");

  if (permissions !== undefined) {
    if (!Array.isArray(permissions)) throw new ManifestError("The permissions must be a list.");
    // A permission name this slice does not know is ignored.
    if (permissions.includes("sessions")) m.permissions = ["sessions"];
    const declared = NAMES.filter((p) => p !== "sessions" && permissions.includes(p))
      .sort((a, b) => permissions.indexOf(a) - permissions.indexOf(b));
    if (declared.length > 0) m.declared = declared;
  }

  // Each message below names its field and never repeats the refused value: it is the author's text.
  if (tools !== undefined) {
    if (!Array.isArray(tools)) throw new ManifestError("The tools must be a list.");
    const read: ToolDef[] = [];
    for (const t of tools) {
      if (!isPlainObject(t)) throw new ManifestError("Each of the tools must be an object with a name, a description and an inputSchema.");
      const { name: toolName, description: toolDescription, inputSchema } = t;
      if (typeof toolName !== "string" || !TOOL_NAME.test(toolName)) throw new ManifestError("A tools name must be a lower-case letter then up to 31 lower-case letters, digits or underscores.");
      if (read.some((r) => r.name === toolName)) throw new ManifestError("The tools repeat a name.");
      if (id.length + toolName.length > 50) throw new ManifestError("A tools name and the id together must be at most 50 characters.");
      if (typeof toolDescription !== "string" || toolDescription.length < 1 || toolDescription.length > 500) {
        throw new ManifestError("A tools description must be a string of 1 to 500 characters.");
      }
      if (inputSchema === undefined) throw new ManifestError("Each of the tools needs an inputSchema.");
      let schema: JsonSchema;
      try {
        schema = parseSchema(inputSchema);
      } catch (error) {
        throw error instanceof ManifestError ? new ManifestError(`A tools inputSchema is not valid: ${error.message}`) : error;
      }
      read.push({ name: toolName, description: toolDescription, inputSchema: schema });
    }
    if (read.length > 0) m.tools = read;
  }

  if (uses !== undefined) {
    if (!Array.isArray(uses)) throw new ManifestError("The uses must be a list.");
    const read: { microapp: string; tools: string[] }[] = [];
    for (const u of uses) {
      if (!isPlainObject(u)) throw new ManifestError("Each of the uses must be an object with a microapp and its tools.");
      const { microapp, tools: wanted } = u;
      if (typeof microapp !== "string" || !MICROAPP_ID.test(microapp) || microapp === id) {
        throw new ManifestError("Each of the uses must name another microapp by a valid id.");
      }
      if (read.some((r) => r.microapp === microapp)) throw new ManifestError("The uses name a microapp twice.");
      if (!Array.isArray(wanted) || wanted.length === 0 || !wanted.every((w) => typeof w === "string" && TOOL_NAME.test(w))) {
        throw new ManifestError("Each of the uses must list one or more valid tool names.");
      }
      read.push({ microapp, tools: [...wanted] });
    }
    if (read.length > 0) m.uses = read;
  }

  if (network !== undefined) {
    if (!Array.isArray(network)) throw new ManifestError("The network must be a list of host names.");
    for (const [i, host] of network.entries()) {
      if (!isAllowedDomain(host)) throw new ManifestError("The network holds a name that is not an allowed host name.");
      if (network.indexOf(host) !== i) throw new ManifestError("The network repeats a host name.");
    }
    if (network.length > 0) m.network = [...network];
  }

  if (folders !== undefined) {
    if (!Array.isArray(folders) || folders.length > 5) throw new ManifestError("The folders must be a list of at most 5.");
    const read: FolderAsk[] = [];
    for (const f of folders) {
      if (!isPlainObject(f)) throw new ManifestError("Each of the folders must be an object with a purpose and write.");
      const { purpose, write } = f;
      if (typeof purpose !== "string" || purpose.length < 1 || purpose.length > 200) {
        throw new ManifestError("Each of the folders needs a purpose of 1 to 200 characters.");
      }
      if (typeof write !== "boolean") throw new ManifestError("Each of the folders needs write set to true or false.");
      read.push({ purpose, write });
    }
    if (read.length > 0) m.folders = read;
  }

  if (sharedSessions !== undefined && sharedSessions !== true) throw new ManifestError("The sharedSessions may only be true.");
  if (service !== undefined && !inside(service)) {
    throw new ManifestError("The service must be a relative path to a folder inside the microapp's folder.");
  }
  if (sharedSessions === true) m.declared = [...(m.declared ?? []), "shared-sessions"];
  if (typeof service === "string") m.later = { localProgram: service };
  return m;
}

// Every key a microapp asks for: names in a fixed order, then domains, other microapps and folders in manifest order.
export function permissionsOf(m: Microapp): PermissionKey[] {
  const asked = [...m.permissions, ...(m.declared ?? [])];
  return [
    ...ORDER.filter((p) => asked.includes(p)),
    ...(m.network ?? []).map((host): PermissionKey => `domain:${host}`),
    ...(m.uses ?? []).map((u): PermissionKey => `uses:${u.microapp}`),
    ...(m.folders ?? []).map((_, n): PermissionKey => `folder:${n}`),
  ];
}

export function exposedToolName(id: string, tool: string): string {
  return `${id}__${tool}`;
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
  if (!inside(value) || value.endsWith("/")) throw new ManifestError(`The ${field} must be a relative path to a file inside the microapp's folder.`);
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
