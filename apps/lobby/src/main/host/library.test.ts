import type { IpcMainInvokeEvent, WebFrameMain } from "electron";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Servers } from "../servers";
import type { SessionEvent, Sessions } from "../sessions/service";

// Electron's ipcMain stood in for: each registered channel's handler is kept, so a test can send a call from a chosen
// frame. The session service, its settings, the dialog and the servers service are fakes, so what open does before and
// after the person's answer can be held still and looked at, and what reaches the servers service is seen.
const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>();
vi.mock("electron", () => ({
  clipboard: { writeText: vi.fn() },
  ipcMain: {
    handle: vi.fn((channel: string, fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) => {
      handlers.set(channel, fn);
    }),
  },
}));

const { startLibrary } = await import("./library");

const SESSION = "a".repeat(32);
const DECLINED = { ok: false, reason: "Opening a session was not allowed." };
const ASKING = { ok: false, reason: "Lobby is already asking the person about opening a session." };
const NOT_ALLOWED = "This call is not allowed from this page.";

interface Frame { frameTreeNodeId: number; frameToken: string; sent: [string, unknown][]; send(channel: string, message: unknown): void }
const frameOf = (node: number): Frame => {
  const f: Frame = { frameTreeNodeId: node, frameToken: "t", sent: [], send: (channel, message) => f.sent.push([channel, message]) };
  return f;
};

