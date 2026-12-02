// Check mode, `lobby check --tools`: the app loads one microapp's page and widget, each in a hidden view, records
// the tool names each registers, prints them as one line of JSON and exits. It opens no window and no endpoint,
// reads no config, and writes only to the temp profile index.ts set before ready, which it removes before it exits.
// Each view gets what a background page gets: the one sandboxed preload, the scheme's policy, the guard that holds
// it to its site and the network guard, with no domain. A registration is recorded and nothing of the page runs.
import { rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { app, protocol, session, WebContentsView } from "electron";
import { LOBBY_TOOL_REGISTER, LOBBY_TOOL_UNREGISTER } from "../shared/ipc";
import { callerCheck, handleFrameFor } from "./host/callers";
import { networkGuard } from "./host/network-guard";
import { handler, SCHEME } from "./host/scheme";
import { guard } from "./host/surfaces";
import type { CheckModeResult, PageTools } from "./microapps/check";
import { parseManifest, type Microapp } from "./microapps/manifest";
import { siteOf, type MicroappRegistry } from "./microapps/registry";

// A registered name is kept as at most its first 64 characters.
const MAX_NAME = 64;

interface View {
  key: "page" | "widget";
  file: string;
  view: WebContentsView;
  recorded: { node: number; token: string } | undefined;
  loaded: boolean;
  names: Set<string>;
}

export async function runCheckMode(deps: { folder: string; preload: string; pagesDir: string; designDir: string;
  waitMs: number; quietMs: number; maxNames: number }): Promise<void> {
  const { folder, preload, pagesDir, designDir, waitMs, quietMs, maxNames } = deps;
  const views: View[] = [];

  // Every exit, whatever happened: the views closed, then the temp profile removed, then the app gone at once.
  // Not app.exit or process.exit: both run Chromium's shutdown, which writes the profile again (Local State,
  // Preferences, Session Storage) after the last line of this file has run, so the folder would be left behind.
  // Node's own exit ends the process there, and its helper processes end with it.
  const exit = (code: number) => {
    for (const v of views) {
      const contents = v.view.webContents;
      if (!contents.isDestroyed()) contents.close();
    }
    rmSync(app.getPath("userData"), { recursive: true, force: true });
    (process as unknown as { reallyExit(code: number): never }).reallyExit(code);
  };

  try {
    let microapp: Microapp;
    try {
      microapp = parseManifest(JSON.parse(await readFile(join(folder, "lobby.json"), "utf8")), folder);
    } catch {
      return exit(1);
    }
    const registry: MicroappRegistry = { list: () => [microapp], get: (id) => (id === microapp.id ? microapp : undefined) };
    const site = `${SCHEME}://${siteOf(microapp.id)}`;

    protocol.handle(SCHEME, handler({ registry, pagesDir, designDir, domainsOf: () => [] }));
    // A view's main frame, by the node and token recorded at its first document, and no other frame.
    const viewOf = (frame: { frameTreeNodeId: number; frameToken: string } | null): View | undefined => {
      if (frame === null) return undefined;
      try {
        return views.find((v) => v.recorded !== undefined && v.recorded.node === frame.frameTreeNodeId && v.recorded.token === frame.frameToken);
      } catch {
        // A frame that is gone names none.
        return undefined;
      }
    };
    const microappOf = (frame: Parameters<typeof viewOf>[0]) => (viewOf(frame) === undefined ? undefined : microapp.id);
    const cancels = networkGuard({
      microappOf,
      domainsOf: () => [],
      resolve: async (name) => (await session.defaultSession.resolveHost(name)).endpoints.map((e) => e.address),
    });
    session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
      void cancels(details).then((cancel) => callback({ cancel }), () => callback({ cancel: true }));
    });
    session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
    session.defaultSession.setPermissionCheckHandler(() => false);

    let settle: () => void = () => undefined;
    const finished = new Promise<void>((resolve) => { settle = resolve; });
    let quiet: ReturnType<typeof setTimeout> | undefined;
    // Once every view has loaded, quietMs with no new name ends the wait.
    const idle = () => {
      if (!views.every((v) => v.loaded)) return;
      if (quiet !== undefined) clearTimeout(quiet);
      quiet = setTimeout(settle, quietMs);
    };

    // The only two calls a page has in check mode; every other is refused, as from any frame not named here.
    const check = callerCheck({ isBoard: () => false, microappOf, isSettings: () => false, isTasks: () => false });
    handleFrameFor("microapp", LOBBY_TOOL_REGISTER, check, (_caller, frame, name) => {
      const v = viewOf(frame);
      if (v === undefined || typeof name !== "string") return { ok: false };
      const kept = name.slice(0, MAX_NAME);
      if (!v.names.has(kept) && v.names.size < maxNames) {
        v.names.add(kept);
        idle();
      }
      return { ok: true };
    });
    // A name registered at any time counts, so an unregister changes nothing.
    handleFrameFor("microapp", LOBBY_TOOL_UNREGISTER, check, () => undefined);

    const files: { key: View["key"]; file: string }[] = [];
    if (microapp.page !== undefined) files.push({ key: "page", file: microapp.page });
    if (microapp.widget !== undefined) files.push({ key: "widget", file: microapp.widget.file });
    for (const { key, file } of files) {
      const view = new WebContentsView({
        webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false },
      });
      const v: View = { key, file, view, recorded: undefined, loaded: false, names: new Set() };
      views.push(v);
      const contents = view.webContents;
      contents.setWindowOpenHandler(() => ({ action: "deny" }));
      guard(contents, site);
      contents.on("did-frame-navigate", (_event, _url, _code, _status, isMainFrame) => {
        if (!isMainFrame || v.recorded !== undefined) return;
        try {
          const frame = contents.mainFrame;
          v.recorded = { node: frame.frameTreeNodeId, token: frame.frameToken };
        } catch {
          // A frame that is gone records nothing.
        }
      });
      const loaded = () => {
        v.loaded = true;
        idle();
      };
      contents.on("did-finish-load", loaded);
      contents.on("did-fail-load", (_event, _code, _description, _url, isMainFrame) => {
        if (isMainFrame) loaded();
      });
    }

    const wait = setTimeout(settle, waitMs);
    for (const { file, view } of views) {
      const path = file.split("/").map(encodeURIComponent).join("/");
      view.webContents.loadURL(`${site}/${path}`).catch(() => undefined);
    }
    await finished;
    clearTimeout(wait);
    if (quiet !== undefined) clearTimeout(quiet);

    const result: CheckModeResult = {};
    for (const v of views) {
      const seen: PageTools = { loaded: v.loaded, tools: [...v.names].sort() };
      result[v.key] = seen;
    }
    await new Promise<void>((resolve) => process.stdout.write(JSON.stringify(result) + "\n", () => resolve()));
    exit(0);
  } catch {
    exit(1);
  }
}
