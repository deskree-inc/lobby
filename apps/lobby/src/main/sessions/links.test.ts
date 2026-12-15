import { randomBytes } from "node:crypto";
import type { IpcMainInvokeEvent, WebFrameMain } from "electron";
import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { callerCheck } from "../host/callers";
import type { Grants } from "../microapps/grants";
import type { Importer } from "../microapps/importer";
import type { Microapp } from "../microapps/manifest";
import type { MicroappRegistry } from "../microapps/registry";
import { JOIN_PAGE, LOBBY_LINK, readInvitation, writeInvitation, type Invitation } from "./invitation";
import { createLinks, linkIn, registerForLinks } from "./links";
import type { openOnRelay } from "./relay-client";
import { newSessionKey } from "./seal";
import { createSessions, type Sessions } from "./service";
import type { SessionSettings } from "./settings";
import type { JoinStep } from "./transfer";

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

const { registerSessionChannels } = await import("../settings/sessions");

const PENDING = "settings:sessions-pending-invitation";
const REFUSED = "This call is not allowed from this page.";
const NOT_INVITATION = "An invitation must be a link written by Lobby.";
const RELAY = "wss://relay.example.com:8443/lobby";
const DIGEST = "d".repeat(64);

// Stand-in frames, told apart by their place and token only.
const boardFrame = { frameTreeNodeId: 1, frameToken: "board" } as unknown as WebFrameMain;
const widgetFrame = { frameTreeNodeId: 2, frameToken: "widget" } as unknown as WebFrameMain;
const hostPageFrame = { frameTreeNodeId: 3, frameToken: "host-page" } as unknown as WebFrameMain;
const transportFrame = { frameTreeNodeId: 4, frameToken: "transport" } as unknown as WebFrameMain;
const settingsFrame = { frameTreeNodeId: 5, frameToken: "settings" } as unknown as WebFrameMain;

// An invitation as the join page hands it to Lobby: the lobby:join# link of what a host's Lobby writes, with the parts a
// page must never see. `page` is the https link the host copied.
function invitation(id = "notes", name = "Notes") {
  const key = newSessionKey();
  const session = randomBytes(16).toString("hex");
  const page = writeInvitation({ relay: RELAY, session, key, microapp: { id, name, digest: DIGEST } });
  return { text: LOBBY_LINK + page.slice(JOIN_PAGE.length), page, session, keyText: Buffer.from(key.bytes).toString("base64url") };
}

// The links, and the settings view's channels over a real session service whose relay, importer and preparation are
// stand-ins that record any call.
function make() {
  const openJoinStep = vi.fn();
  const links = createLinks({ openJoinStep });
  const apps = ["notes", "other"].map((id) => ({ id, name: id, version: "1.0.0", description: "", permissions: [], dir: `apps/${id}` }) as Microapp);
  const registry: MicroappRegistry = { list: () => [...apps], get: (id) => apps.find((m) => m.id === id) };
  const grants = { has: () => true, onChange: () => () => {} } as unknown as Grants;
  const settings = {
    relay: () => RELAY, accessKey: () => undefined, relayOnly: () => false, discovery: () => undefined, ownRelay: () => true, name: () => "Ada",
    set: async () => ({ ok: true }), openAllowed: () => true, allowOpen: async () => ({ ok: true }), forgetOpen: async () => undefined,
    hostNoticeSeen: () => true, sawHostNotice: async () => ({ ok: true }),
  } as SessionSettings;
  const relay = vi.fn<typeof openOnRelay>(async () => ({ ok: false, reason: "No relay here." }));
  const host = { start: vi.fn(async () => ({ ok: true }) as const), stop: vi.fn() };
  const sessions = createSessions({
    registry, grants, settings, host, openOnRelay: relay, digestOf: async () => DIGEST, removing: () => false, now: () => Date.now(),
    importLimits: { maxFiles: 10, maxBytes: 1_000 },
  });
  const join = vi.spyOn(sessions, "join");
  const importer = {
    stageFolder: vi.fn(), stageUpdate: vi.fn(), stageGit: vi.fn(), stagedDigest: vi.fn(), stagedIcon: vi.fn(), approve: vi.fn(), discard: vi.fn(),
    remove: vi.fn(), discardAll: vi.fn(), onRemove: vi.fn(), onApproved: vi.fn(), removing: vi.fn(),
  } satisfies Record<keyof Importer, unknown>;
  const prepare = vi.fn(async (_invitation: Invitation): Promise<JoinStep> => {
    await importer.stageFolder("staged");
    return { step: "ready" };
  });
  const check = callerCheck({
    isBoard: (f) => f === boardFrame,
    microappOf: (f) => (f === widgetFrame || f === hostPageFrame ? "notes" : undefined),
    isSettings: (f) => f === settingsFrame,
    isTasks: () => false,
    isTransport: (f) => f === transportFrame,
  });
  const connect = vi.fn();
  registerSessionChannels({
    check, sessions: sessions as Sessions, settings, prepare, digestOf: async () => DIGEST, installed: () => ["notes"],
    clipboard: { writeText: vi.fn() }, allowLoopback: false, pending: () => links.pending(),
    clearPending: () => links.clear(), connect,
  });
  const reached = () => [relay, connect, host.start, join, prepare, ...Object.values(importer)].filter((fn) => fn.mock.calls.length > 0);
  return { links, openJoinStep, sessions, reached };
}