function setup() {
  handlers.clear();
  const widget = frameOf(1);
  const page = frameOf(2);
  const hostFrame = frameOf(3);
  const backgroundFrame = frameOf(4);
  const otherWidget = frameOf(5);
  // (a frame the check knows no microapp for)
  const stranger = frameOf(9);
  const microappOf = new Map<Frame, string>([[widget, "probe"], [page, "probe"], [hostFrame, "probe"], [backgroundFrame, "probe"], [otherWidget, "other"]]);

  const switches = new Set(["probe", "other"]);
  const projectsOn = new Set(["probe"]);
  const agentStarts: { id: string; req: unknown }[] = [];
  const agent = {
    start: vi.fn(async (id: string, req: unknown) => {
      agentStarts.push({ id, req });
      return { ok: true as const, taskId: `task-${agentStarts.length}` };
    }),
    followUp: vi.fn(), end: vi.fn(), cancel: vi.fn(), cancelAll: vi.fn(),
  };
  const projects = { list: async () => [{ id: "p", name: "p", places: [{ folder: "/projects/app", branch: null, worktree: false }], harnesses: [] }] };
  const localOn = new Set(["probe", "other"]);
  const declared: number[] = [];
  const serversOn = new Set(["probe", "other"]);
  const servers = {
    board: vi.fn(async (_caller: string) => ({ projects: [], quiet: 0, totals: { running: 0, over24h: 0, rss: 0, cpu: 0 } })),
    start: vi.fn(async () => ({ ok: true as const })),
    stop: vi.fn(async () => true),
    stopAll: vi.fn(async () => 1),
    isProjectFolder: vi.fn(async () => true),
  };
  const removing = new Set<string>();
  let relay: string | undefined = "wss://relay.example.com";
  let live: { session: string } | undefined;
  const pageListeners: ((e: SessionEvent) => void)[] = [];
  const hostListeners: ((e: SessionEvent) => void)[] = [];
  const sessions = {
    open: vi.fn(async (id: string) => {
      if (removing.has(id)) return { ok: false as const, reason: "That microapp is being removed." };
      if (!switches.has(id)) return { ok: false as const, reason: "The Shared sessions switch is off for this microapp. Turn it on in Settings › Microapps." };
      if (live) return { ok: false as const, reason: "That microapp is already in a session." };
      if (relay === undefined) return { ok: false as const, reason: "Set a relay in settings first." };
      live = { session: SESSION };
      return { ok: true as const, session: SESSION };
    }),
    of: vi.fn(() => (live ? { session: live.session, role: "host" as const, you: 0, state: "live" as const, people: [{ participant: 0, name: "Ada" }], path: "relay" as const } : undefined)),
    inSession: vi.fn(() => live !== undefined),
    fromPage: vi.fn(() => ({ ok: true as const })),
    fromHost: vi.fn(() => ({ ok: true as const })),
    onPage: vi.fn((_id: string, cb: (e: SessionEvent) => void) => {
      pageListeners.push(cb);
      return () => undefined;
    }),
    onHost: vi.fn((_session: string, cb: (e: SessionEvent) => void) => {
      hostListeners.push(cb);
      return () => undefined;
    }),
    remove: vi.fn(),
    leave: vi.fn(async () => {
      live = undefined;
    }),
    // (the host's own: a guest's Lobby has none)
    invitation: vi.fn((): string | undefined => (live ? "lobby:join#invitation" : undefined)),
  };
  const allowed = new Map<string, string>();
  // The host's address notice counts as seen, and relay-only as off, unless a test says otherwise.
  let relayOnly = false;
  let noticeSeen = true;
  const settings = {
    relay: () => relay,
    openAllowed: (id: string, install: string) => allowed.get(id) === install,
    allowOpen: vi.fn(async (id: string, install: string) => {
      allowed.set(id, install);
      return { ok: true as const };
    }),
    relayOnly: () => relayOnly,
    hostNoticeSeen: () => noticeSeen,
    sawHostNotice: vi.fn(async () => {
      noticeSeen = true;
      return { ok: true as const };
    }),
  };
  let install = "shipped:probe";
  let answer: (a: "allow" | "not-now") => void = () => undefined;
  const ask = vi.fn((_id: string, _needs: { open: boolean; notice: boolean }) => new Promise<"allow" | "not-now">((resolve) => {
    answer = resolve;
  }));
  let joined: (a: { ok: true } | { ok: false; reason: string }) => void = () => undefined;
  const join = vi.fn((_id: string) => new Promise<{ ok: true } | { ok: false; reason: string }>((resolve) => {
    joined = resolve;
  }));

  startLibrary({
    check: { of: (f) => (f !== null && microappOf.has(f as unknown as Frame) ? { kind: "microapp", id: microappOf.get(f as unknown as Frame)! } : null) },
    grants: { has: (id: string, p: string) => (p === "shared-sessions" && switches.has(id)) || (p === "servers" && serversOn.has(id))
      || (p === "local" && localOn.has(id)) || (p === "agent-projects" && projectsOn.has(id)),
      onChange: () => () => undefined } as never,
    sessions: { state: async () => ({ records: [], harnesses: [] }), onChange: () => () => undefined } as never,
    identity: { microappOf: (f) => microappOf.get(f as unknown as Frame) },
    widgets: () => [widget, page, hostFrame, otherWidget] as unknown as WebFrameMain[],
    openSettings: () => undefined, openPage: async () => false, showFolder: async () => false,
    manifestOf: (id: string) => (id === "probe" ? { local: declared } : { local: [] }) as never,
    state: {} as never,
    servers: servers as Servers,
    agent: agent as never,
    projects: projects as never,
    shared: {
      sessions: sessions as unknown as Sessions,
      settings,
      hostPages: {
        sessionOf: (f) => (f === (hostFrame as unknown as WebFrameMain) && live ? live.session : undefined),
        frames: () => [hostFrame] as unknown as WebFrameMain[],
      },
      background: { microappOf: (f) => (f === (backgroundFrame as unknown as WebFrameMain) ? "probe" : undefined) },
      removing: (id) => removing.has(id),
      installOf: () => install,
      ask,
      join,
    },
  });

  const call = (channel: string, from: Frame, ...args: unknown[]) =>
    Promise.resolve().then(() => handlers.get(channel)!({ senderFrame: from } as unknown as IpcMainInvokeEvent, ...args));
  return {
    widget, page, hostFrame, backgroundFrame, otherWidget, stranger, agentStarts, projectsOn, servers, serversOn, localOn, declared, sessions, settings, ask, switches, removing, allowed, call, pageListeners, hostListeners,
    join, joined: (a: { ok: true } | { ok: false; reason: string }) => joined(a),
    answer: (a: "allow" | "not-now") => answer(a),
    noRelay: () => { relay = undefined; },
    update: () => { install = "imported:2:new"; },
    noticeUnseen: () => { noticeSeen = false; },
    relayOnlyOn: () => { relayOnly = true; },
    noticeSeen: () => noticeSeen,
  };
}

