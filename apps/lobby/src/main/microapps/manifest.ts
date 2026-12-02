// A microapp's lobby.json, read from outside input. Only the known fields are read; the rest are ignored.
import { posix } from "node:path";

export type WidgetSize = "small" | "medium" | "large";
export type PermissionName = "sessions";
export interface Microapp {
  id: string; name: string; version: string; description: string;
  icon?: string; page?: string;                    // files inside the folder
  widget?: { file: string; sizes: WidgetSize[] };
  permissions: PermissionName[];
  dir: string;                                     // the folder, set by the registry
}

// Its message names the field at fault and never a path.
export class ManifestError extends Error {}

export const MICROAPP_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const SIZES: readonly string[] = ["small", "medium", "large"];

export function parseManifest(json: unknown, dir: string): Microapp {
  if (!isPlainObject(json)) throw new ManifestError("The manifest is not a JSON object.");
  const { id, name, version, description, icon, page, widget, permissions } = json;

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
  }
  return m;
}

// The check is on the text alone: a relative POSIX path that names a file inside the folder.
function file(value: unknown, field: string): string {
  const ok = typeof value === "string" && value !== "" && !value.includes("\\") && !value.includes("\0")
    && !value.startsWith("/") && !value.split("/").includes("..") && !value.endsWith("/")
    && posix.normalize(value) !== ".";
  if (!ok) throw new ManifestError(`The ${field} must be a relative path to a file inside the microapp's folder.`);
  return value;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
