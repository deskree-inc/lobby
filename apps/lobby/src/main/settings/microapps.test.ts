import type { IpcMainInvokeEvent, WebFrameMain } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { callerCheck } from "../host/callers";
import type { Launcher } from "../launcher";
import type { Drafts } from "../microapps/drafts";
import type { Staged } from "../microapps/importer";
import type { MicroappSettings } from "../microapps/settings";

type Handler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;
const handlers = new Map<string, Handler>();

vi.mock("electron", () => ({
  ipcMain: {
    handle: vi.fn((channel: string, fn: Handler) => {
      if (handlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`);
      handlers.set(channel, fn);
    }),
    removeHandler: vi.fn((channel: string) => {
      handlers.delete(channel);
    }),
    on: vi.fn(),
  },
}));

const { registerMicroappChannels } = await import("./microapps");

const REFUSED = "This call is not allowed from this page.";

// Each channel with arguments of the right types, as the settings view's page would send them.
const CALLS: Record<string, unknown[]> = {
  "settings:microapps": [],
  "settings:set-permission": ["notes", "sessions", true],
  "settings:set-cap": ["notes", 5],
  "settings:usage": [],
  "settings:choose-folder-for": ["notes", 0],
  "settings:forget-always-run": ["notes", ["ls"]],
  "settings:choose-folder-to-import": [],
  "settings:import-dropped-folder": ["/made-up/folder"],
  "settings:choose-artifact": [],
  "settings:import-dropped-artifact": ["/made-up/page.html"],
  "settings:import-artifact-link": ["https://claude.ai/artifact/made-up", false],
  "settings:stop-artifact-link": [],
  "settings:import-git": ["https://example.com/made-up.git", "sub"],
  "settings:approve-import": ["token", ["sessions"]],
  "settings:discard-import": ["token"],
  "settings:check-for-update": ["notes"],
  "settings:update-all": [],
  "settings:update-all-state": [],
  "settings:remove-microapp": ["notes"],
  "settings:start-draft": ["A made-up tea timer"],
  "settings:stage-draft": ["1"],
  "settings:launcher-status": [],
  "settings:install-launcher": [],
  "settings:remove-launcher": [],
};

// Stand-in frames, told apart by their place and token only.
const boardFrame = { frameTreeNodeId: 1, frameToken: "board" } as unknown as WebFrameMain;
const widgetFrame = { frameTreeNodeId: 2, frameToken: "widget" } as unknown as WebFrameMain;
const settingsFrame = { frameTreeNodeId: 3, frameToken: "settings" } as unknown as WebFrameMain;

const STAGED = { token: "t", id: "notes", name: "Notes", version: "1.0.0", description: "", source: { kind: "folder" },
  heading: "", asks: [], findings: [] } as unknown as Staged;
const STATUS = { installed: false, path: "/made-up/bin/lobby", onPath: true };

function standIns() {
  const microapps = {
    list: vi.fn(() => []),
    setPermission: vi.fn(async () => ({ ok: true }) as const),
    setCap: vi.fn(async () => ({ ok: true }) as const),
    chooseFolder: vi.fn(async () => ({ ok: true }) as const),
    forgetAlwaysRun: vi.fn(async () => {}),
    stageFolder: vi.fn(async () => STAGED),
    stageGit: vi.fn(async () => STAGED),
    stageArtifact: vi.fn(async () => STAGED),
    approve: vi.fn(async () => ({ ok: true, id: "notes" }) as const),
    discard: vi.fn(async () => {}),
    checkForUpdate: vi.fn(async () => STAGED),
    updateAll: vi.fn(() => {}),
    updateAllState: vi.fn(() => ({})),
    remove: vi.fn(async () => ({ ok: true }) as const),
    onChange: vi.fn(() => () => {}),
  };
  const drafts = {
    start: vi.fn(async () => ({ ok: true, draft: "1", sessionId: "session-1" }) as const),
    stage: vi.fn(async () => STAGED),
  };
  const launcher = { status: vi.fn(async () => STATUS), install: vi.fn(async () => STATUS), remove: vi.fn(async () => STATUS) };
  const chooseFolder = vi.fn(async (): Promise<string | null> => "/made-up/chosen");
  const chooseArtifact = vi.fn(async (): Promise<string | null> => "/made-up/page.html");
  const usage = vi.fn((): unknown => []);
  const openTasks = vi.fn();
  const stopArtifactLink = vi.fn();
  return { microapps, drafts, launcher, chooseFolder, chooseArtifact, stopArtifactLink, usage, openTasks };
}

function make() {
  const s = standIns();
  const check = callerCheck({
    isBoard: (f) => f === boardFrame,
    microappOf: (f) => (f === widgetFrame ? "sessions-probe" : undefined),
    isSettings: (f) => f === settingsFrame,
    isTasks: () => false,
    isTransport: () => false,
  });
  const names = registerMicroappChannels({
    check,
    microapps: s.microapps as unknown as MicroappSettings,
    drafts: s.drafts as unknown as Pick<Drafts, "start" | "stage">,
    launcher: s.launcher as unknown as Launcher,
    chooseFolder: s.chooseFolder,
    chooseArtifact: s.chooseArtifact,
    stopArtifactLink: s.stopArtifactLink,
    usage: s.usage,
    openTasks: s.openTasks,
  });
  const asked = () => [...Object.values(s.microapps), ...Object.values(s.drafts), ...Object.values(s.launcher), s.chooseFolder, s.chooseArtifact, s.stopArtifactLink, s.usage]
    .filter((fn) => fn.mock.calls.length > 0);
  return { names, asked, ...s };
}

const call = (channel: string, senderFrame: unknown, ...args: unknown[]) =>
  Promise.resolve().then(() => handlers.get(channel)!({ senderFrame } as IpcMainInvokeEvent, ...args));

beforeEach(() => {
  handlers.clear();
});

describe("settings channels for microapps", () => {
  it("every new channel is registered for the settings caller only", async () => {
    const { names, asked } = make();
    expect([...names].sort()).toEqual(Object.keys(CALLS).sort());
    expect([...handlers.keys()].sort()).toEqual(Object.keys(CALLS).sort());
    expect(names).not.toContain("settings:microapps-changed");

    for (const [channel, args] of Object.entries(CALLS)) {
      for (const frame of [boardFrame, widgetFrame, null]) {
        await expect(call(channel, frame, ...args), channel).rejects.toThrow(REFUSED);
      }
    }
    expect(asked()).toEqual([]);

    // Each is answered for the settings frame.
    for (const [channel, args] of Object.entries(CALLS)) {
      const outcome = await call(channel, settingsFrame, ...args).then(() => "answered", (e: Error) => e.message);
      expect(outcome, channel).toBe("answered");
    }
  });

  it("a call from the board's frame or a widget's frame is refused and no service is asked", async () => {
    const { asked } = make();
    for (const [channel, args] of Object.entries(CALLS)) {
      for (const frame of [boardFrame, widgetFrame]) {
        await expect(call(channel, frame, ...args), channel).rejects.toThrow(REFUSED);
      }
    }
    expect(asked()).toEqual([]);
  });

  it("startDraft and installLauncher from the board's frame are refused", async () => {
    const { drafts, launcher } = make();
    await expect(call("settings:start-draft", boardFrame, "A made-up tea timer")).rejects.toThrow(REFUSED);
    await expect(call("settings:install-launcher", boardFrame)).rejects.toThrow(REFUSED);
    expect(drafts.start).not.toHaveBeenCalled();
    expect(launcher.install).not.toHaveBeenCalled();
  });

  it("a settings call reaches its service and gives the plan's shape", async () => {
    const s = make();
    const started = await call("settings:start-draft", settingsFrame, "A made-up tea timer");
    expect(started).toStrictEqual({ ok: true, draft: "1" });
    expect(s.drafts.start).toHaveBeenCalledWith("A made-up tea timer");

    s.microapps.setPermission.mockResolvedValueOnce({ ok: false, reason: "R" } as never);
    await expect(call("settings:set-permission", settingsFrame, "notes", "sessions", true)).rejects.toThrow("R");

    s.chooseFolder.mockResolvedValueOnce(null);
    await expect(call("settings:choose-folder-to-import", settingsFrame)).resolves.toBeNull();
    expect(s.microapps.stageFolder).not.toHaveBeenCalled();

    s.chooseFolder.mockResolvedValueOnce(null);
    await expect(call("settings:choose-folder-for", settingsFrame, "notes", 0)).resolves.toBeUndefined();
    expect(s.microapps.chooseFolder).not.toHaveBeenCalled();

    // A chosen folder reaches the service with the id and index it was asked for.
    await expect(call("settings:choose-folder-for", settingsFrame, "notes", 0)).resolves.toBeUndefined();
    expect(s.microapps.chooseFolder).toHaveBeenCalledWith("notes", 0, "/made-up/chosen");
    await expect(call("settings:choose-folder-to-import", settingsFrame)).resolves.toBe(STAGED);
    expect(s.microapps.stageFolder).toHaveBeenCalledWith("/made-up/chosen");

    // A Claude artifact's file, chosen or dropped; a dialog closed with nothing chosen stages nothing.
    s.chooseArtifact.mockResolvedValueOnce(null);
    await expect(call("settings:choose-artifact", settingsFrame)).resolves.toBeNull();
    expect(s.microapps.stageArtifact).not.toHaveBeenCalled();
    await expect(call("settings:choose-artifact", settingsFrame)).resolves.toBe(STAGED);
    expect(s.microapps.stageArtifact).toHaveBeenLastCalledWith({ path: "/made-up/page.html" });

    // A refusal the plan's type carries as a value is given back, not thrown.
    s.drafts.start.mockResolvedValueOnce({ ok: false, reason: "R" } as never);
    await expect(call("settings:start-draft", settingsFrame, "x")).resolves.toStrictEqual({ ok: false, reason: "R" });
    s.microapps.remove.mockResolvedValueOnce({ ok: false, reason: "R" } as never);
    await expect(call("settings:remove-microapp", settingsFrame, "notes")).resolves.toStrictEqual({ ok: false, reason: "R" });

    // Wrong types are refused before anything is asked.
    const before = s.asked().map((fn) => fn.mock.calls.length);
    for (const [channel, args] of [
      ["settings:set-cap", ["a", "5"]],
      ["settings:set-cap", [1, 5]],
      ["settings:set-permission", ["notes", "sessions", "yes"]],
      ["settings:choose-folder-for", ["notes", -1]],
      ["settings:choose-folder-for", ["notes", 1.5]],
      ["settings:forget-always-run", ["notes", "ls"]],
      ["settings:forget-always-run", ["notes", ["ls", 1]]],
      ["settings:import-dropped-folder", [""]],
      ["settings:import-dropped-folder", ["relative/folder"]],
      ["settings:import-artifact-link", [7, false]],
      ["settings:import-artifact-link", ["https://claude.ai/artifact/made-up"]],
      ["settings:import-dropped-artifact", [""]],
      ["settings:import-dropped-artifact", ["relative/page.html"]],
      ["settings:import-git", ["https://example.com/made-up.git", 1]],
      ["settings:approve-import", ["token", "sessions"]],
      ["settings:start-draft", [42]],
      ["settings:stage-draft", [1]],
    ] as [string, unknown[]][]) {
      await expect(call(channel, settingsFrame, ...args), `${channel} ${JSON.stringify(args)}`).rejects.toThrow();
    }
    expect(s.asked().map((fn) => fn.mock.calls.length)).toEqual(before);

    // setCap with null removes the cap, and importGit without a subfolder passes none.
    await call("settings:set-cap", settingsFrame, "notes", null);
    expect(s.microapps.setCap).toHaveBeenLastCalledWith("notes", null);
    await call("settings:import-git", settingsFrame, "https://example.com/made-up.git");
    expect(s.microapps.stageGit).toHaveBeenLastCalledWith("https://example.com/made-up.git", undefined);
  });

  it("a startDraft that succeeds opens the task view, and a refused one opens nothing", async () => {
    const started = make();
    await expect(call("settings:start-draft", settingsFrame, "A made-up tea timer")).resolves.toStrictEqual({ ok: true, draft: "1" });
    expect(started.openTasks).toHaveBeenCalledTimes(1);

    // Each case registers the channels afresh.
    handlers.clear();
    const refused = make();
    refused.drafts.start.mockResolvedValueOnce({ ok: false, reason: "R" } as never);
    await expect(call("settings:start-draft", settingsFrame, "A made-up tea timer")).resolves.toStrictEqual({ ok: false, reason: "R" });
    expect(refused.openTasks).not.toHaveBeenCalled();

    handlers.clear();
    const board = make();
    await expect(call("settings:start-draft", boardFrame, "A made-up tea timer")).rejects.toThrow(REFUSED);
    expect(board.drafts.start).not.toHaveBeenCalled();
    expect(board.openTasks).not.toHaveBeenCalled();
  });

  it("a service's own error reaches the page as Lobby's words", async () => {
    const s = make();
    const raw = () => { throw new Error("EACCES: permission denied, open '/tmp/x/y'"); };
    for (const fn of [...Object.values(s.microapps), ...Object.values(s.drafts), ...Object.values(s.launcher), s.chooseFolder, s.chooseArtifact, s.stopArtifactLink, s.usage]) {
      fn.mockImplementation(raw as never);
    }
    for (const [channel, args] of Object.entries(CALLS)) {
      const error = await call(channel, settingsFrame, ...args).then(() => undefined, (e: Error) => e);
      expect(error, channel).toBeInstanceOf(Error);
      expect(error!.message, channel).not.toContain("EACCES");
      expect(error!.message, channel).not.toContain("/tmp/x/y");
    }
  });
});