// Lets every promise that is ready run.
const flush = () => new Promise((resolve) => setImmediate(resolve));

describe("a project for host.js (ADR 0068)", () => {
  it("a session opened with a project lets host.js give only that project to a task, while it lasts", async () => {
    const t = setup();
    t.allowed.set("probe", "shipped:probe");
    expect(await t.call("lobby:shared-open", t.page, { project: "/elsewhere" })).toEqual({ ok: false, reason: expect.stringContaining("not a project") });
    t.projectsOn.delete("probe");
    expect((await t.call("lobby:shared-open", t.page, { project: "/projects/app" }) as { ok: boolean }).ok).toBe(false);
    t.projectsOn.add("probe");
    expect(await t.call("lobby:shared-open", t.page, { project: "/projects/app" })).toEqual({ ok: true });
    expect(await t.call("lobby:host-project", t.hostFrame)).toBe("/projects/app");

    expect(await t.call("lobby:agent-run", t.hostFrame, { prompt: "x", project: "/projects/app" })).toEqual({ ok: true, taskId: "task-1" });
    expect((await t.call("lobby:agent-run", t.hostFrame, { prompt: "x", project: "/projects/other" }) as { ok: boolean }).ok).toBe(false);
    // A widget's preload checked its click; main passes its project on to the task service's own checks.
    expect((await t.call("lobby:agent-run", t.widget, { prompt: "x", project: "/projects/other" }) as { ok: boolean }).ok).toBe(true);
    expect(t.agentStarts).toHaveLength(2);

    // Once the session ends the project is forgotten.
    t.pageListeners.forEach((cb) => cb({ t: "ended", reason: "ended" }));
    expect(await t.call("lobby:host-project", t.hostFrame)).toBeNull();
    expect((await t.call("lobby:agent-run", t.hostFrame, { prompt: "x", project: "/projects/app" }) as { ok: boolean }).ok).toBe(false);
  });

  it("surface says where a frame runs", async () => {
    const t = setup();
    expect(await t.call("lobby:surface", t.widget)).toBe("page");   // no surfaceOf given: the default
  });
});