const call = (channel: string, senderFrame: unknown, ...args: unknown[]) =>
  Promise.resolve().then(() => handlers.get(channel)!({ senderFrame } as IpcMainInvokeEvent, ...args));

beforeEach(() => {
  handlers.clear();
  vi.unstubAllGlobals();
});

describe("invitation links", () => {
  it("a lobby link joins nothing by itself", async () => {
    const { links, sessions, reached } = make();
    const sockets = vi.fn();
    vi.stubGlobal("WebSocket", sockets);
    const { text } = invitation("other");

    expect(links.take(text)).toEqual({ ok: true });
    await expect(call(PENDING, settingsFrame)).resolves.toMatchObject({ ok: true, microapp: { id: "other" } });
    // Turns of the event loop for anything a take could have started.
    for (let turn = 0; turn < 100; turn++) await new Promise((resolve) => setImmediate(resolve));

    expect(reached()).toEqual([]);
    expect(sockets).not.toHaveBeenCalled();
    for (const id of ["notes", "other"]) {
      expect(sessions.of(id)).toBeUndefined();
      expect(sessions.inSession(id)).toBe(false);
    }
  });

  it("take keeps the invitation and opens the join step", () => {
    const { links, openJoinStep } = make();
    const { text } = invitation();
    expect(links.pending()).toBeUndefined();
    expect(links.take(text)).toEqual({ ok: true });
    expect(links.pending()).toBe(text);
    expect(openJoinStep).toHaveBeenCalledTimes(1);
    links.clear();
    expect(links.pending()).toBeUndefined();

    // The link on a command line is its last argument that starts with lobby:, wherever the switches are.
    const other = invitation("other").text;
    expect(linkIn(["/made-up/Electron", ".", text])).toBe(text);
    expect(linkIn(["/made-up/Lobby", "--a-switch", text, "--another=1"])).toBe(text);
    expect(linkIn(["/made-up/Lobby", text, other])).toBe(other);
    expect(linkIn(["/made-up/Lobby", ".", "--lobby-check", "lobbyist"])).toBeUndefined();
    expect(linkIn([])).toBeUndefined();
  });

  it("a link that is not an invitation shows Lobby's own words", () => {
    const { links, openJoinStep } = make();
    const { text } = invitation();
    for (const url of ["https://example.com/lobby:join#x", "lobby:open#notes", "lobby:join#not-an-invitation", `${text}x`, "", "lobby:join"]) {
      const answer = links.take(url);
      const read = readInvitation(url);
      expect(read.ok).toBe(false);
      expect(answer).toEqual({ ok: false, reason: (read as { reason: string }).reason });
      if (!NOT_INVITATION.includes(url)) expect((answer as { reason: string }).reason).not.toContain(url);
    }
    expect(links.take("https://example.com/")).toEqual({ ok: false, reason: NOT_INVITATION });
    // The https link is a web page, not a link Lobby opens: the page hands over the lobby:join# form (ADR 0061).
    const { page } = invitation();
    expect(readInvitation(page).ok).toBe(true);
    expect(links.take(page)).toEqual({ ok: false, reason: NOT_INVITATION });
    expect(links.pending()).toBeUndefined();
    expect(openJoinStep).not.toHaveBeenCalled();

    // A link longer than an invitation can be is refused before it is read, with the reader's words for that, and a
    // refusal leaves the invitation already pending as it was.
    expect(links.take(text)).toEqual({ ok: true });
    const long = `lobby:join#${"A".repeat(1_000_000)}`;
    expect(links.take(long)).toEqual(readInvitation(long));
    expect(links.take(`${text}${" ".repeat(4096)}`)).toEqual(readInvitation(long));
    expect(links.pending()).toBe(text);
    expect(openJoinStep).toHaveBeenCalledTimes(1);

    // take never throws, and what it refuses is what the reader refuses, in the reader's words.
    const urls = fc.oneof(fc.string(), fc.string().map((s) => `lobby:${s}`), fc.string().map((s) => `lobby:join#${s}`),
      fc.base64String().map((s) => `lobby:join#${s}`));
    fc.assert(fc.property(urls, (url) => {
      const answer = links.take(url);
      const read = readInvitation(url);
      if (!read.ok) expect(answer).toEqual({ ok: false, reason: read.reason });
    }));
    expect(links.pending()).toBe(text);
  });

  it("a second link replaces the first", () => {
    const { links, openJoinStep } = make();
    const first = invitation("notes").text;
    const second = invitation("other").text;
    expect(links.take(first)).toEqual({ ok: true });
    expect(links.take(second)).toEqual({ ok: true });
    expect(links.pending()).toBe(second);
    expect(openJoinStep).toHaveBeenCalledTimes(2);
    // Text that is not an invitation keeps nothing and replaces nothing.
    expect(links.take("lobby:join#made-up")).toMatchObject({ ok: false });
    expect(links.pending()).toBe(second);
    expect(openJoinStep).toHaveBeenCalledTimes(2);
  });

  it("pendingInvitation never returns the key and is refused from every frame but the settings view", async () => {
    const { links, reached } = make();
    await expect(call(PENDING, settingsFrame)).resolves.toBeUndefined();

    const { text, session, keyText } = invitation("notes", "Notes <b>from the host</b>");
    links.take(text);
    for (const frame of [widgetFrame, hostPageFrame, transportFrame, boardFrame, null]) {
      await expect(call(PENDING, frame)).rejects.toThrow(REFUSED);
    }
    const answer = await call(PENDING, settingsFrame);
    expect(answer).toEqual({ ok: true, microapp: { id: "notes", name: "Notes <b>from the host</b>" }, relayHost: "relay.example.com:8443", have: true,
      token: expect.stringMatching(/^[0-9a-f]{32}$/) });
    const json = JSON.stringify(answer);
    for (const secret of [keyText, text, session, RELAY]) expect(json).not.toContain(secret);
    // Reading it leaves it pending for the join step; clearing it leaves nothing to read.
    expect(links.pending()).toBe(text);
    links.clear();
    await expect(call(PENDING, settingsFrame)).resolves.toBeUndefined();
    expect(reached()).toEqual([]);
  });

  it("an unpackaged app registers nothing with the system", () => {
    const unpackaged = { isPackaged: false, setAsDefaultProtocolClient: vi.fn((_scheme: string) => true) };
    expect(registerForLinks(unpackaged)).toBe(false);
    expect(unpackaged.setAsDefaultProtocolClient).not.toHaveBeenCalled();

    // A packaged app asks for lobby: links once, and for nothing else.
    const packaged = { isPackaged: true, setAsDefaultProtocolClient: vi.fn((_scheme: string) => true) };
    expect(registerForLinks(packaged)).toBe(true);
    expect(packaged.setAsDefaultProtocolClient.mock.calls).toEqual([["lobby"]]);
  });
});
