// The installed microapps: one folder each, read once when the registry is made.
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { parseManifest, type Microapp } from "./manifest";

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/; // the manifest's id pattern

export interface MicroappRegistry { list(): Microapp[]; get(id: string): Microapp | undefined }

export async function folderRegistry(dir: string): Promise<MicroappRegistry> {
  let names: string[];
  try {
    names = (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  } catch {
    names = [];
  }
  const byId = new Map<string, Microapp>();
  for (const name of names) {
    const folder = join(dir, name);
    let m: Microapp;
    try {
      m = parseManifest(JSON.parse(await readFile(join(folder, "lobby.json"), "utf8")), folder);
    } catch {
      continue; // a missing, unreadable or refused manifest leaves this folder out and no other
    }
    if (!byId.has(m.id)) byId.set(m.id, m);
  }
  const apps = [...byId.values()];
  return { list: () => [...apps], get: (id) => byId.get(id) };
}

// Each microapp's pages are served from a site of its own.
export function siteOf(id: string): string {
  return `m-${id}`;
}

export function idOfSite(host: string): string | undefined {
  if (!host.startsWith("m-")) return undefined;
  const id = host.slice(2);
  return ID.test(id) ? id : undefined;
}