describe("the library's shared sessions", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup();
  });

  it("Not now, Escape and closing the dialog open nothing, and nothing is kept", async () => {
    const opening = t.call("lobby:shared-open", t.page);
    await flush();
    expect(t.ask).toHaveBeenCalledWith("probe", { open: true, notice: false });
    t.answer("not-now");
    expect(await opening).toEqual(DECLINED);
    expect(t.sessions.open).not.toHaveBeenCalled();
    expect(t.settings.allowOpen).not.toHaveBeenCalled();
  });

  it("while the dialog shows, another open from that microapp is refused without a second dialog", async () => {
    const first = t.call("lobby:shared-open", t.page);
    await flush();
    expect(await t.call("lobby:shared-open", t.widget)).toEqual(ASKING);
    expect(await t.call("lobby:shared-open", t.page)).toEqual(ASKING);
    expect(t.ask).toHaveBeenCalledTimes(1);
    t.answer("allow");
    expect(await first).toEqual({ ok: true });
    expect(t.sessions.open).toHaveBeenCalledTimes(1);
    expect(t.allowed.get("probe")).toBe("shipped:probe");
  });

  it("refusals that need no dialog skip it and give the service's words", async () => {
    t.switches.delete("probe");
    expect(await t.call("lobby:shared-open", t.page)).toEqual({ ok: false, reason: "The Shared sessions switch is off for this microapp. Turn it on in Settings › Microapps." });
    t.switches.add("probe");
    t.removing.add("probe");
    expect(await t.call("lobby:shared-open", t.page)).toEqual({ ok: false, reason: "That microapp is being removed." });
    t.removing.delete("probe");
    t.noRelay();
    expect(await t.call("lobby:shared-open", t.page)).toEqual({ ok: false, reason: "Set a relay in settings first." });
    expect(t.ask).not.toHaveBeenCalled();
  });

  it("an open while in a session skips the dialog", async () => {
    t.allowed.set("probe", "shipped:probe");
    expect(await t.call("lobby:shared-open", t.page)).toEqual({ ok: true });
    t.allowed.clear();
    expect(await t.call("lobby:shared-open", t.page)).toEqual({ ok: false, reason: "That microapp is already in a session." });
    expect(t.ask).not.toHaveBeenCalled();
  });

  it("after Allow the yes is kept only if the switch is still on and the microapp is not being removed", async () => {
    const opening = t.call("lobby:shared-open", t.page);
    await flush();
    t.switches.delete("probe");
    t.answer("allow");
    expect(await opening).toEqual({ ok: false, reason: "The Shared sessions switch is off for this microapp. Turn it on in Settings › Microapps." });
    expect(t.settings.allowOpen).not.toHaveBeenCalled();

    t.switches.add("probe");
    const again = t.call("lobby:shared-open", t.page);
    await flush();
    t.removing.add("probe");
    t.answer("allow");
    expect(await again).toEqual({ ok: false, reason: "That microapp is being removed." });
    expect(t.settings.allowOpen).not.toHaveBeenCalled();
  });

  it("a kept yes opens without asking until the install changes", async () => {
    t.allowed.set("probe", "shipped:probe");
    expect(await t.call("lobby:shared-open", t.page)).toEqual({ ok: true });
    await t.call("lobby:shared-leave", t.page);
    t.update();
    const opening = t.call("lobby:shared-open", t.page);
    await flush();
    expect(t.ask).toHaveBeenCalledTimes(1);
    expect(t.ask).toHaveBeenCalledWith("probe", { open: true, notice: false });
    t.answer("allow");
    expect(await opening).toEqual({ ok: true });
    expect(t.allowed.get("probe")).toBe("imported:2:new");
  });

  it("with relay-only off the first open asks with the address notice, and Not now keeps nothing", async () => {
    t.noticeUnseen();
    const opening = t.call("lobby:shared-open", t.page);
    await flush();
    expect(t.ask).toHaveBeenCalledWith("probe", { open: true, notice: true });
    t.answer("not-now");
    expect(await opening).toEqual(DECLINED);
    // A dialog that fails is a no too.
    t.ask.mockRejectedValueOnce(new Error("The dialog went away."));
    expect(await t.call("lobby:shared-open", t.page)).toEqual(DECLINED);
    expect(t.ask).toHaveBeenCalledTimes(2);
    expect(t.settings.allowOpen).not.toHaveBeenCalled();
    expect(t.settings.sawHostNotice).not.toHaveBeenCalled();
    expect(t.noticeSeen()).toBe(false);
    expect(t.sessions.open).not.toHaveBeenCalled();
  });

  it("a notice seen once is not shown again, and with relay-only on it is never shown or kept", async () => {
    t.noticeUnseen();
    const opening = t.call("lobby:shared-open", t.page);
    await flush();
    expect(t.ask).toHaveBeenCalledWith("probe", { open: true, notice: true });
    t.answer("allow");
    expect(await opening).toEqual({ ok: true });
    expect(t.settings.allowOpen).toHaveBeenCalledWith("probe", "shipped:probe");
    expect(t.settings.sawHostNotice).toHaveBeenCalledTimes(1);
    await t.call("lobby:shared-leave", t.page);
    expect(await t.call("lobby:shared-open", t.page)).toEqual({ ok: true });
    expect(t.ask).toHaveBeenCalledTimes(1);
    expect(t.sessions.open).toHaveBeenCalledTimes(2);

    // Relay-only on and a fresh install: only the open is asked, and the notice is not kept.
    const r = setup();
    r.noticeUnseen();
    r.relayOnlyOn();
    const relayOnly = r.call("lobby:shared-open", r.page);
    await flush();
    expect(r.ask).toHaveBeenCalledWith("probe", { open: true, notice: false });
    r.answer("allow");
    expect(await relayOnly).toEqual({ ok: true });
    expect(r.settings.allowOpen).toHaveBeenCalledWith("probe", "shipped:probe");
    expect(r.settings.sawHostNotice).not.toHaveBeenCalled();
    expect(r.noticeSeen()).toBe(false);
    // With the open allowed, it opens without asking at all.
    await r.call("lobby:shared-leave", r.page);
    expect(await r.call("lobby:shared-open", r.page)).toEqual({ ok: true });
    expect(r.ask).toHaveBeenCalledTimes(1);
  });

  it("an open already allowed still asks with the notice alone when it was never seen", async () => {
    t.noticeUnseen();
    t.allowed.set("probe", "shipped:probe");
    const opening = t.call("lobby:shared-open", t.page);
    await flush();
    expect(t.ask).toHaveBeenCalledWith("probe", { open: false, notice: true });
    expect(t.sessions.open).not.toHaveBeenCalled();
    t.answer("allow");
    expect(await opening).toEqual({ ok: true });
    expect(t.settings.sawHostNotice).toHaveBeenCalledTimes(1);
    expect(t.settings.allowOpen).not.toHaveBeenCalled();
    expect(t.sessions.open).toHaveBeenCalledTimes(1);
  });

  it("open is refused from a page loaded for a tool call, and nobody is asked", async () => {
    await expect(t.call("lobby:shared-open", t.backgroundFrame)).rejects.toThrow(NOT_ALLOWED);
    expect(t.ask).not.toHaveBeenCalled();
    expect(t.sessions.open).not.toHaveBeenCalled();
  });

  it("the open's result carries no session id, and pushes reach only the frames they are for", async () => {
    t.allowed.set("probe", "shipped:probe");
    expect(await t.call("lobby:shared-open", t.page)).toEqual({ ok: true });
    const page = t.pageListeners[0];
    const host = t.hostListeners[0];

    page({ t: "message", from: 0, data: { n: 1 } });
    page({ t: "joined", person: { participant: 1, name: "Bo" } });
    page({ t: "path", path: "direct" });
    host({ t: "joined", person: { participant: 1, name: "Bo" } });
    host({ t: "message", from: 1, data: "hi" });
    host({ t: "left", participant: 1 });
    host({ t: "people", people: [] });
    page({ t: "ended", reason: "You ended the session." });

    const change = { t: "change", now: { role: "host", you: 0, state: "live", people: [{ participant: 0, name: "Ada" }], path: "relay" } };
    for (const f of [t.widget, t.page]) {
      expect(f.sent).toEqual([["lobby:shared-event", { t: "message", data: { n: 1 } }], ["lobby:shared-event", change], ["lobby:shared-event", change],
        ["lobby:shared-event", { t: "change" }]]);
    }
    expect(t.hostFrame.sent).toEqual([
      ["lobby:host-event", { t: "join", person: { participant: 1, name: "Bo" } }],
      ["lobby:host-event", { t: "message", from: 1, data: "hi" }],
      ["lobby:host-event", { t: "leave", participant: 1 }],
    ]);
    expect(t.otherWidget.sent).toEqual([]);
  });

  it("copyInvitation puts the host's invitation on the clipboard and tells the page only whether it did", async () => {
    const { clipboard } = await import("electron");
    vi.mocked(clipboard.writeText).mockClear();
    expect(await t.call("lobby:shared-copy-invitation", t.page)).toEqual({ ok: false, reason: "This microapp is not in a session." });
    t.allowed.set("probe", "shipped:probe");
    expect(await t.call("lobby:shared-open", t.page)).toEqual({ ok: true });
    for (const f of [t.page, t.widget]) expect(await t.call("lobby:shared-copy-invitation", f)).toEqual({ ok: true });
    expect(clipboard.writeText).toHaveBeenCalledTimes(2);
    expect(clipboard.writeText).toHaveBeenCalledWith("lobby:join#invitation");
    // a host page, a background page and another microapp's frame get nothing
    await expect(t.call("lobby:shared-copy-invitation", t.hostFrame)).rejects.toThrow(NOT_ALLOWED);
    await expect(t.call("lobby:shared-copy-invitation", t.backgroundFrame)).rejects.toThrow(NOT_ALLOWED);
    await expect(t.call("lobby:shared-copy-invitation", t.stranger)).rejects.toThrow();
    // a guest's Lobby holds no invitation
    t.sessions.invitation.mockReturnValueOnce(undefined);
    expect(await t.call("lobby:shared-copy-invitation", t.page)).toEqual({ ok: false, reason: "Only the session's host can copy its invitation." });
    expect(clipboard.writeText).toHaveBeenCalledTimes(2);
  });

  it("join shows Lobby's join box for the caller's own microapp, one at a time, and tells the page only how it ended", async () => {
    const first = t.call("lobby:shared-join", t.page, "other", "lobby:join#made-up");
    await flush();
    expect(t.join).toHaveBeenCalledTimes(1);
    expect(t.join).toHaveBeenCalledWith("probe");
    // the box is up: another join from the same microapp shows no second box
    expect(await t.call("lobby:shared-join", t.widget)).toEqual({ ok: false, reason: "Lobby's join box is already open." });
    expect(t.join).toHaveBeenCalledTimes(1);
    t.joined({ ok: true });
    expect(await first).toEqual({ ok: true });
    // a box that throws reaches the page as Lobby's words
    t.join.mockImplementationOnce(async () => { throw new Error("lobby:join#secret"); });
    expect(await t.call("lobby:shared-join", t.page)).toEqual({ ok: false, reason: "Lobby's join box could not be shown." });
    // a background page and another microapp's frame get nothing
    await expect(t.call("lobby:shared-join", t.backgroundFrame)).rejects.toThrow(NOT_ALLOWED);
    await expect(t.call("lobby:shared-join", t.stranger)).rejects.toThrow(NOT_ALLOWED);
    // a microapp already in a session is told so, with no box, and its host page gets nothing
    t.allowed.set("probe", "shipped:probe");
    expect(await t.call("lobby:shared-open", t.page)).toEqual({ ok: true });
    expect(await t.call("lobby:shared-join", t.page)).toEqual({ ok: false, reason: "That microapp is already in a session." });
    await expect(t.call("lobby:shared-join", t.hostFrame)).rejects.toThrow(NOT_ALLOWED);
    expect(t.join).toHaveBeenCalledTimes(2);
  });

  it("a page that never opened hears its session's pushes once it makes any shared call", async () => {
    // A guest's session is joined from settings, so its page never calls open: its first call starts the pushes.
    expect(t.sessions.onPage).not.toHaveBeenCalled();
    expect(await t.call("lobby:shared-current", t.page)).toBeUndefined();
    await t.call("lobby:shared-current", t.widget);
    await t.call("lobby:shared-send", t.page, { n: 1 });
    expect(t.sessions.onPage).toHaveBeenCalledTimes(1);
    expect(t.sessions.onPage).toHaveBeenCalledWith("probe", expect.any(Function));

    t.pageListeners[0]({ t: "message", from: 0, data: { count: 1 } });
    t.pageListeners[0]({ t: "ended", reason: "The host removed you from the session." });
    for (const f of [t.widget, t.page]) {
      expect(f.sent).toEqual([["lobby:shared-event", { t: "message", data: { count: 1 } }], ["lobby:shared-event", { t: "change" }]]);
    }
    expect(t.otherWidget.sent).toEqual([]);
  });
});

describe("the library's servers calls", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup();
  });
  const CHANNELS = ["lobby:servers-board", "lobby:servers-start", "lobby:servers-stop", "lobby:servers-stop-all"];
  const notCalled = () => {
    for (const fn of [t.servers.board, t.servers.start, t.servers.stop, t.servers.stopAll]) expect(fn).not.toHaveBeenCalled();
  };

  it("each servers call from a frame the check refuses is refused, and the service is never called", async () => {
    for (const channel of CHANNELS) {
      await expect(t.call(channel, t.stranger, "/made/up/orbit", "web")).rejects.toThrow(NOT_ALLOWED);
    }
    notCalled();
  });

  it("with the servers switch off, board is null, start is off, stop and stopAll are false, and the service is never called", async () => {
    t.serversOn.delete("probe");
    expect(await t.call("lobby:servers-board", t.widget)).toBeNull();
    expect(await t.call("lobby:servers-start", t.widget, "/made/up/orbit", "web")).toEqual({ ok: false, reason: "off" });
    expect(await t.call("lobby:servers-stop", t.widget, 4242)).toBe(false);
    expect(await t.call("lobby:servers-stop-all", t.widget)).toBe(false);
    notCalled();
  });

  it("board is handed the caller's id from the check, never one from the arguments", async () => {
    await t.call("lobby:servers-board", t.widget, "other");
    expect(t.servers.board).toHaveBeenLastCalledWith("probe");
    await t.call("lobby:servers-board", t.otherWidget, "probe");
    expect(t.servers.board).toHaveBeenLastCalledWith("other");
    expect(t.servers.board).toHaveBeenCalledTimes(2);
  });
});

describe("the library's requests to programs on this Mac", () => {
  const OFF = { ok: false, reason: "Talking to programs on this Mac is switched off for this microapp." };
  let t: ReturnType<typeof setup>;
  let program: Server;
  let port: number;
  let holding = false;                          // the program waits to answer until answer() is called
  let answer: (() => void) | undefined;
  beforeEach(async () => {
    t = setup();
    holding = false;
    answer = undefined;
    program = createServer((_req, res) => {
      const send = () => { res.writeHead(200, { "content-type": "text/plain" }); res.end("hi"); };
      if (holding) answer = send;
      else send();
    });
    await new Promise<void>((ready) => program.listen(0, "127.0.0.1", () => ready()));
    port = (program.address() as AddressInfo).port;
    t.declared.push(port);
  });
  afterEach(() => new Promise<void>((done) => program.close(() => done())));

  it("reaches a port the microapp declares, with its switch on", async () => {
    expect(await t.call("lobby:local-fetch", t.widget, port, "/x")).toEqual({ ok: true, status: 200, type: "text/plain", body: "hi", truncated: false });
  });

  it("refuses a port the microapp does not declare, or with its switch off", async () => {
    expect(await t.call("lobby:local-fetch", t.otherWidget, port, "/x")).toEqual(OFF);
    t.localOn.delete("probe");
    expect(await t.call("lobby:local-fetch", t.widget, port, "/x")).toEqual(OFF);
    expect(await t.call("lobby:local-fetch", t.widget, 80, "/x")).toEqual(OFF);
  });

  it("gives back nothing when the switch went off while the program answered", async () => {
    holding = true;
    const pending = t.call("lobby:local-fetch", t.widget, port, "/x");
    while (answer === undefined) await new Promise((r) => setTimeout(r, 5));
    t.localOn.delete("probe");
    answer();
    expect(await pending).toEqual(OFF);
  });

  it("refuses a request Lobby would not send", async () => {
    expect(await t.call("lobby:local-fetch", t.widget, port, "//evil.example/", undefined)).toEqual({ ok: false, reason: "That request isn't one Lobby sends." });
    expect(await t.call("lobby:local-fetch", t.widget, port, "/x", { headers: { Origin: "https://evil.example" } }))
      .toEqual({ ok: false, reason: "That request isn't one Lobby sends." });
  });
});
